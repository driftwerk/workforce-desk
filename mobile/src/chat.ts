import { create } from "zustand";
import { fromHub, type HubMessage } from "../../src/chat/history";
import { DESK_DM, type ChatMessage } from "../../src/chat/types";
import { HubError, hubCall } from "../../src/hub/client";
import { putConversationRead } from "../../src/hubs/surface";
import { bossOf, type Boss } from "./boss";
import { computerOf, hubOf, isOnline } from "./computers";
import { said } from "./errors";
import { readFloor, useLive, type Desk } from "./live";
import type { Computer } from "./native";
import { changed, keptOf, nextOf, outgoing, reopened, settled, without, type Outbox, type Outgoing } from "./outbox";
import { endOf, refreshed, withEarlier, type Read } from "./pages";
import { restore, save, saveSoon } from "./saved";
import { takingTurns } from "./turns";

/** The person's conversation with a computer's main boss. */
export interface Chat {
  read: Read<ChatMessage>;
  outbox: Outbox;
  stopping: boolean;
  problem: string | null;
}

export const NO_CHAT: Chat = { read: { messages: [], before: null }, outbox: [], stopping: false, problem: null };

interface Chats {
  chats: Record<string, Chat>;
  /** What the person has begun to write, apart from what a conversation
   *  is drawn from. */
  drafts: Record<string, string>;
}

export const useChats = create<Chats>(() => ({ chats: {}, drafts: {} }));

const KEPT_MESSAGES = 50;
const PAGE = 50;
const HELD_MS = 3_000;
const BUSY_MS = 15_000;
const RETRY_MS = 5_000;

const chatOf = (id: string): Chat => useChats.getState().chats[id] ?? NO_CHAT;

/** The computers whose chat has been restored: nothing is kept over what
 *  wasn't read yet. */
const open = new Set<string>();
const sending = new Set<string>();
const retries = new Map<string, ReturnType<typeof setTimeout>>();

const patch = (id: string, change: Partial<Chat>): void => {
  if (!open.has(id)) return;
  useChats.setState(({ chats }) => ({ chats: { ...chats, [id]: { ...(chats[id] ?? NO_CHAT), ...change } } }));
};

const patchRead = (id: string, read: Read<ChatMessage>): void => {
  patch(id, { read });
  saveSoon(id, "chat", () => endOf(chatOf(id).read, KEPT_MESSAGES));
};

/** Changes the messages still to go, and keeps them so: one shown as
 *  waiting isn't lost with the app. */
const patchOutbox = async (id: string, change: (box: Outbox) => Outbox): Promise<void> => {
  const was = chatOf(id).outbox;
  const outbox = change(was);
  if (!open.has(id) || outbox === was) return;
  patch(id, { outbox });
  await save(id, "outbox", outbox).catch((e: unknown) => {
    console.warn("the messages still to go weren’t kept:", e);
    patch(id, { problem: "This phone couldn’t save your message. Keep the app open until it’s sent." });
  });
};

/** Who answers the person on a computer. */
export const bossIn = (desk: Desk | undefined): Boss | null => bossOf(desk?.floor?.bosses, desk?.own);

const reached = (id: string): Computer | null => (open.has(id) && isOnline(id) ? (computerOf(id) ?? null) : null);

/** Computer `id` with its boss, while it can be asked. */
const reachable = (id: string): { computer: Computer; agent: string } | null => {
  const computer = reached(id);
  const boss = bossIn(useLive.getState().desks[id]);
  return computer && boss ? { computer, agent: boss.agent } : null;
};

const dm = (agent: string, act: "say" | "stop"): string => `/api/desk/dm/${encodeURIComponent(agent)}/${act}`;

const readPage = async (computer: Computer, agent: string, before?: string): Promise<Read<ChatMessage>> => {
  const query = new URLSearchParams({ limit: String(PAGE), channel: DESK_DM, ...(before ? { before } : {}) });
  const path = `/api/desk/conversations/${encodeURIComponent(agent)}?${query}`;
  const page = await hubCall<{ messages?: HubMessage[]; more?: boolean }>(hubOf(computer), "GET", path);
  const messages = (page.messages ?? []).map(fromHub);
  return { messages, before: page.more ? (messages[0]?.id ?? null) : null };
};

export const readChat = takingTurns(async (id) => {
  const to = reachable(id);
  if (!to) return;
  const kept = keptOf(chatOf(id).outbox);
  try {
    const page = await readPage(to.computer, to.agent);
    patchRead(id, refreshed(chatOf(id).read, page));
    patch(id, { problem: null });
    await patchOutbox(id, (box) => settled(box, page.messages.map((m) => m.clientId), kept));
  } catch (e) {
    patch(id, { problem: said(e) });
  }
});

export const readEarlier = async (id: string): Promise<void> => {
  const to = reachable(id);
  const { before } = chatOf(id).read;
  if (!to || !before) return;
  try {
    const page = await readPage(to.computer, to.agent, before);
    const was = chatOf(id).read;
    if (was.before === before) patchRead(id, withEarlier(was, page));
  } catch (e) {
    patch(id, { problem: said(e) });
  }
};

/** Tells the computer the conversation was read up to its last message. */
export const markRead = async (id: string): Promise<void> => {
  const to = reachable(id);
  const last = chatOf(id).read.messages.at(-1);
  if (!to || !last) return;
  await putConversationRead(hubOf(to.computer), to.agent, { channel: DESK_DM, at: last.at, message: last.id, mark: "advance" }).catch(
    (e: unknown) => console.warn("the conversation couldn’t be marked read:", e),
  );
};

/** What the phone shows of a conversation: a boss's working notes and its
 *  notices are left to the computer. */
export const shownIn = (messages: readonly ChatMessage[]): ChatMessage[] =>
  messages.filter((m) => !m.note && !m.reactsTo && !m.notice && (m.content.trim() !== "" || !!m.attachments?.length));

/** Sends `message`: how long until it's worth sending again, or null once
 *  the computer has settled it. */
const sendOne = async (id: string, computer: Computer, message: Outgoing): Promise<number | null> => {
  const now = (change: Partial<Outgoing>) => patchOutbox(id, (box) => changed(box, message.id, change));
  await now({ state: "sending", tried: true, why: undefined });
  try {
    const body = { id: message.id, text: message.text };
    const { kept, paused } = await hubCall<{ kept: boolean; paused?: string }>(hubOf(computer), "POST", dm(message.agent, "say"), body);
    if (!kept) {
      await now({ state: "held" });
      return HELD_MS;
    }
    await now({ state: "kept" });
    await Promise.all([readChat(id), ...(paused ? [readFloor(id)] : [])]);
    return null;
  } catch (e) {
    if (e instanceof HubError && e.status === 429) {
      await now({ state: "held", why: e.message });
      return BUSY_MS;
    }
    if (e instanceof HubError && e.status < 500) {
      await now({ state: "refused", why: e.message });
      return null;
    }
    await now({ state: "waiting" });
    return RETRY_MS;
  }
};

/** Sends what waits, in order, while the computer is online. */
export const sendWaiting = async (id: string): Promise<void> => {
  if (sending.has(id)) return;
  clearTimeout(retries.get(id));
  retries.delete(id);
  sending.add(id);
  try {
    for (;;) {
      const computer = reached(id);
      const message = nextOf(chatOf(id).outbox);
      if (!computer || !message) return;
      const again = await sendOne(id, computer, message);
      if (again !== null) {
        if (open.has(id)) retries.set(id, setTimeout(() => void sendWaiting(id), again));
        return;
      }
    }
  } finally {
    sending.delete(id);
  }
};

export const draft = (id: string, text: string): void => {
  if (open.has(id)) useChats.setState(({ drafts }) => ({ drafts: { ...drafts, [id]: text } }));
};

export const say = async (id: string): Promise<void> => {
  const words = (useChats.getState().drafts[id] ?? "").trim();
  const boss = bossIn(useLive.getState().desks[id]);
  if (!words || !boss) return;
  draft(id, "");
  await patchOutbox(id, (box) => [...box, outgoing(boss.agent, words, crypto.randomUUID(), new Date().toISOString())]);
  await sendWaiting(id);
};

export const takeBack = async (id: string, message: string): Promise<void> => {
  await patchOutbox(id, (box) => without(box, message));
  await sendWaiting(id);
};

export const sendAgain = async (id: string, message: string): Promise<void> => {
  await patchOutbox(id, (box) => changed(box, message, { state: "waiting", why: undefined }));
  await sendWaiting(id);
};

/** Stops what the boss is doing; false when nothing was, null when the
 *  computer didn't say. */
export const stopBoss = async (id: string): Promise<boolean | null> => {
  const to = reachable(id);
  if (!to) return null;
  patch(id, { stopping: true, problem: null });
  try {
    return (await hubCall<{ stopped: boolean }>(hubOf(to.computer), "POST", dm(to.agent, "stop"))).stopped;
  } catch (e) {
    patch(id, { problem: said(e) });
    return null;
  } finally {
    patch(id, { stopping: false });
  }
};

/** Shows what was kept of the conversation, and the messages still to go. */
export const restoreChat = async (id: string): Promise<void> => {
  const [kept, box] = await Promise.all([restore<Read<ChatMessage>>(id, "chat"), restore<Outbox>(id, "outbox")]);
  if (!computerOf(id)) return;
  open.add(id);
  patch(id, { ...(kept ? { read: kept } : {}), outbox: reopened(box ?? []) });
};

/** Reads what was said meanwhile, and sends what waits. */
export const resumeChat = (id: string): void => void readChat(id).then(() => sendWaiting(id));

export const forgetChat = (id: string): void => {
  open.delete(id);
  clearTimeout(retries.get(id));
  retries.delete(id);
  useChats.setState(({ chats: { [id]: _chat, ...chats }, drafts: { [id]: _draft, ...drafts } }) => ({ chats, drafts }));
};
