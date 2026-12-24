import { create } from "zustand";
import { fromHub, keepingSame, prepend, type HubMessage } from "../../src/chat/history";
import { DESK_DM, type ChatMessage } from "../../src/chat/types";
import { HubError, hubCall } from "../../src/hub/client";
import type { BossView } from "../../src/hub/types";
import { putConversationRead } from "../../src/hubs/surface";
import { computerOf, hubOf, isOnline } from "./computers";
import { said } from "./errors";
import { useLive } from "./live";
import type { Computer } from "./native";
import { changed, nextOf, outgoing, reopened, settled, without, type Outbox, type Outgoing } from "./outbox";
import { restore, save, saveSoon } from "./saved";

/** The person's conversation with a computer's main boss. */
export interface Chat {
  messages: ChatMessage[];
  /** There is more before the first of them. */
  more: boolean;
  outbox: Outbox;
  /** What the person has begun to write. */
  draft: string;
  /** Why the boss won't answer yet. */
  paused: string | null;
  stopping: boolean;
  problem: string | null;
}

export const NO_CHAT: Chat = { messages: [], more: false, outbox: [], draft: "", paused: null, stopping: false, problem: null };

export const useChats = create<{ chats: Record<string, Chat> }>(() => ({ chats: {} }));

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

const patchMessages = (id: string, messages: ChatMessage[], more: boolean): void => {
  patch(id, { messages, more });
  saveSoon(id, "chat", () => {
    const { messages: now, more: had } = chatOf(id);
    return { messages: now.slice(-KEPT_MESSAGES), more: had || now.length > KEPT_MESSAGES };
  });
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

/** The boss over everything in no group with a boss of its own. */
export const mainBoss = (bosses: readonly BossView[] | undefined): BossView | null =>
  bosses?.find((b) => b.scope.kind === "ungrouped") ?? null;

/** Computer `id` with its boss, while it can be asked. */
const reachable = (id: string): { computer: Computer; agent: string } | null => {
  const computer = computerOf(id);
  const boss = mainBoss(useLive.getState().desks[id]?.floor?.bosses);
  return computer && boss && open.has(id) && isOnline(id) ? { computer, agent: boss.agent } : null;
};

const dm = (agent: string, act: "say" | "stop"): string => `/api/desk/dm/${encodeURIComponent(agent)}/${act}`;

const readPage = async (computer: Computer, agent: string, before?: string): Promise<{ messages: ChatMessage[]; more: boolean }> => {
  const query = new URLSearchParams({ limit: String(PAGE), channel: DESK_DM, ...(before ? { before } : {}) });
  const path = `/api/desk/conversations/${encodeURIComponent(agent)}?${query}`;
  const page = await hubCall<{ messages?: HubMessage[]; more?: boolean }>(hubOf(computer), "GET", path);
  return { messages: (page.messages ?? []).map(fromHub), more: page.more ?? false };
};

/** The latest page with what was read before it: older messages stay while
 *  the two meet, and go when more was said between them than a page holds. */
export const joined = (
  was: Pick<Chat, "messages" | "more">,
  page: Pick<Chat, "messages" | "more">,
): Pick<Chat, "messages" | "more"> => {
  const first = page.messages[0];
  const meets = first ? was.messages.findIndex((m) => m.id === first.id) : -1;
  return meets > 0
    ? { messages: keepingSame(was.messages, [...was.messages.slice(0, meets), ...page.messages]), more: was.more }
    : { messages: keepingSame(was.messages, page.messages), more: page.more };
};

const readLatest = async (id: string): Promise<void> => {
  const to = reachable(id);
  if (!to) return;
  try {
    const page = await readPage(to.computer, to.agent);
    const { messages, more } = joined(chatOf(id), page);
    patchMessages(id, messages, more);
    patch(id, { problem: null });
    await patchOutbox(id, (box) => settled(box, page.messages.map((m) => m.clientId)));
  } catch (e) {
    patch(id, { problem: said(e) });
  }
};

/** Each conversation's read under way, and the one that follows it for
 *  what was said since that began. */
const reading = new Map<string, { now: Promise<void>; next: Promise<void> | null }>();

/** Reads the end of the conversation again. */
export const readChat = (id: string): Promise<void> => {
  const under = reading.get(id);
  if (under) return (under.next ??= under.now.then(() => readChat(id)));
  const now = readLatest(id).finally(() => reading.delete(id));
  reading.set(id, { now, next: null });
  return now;
};

export const readEarlier = async (id: string): Promise<void> => {
  const to = reachable(id);
  const first = chatOf(id).messages[0];
  if (!to || !first) return;
  try {
    const page = await readPage(to.computer, to.agent, first.id);
    if (chatOf(id).messages[0]?.id === first.id) patchMessages(id, prepend(page.messages, chatOf(id).messages), page.more);
  } catch (e) {
    patch(id, { problem: said(e) });
  }
};

/** Tells the computer the conversation was read up to its last message. */
export const markRead = async (id: string): Promise<void> => {
  const to = reachable(id);
  const last = chatOf(id).messages.at(-1);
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
const sendOne = async (id: string, computer: Computer, agent: string, message: Outgoing): Promise<number | null> => {
  const now = (change: Partial<Outgoing>) => patchOutbox(id, (box) => changed(box, message.id, change));
  await now({ state: "sending", tried: true, why: undefined });
  try {
    const body = { id: message.id, text: message.text };
    const { kept, paused } = await hubCall<{ kept: boolean; paused?: string }>(hubOf(computer), "POST", dm(agent, "say"), body);
    if (!kept) {
      await now({ state: "held" });
      return HELD_MS;
    }
    patch(id, { paused: paused ?? null });
    await now({ state: "kept" });
    await readChat(id);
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
      const to = reachable(id);
      const message = nextOf(chatOf(id).outbox);
      if (!to || !message) return;
      const again = await sendOne(id, to.computer, to.agent, message);
      if (again !== null) {
        if (open.has(id)) retries.set(id, setTimeout(() => void sendWaiting(id), again));
        return;
      }
    }
  } finally {
    sending.delete(id);
  }
};

export const draft = (id: string, text: string): void => patch(id, { draft: text });

/** Sends what the person wrote. */
export const say = async (id: string): Promise<void> => {
  const words = chatOf(id).draft.trim();
  if (!words) return;
  patch(id, { draft: "" });
  await patchOutbox(id, (box) => [...box, outgoing(words, crypto.randomUUID(), new Date().toISOString())]);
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
  const [kept, box] = await Promise.all([restore<Pick<Chat, "messages" | "more">>(id, "chat"), restore<Outbox>(id, "outbox")]);
  if (!computerOf(id)) return;
  open.add(id);
  patch(id, { ...(kept ?? {}), outbox: reopened(box ?? []) });
};

/** Reads what was said meanwhile, and sends what waits. */
export const resumeChat = (id: string): void => void readChat(id).then(() => sendWaiting(id));

export const forgetChat = (id: string): void => {
  open.delete(id);
  clearTimeout(retries.get(id));
  retries.delete(id);
  useChats.setState(({ chats }) => ({ chats: Object.fromEntries(Object.entries(chats).filter(([k]) => k !== id)) }));
};
