import { create } from "zustand";
import { carriesCard } from "../../src/chat/cards";
import { fromHub, type HubMessage } from "../../src/chat/history";
import { DESK_DM, type ChatMessage } from "../../src/chat/types";
import { HubError, hubCall } from "../../src/hub/client";
import { putConversationRead } from "../../src/hubs/surface";
import { agentOn, firstOf } from "./agents";
import { computerOf, hubOf, isOnline } from "./computers";
import { said } from "./errors";
import { keyOf, partsOf, withoutPlace } from "./keys";
import { readAgents, readFloor, useLive, type Desk } from "./live";
import type { Computer } from "./native";
import { changed, isCopy, isTheirs, keptOf, nextOf, outgoing, reopened, settled, without, type Outbox, type Outgoing } from "./outbox";
import { endOf, refreshed, withEarlier, type Read } from "./pages";
import { restore, save, saveSoon } from "./saved";
import { takingTurns } from "./turns";

/** What is kept of the person's conversation with an agent. */
interface Talked {
  /** What the agent was last called; null when nobody has said. */
  name: string | null;
  /** The higher, the later the person chose it; 0 when they never did. */
  used: number;
  /** None until it was first read. */
  read: Read<ChatMessage> | null;
}

export interface Chat extends Talked {
  /** The message the computer just took, until it says what the agent does
   *  with it, or for a while in which it could have. */
  taken: string | null;
  stopping: boolean;
  problem: string | null;
}

export const NO_CHAT: Chat = { name: null, used: 0, read: null, taken: null, stopping: false, problem: null };

export const NOTHING_READ: Read<ChatMessage> = { messages: [], before: null };

export const NO_MESSAGES: Outbox = [];

/** What the person put in a form's fields, by their names. */
export type Filled = Record<string, string | boolean | string[]>;

interface Chats {
  /** By `<computer>/<agent>`, as the drafts are. */
  chats: Record<string, Chat>;
  /** What the person has begun to write, apart from what a conversation
   *  is drawn from. */
  drafts: Record<string, string>;
  /** What they have begun to fill in, by conversation and form. */
  filled: Record<string, Record<string, Filled>>;
  /** The messages still to go to each computer, whichever agent each is
   *  for. None for one whose chats haven't been restored: nothing is kept
   *  over what wasn't read yet. */
  outboxes: Record<string, Outbox>;
}

export const useChats = create<Chats>(() => ({ chats: {}, drafts: {}, filled: {}, outboxes: {} }));

const KEPT_MESSAGES = 50;
/** How many conversations are kept of a computer, the last used of them. */
const KEPT_CHATS = 20;
const PAGE = 50;
const TAKEN_MS = 10_000;
const HELD_MS = 3_000;
const BUSY_MS = 15_000;
const RETRY_MS = 5_000;

/** The hub's code for a message to an agent that takes none from this
 *  phone. */
const BOSSES_ONLY = "phone_bosses_only";

const NOT_TAKEN = "It isn’t there any more, or can’t take messages from a phone.";
const NOT_STOPPED = "It can’t be stopped from a phone. Do it in Desk on your computer.";

const chatOf = (key: string): Chat => useChats.getState().chats[key] ?? NO_CHAT;
const readOf = (key: string): Read<ChatMessage> => chatOf(key).read ?? NOTHING_READ;

const isOpen = (place: string): boolean => place in useChats.getState().outboxes;

const sending = new Set<string>();
const retries = new Map<string, ReturnType<typeof setTimeout>>();

const patch = (key: string, change: Partial<Chat>): void => {
  if (!isOpen(partsOf(key).place)) return;
  useChats.setState(({ chats }) => ({ chats: { ...chats, [key]: { ...(chats[key] ?? NO_CHAT), ...change } } }));
};

/** Changes what is kept of a conversation, and its agent's name with it;
 *  writes nothing when that is as it was. */
const patchTalked = (key: string, change: Partial<Talked>): void => {
  const { place, id } = partsOf(key);
  const was = chatOf(key);
  const { name, used, read } = { ...was, ...change, name: agentOn(useLive.getState().desks[place], id, was.name).name };
  if (!isOpen(place) || (name === was.name && used === was.used && read === was.read)) return;
  patch(key, { name, used, read });
  saveSoon(place, "chat", () => keptOn(place));
};

const waitingFor = (key: string): Outbox => {
  const { place, id } = partsOf(key);
  return (useChats.getState().outboxes[place] ?? NO_MESSAGES).filter((m) => m.agent === id);
};

/** Changes the messages still to go to one agent, and keeps them so: one
 *  shown as waiting isn't lost with the app. */
const patchOutbox = async (key: string, change: (box: Outbox) => Outbox): Promise<void> => {
  const { place, id } = partsOf(key);
  const was = waitingFor(key);
  const box = change(was);
  if (!isOpen(place) || box === was) return;
  const outbox = [...useChats.getState().outboxes[place]!.filter((m) => m.agent !== id), ...box];
  useChats.setState(({ outboxes }) => ({ outboxes: { ...outboxes, [place]: outbox } }));
  await save(place, "outbox", outbox).catch((e: unknown) => {
    console.warn("the messages still to go weren’t kept:", e);
    patch(key, { problem: "This phone couldn’t save your message. Keep the app open until it’s sent." });
  });
};

/** The conversation the person chose last; null when they never did. */
export const latestOf = (chats: Chats["chats"]): string | null =>
  Object.keys(chats).reduce<string | null>((last, key) => (chats[key]!.used > (last ? chats[last]!.used : 0) ? key : last), null);

/** Takes the person to a conversation, now and when the app next opens. */
export const choose = (key: string): void => {
  const { chats } = useChats.getState();
  const latest = latestOf(chats);
  if (latest !== key) patchTalked(key, { used: (latest ? chats[latest]!.used : 0) + 1 });
};

/** The computer of `key`, while it can be asked. */
const reached = (key: string): Computer | null => {
  const { place } = partsOf(key);
  return isOpen(place) && isOnline(place) ? (computerOf(place) ?? null) : null;
};

const dm = (key: string, act: "say" | "stop"): string => `/api/desk/dm/${encodeURIComponent(partsOf(key).id)}/${act}`;

const isMissing = (e: unknown): boolean => e instanceof HubError && e.status === 404;

const readWhoIsThere = (place: string): Promise<unknown> => Promise.all([readFloor(place), readAgents(place)]);

const readPage = async (computer: Computer, key: string, before?: string): Promise<Read<ChatMessage>> => {
  const query = new URLSearchParams({ limit: String(PAGE), channel: DESK_DM, ...(before ? { before } : {}) });
  const path = `/api/desk/conversations/${encodeURIComponent(partsOf(key).id)}?${query}`;
  const page = await hubCall<{ messages?: HubMessage[]; more?: boolean }>(hubOf(computer), "GET", path);
  const messages = (page.messages ?? []).map(fromHub);
  return { messages, before: page.more ? (messages[0]?.id ?? null) : null };
};

/** Says why a conversation wasn't read: nothing of one whose agent is gone,
 *  which who is there now says. */
const unread = async (key: string, e: unknown): Promise<void> => {
  patch(key, { problem: isMissing(e) ? null : said(e) });
  if (isMissing(e)) await readWhoIsThere(partsOf(key).place);
};

export const readChat = takingTurns(async (key) => {
  const computer = reached(key);
  if (!computer) return;
  const kept = keptOf(waitingFor(key));
  try {
    const page = await readPage(computer, key);
    patchTalked(key, { read: refreshed(readOf(key), page) });
    patch(key, { problem: null });
    const { taken } = chatOf(key);
    if (taken !== null && answeredIn(page.messages, taken)) begun(key);
    await patchOutbox(key, (box) => settled(box, page.messages.map((m) => m.clientId), kept));
  } catch (e) {
    await unread(key, e);
  }
});

export const readEarlier = async (key: string): Promise<void> => {
  const computer = reached(key);
  const { before } = readOf(key);
  if (!computer || !before) return;
  try {
    const page = await readPage(computer, key, before);
    const was = readOf(key);
    if (was.before === before) patchTalked(key, { read: withEarlier(was, page) });
  } catch (e) {
    await unread(key, e);
  }
};

/** Tells the computer the conversation was read up to its last message. */
export const markRead = async (key: string): Promise<void> => {
  const computer = reached(key);
  const last = readOf(key).messages.at(-1);
  if (!computer || !last) return;
  await putConversationRead(hubOf(computer), partsOf(key).id, { channel: DESK_DM, at: last.at, message: last.id, mark: "advance" }).catch(
    (e: unknown) => console.warn("the conversation couldn’t be marked read:", e),
  );
};

/** What the phone shows of a conversation: a boss's working notes and its
 *  notices are left to the computer. */
export const shownIn = (messages: readonly ChatMessage[]): ChatMessage[] =>
  messages.filter((m) => !m.note && !m.reactsTo && !m.notice && (m.content.trim() !== "" || !!m.attachments?.length || carriesCard(m)));

/** The computer took `message`: its agent is about to begin. */
const took = (key: string, message: string): void => {
  patch(key, { taken: message });
  const wait = (): unknown =>
    setTimeout(() => {
      if (chatOf(key).taken !== message) return;
      if (reached(key)) begun(key);
      else wait();
    }, TAKEN_MS);
  wait();
};

/** Nothing more is guessed of the last message taken: the computer said. */
export const begun = (key: string): void => {
  if (chatOf(key).taken !== null) patch(key, { taken: null });
};

/** Whether `messages` answer the message of the phone's `id`. */
const answeredIn = (messages: readonly ChatMessage[], id: string): boolean => {
  const asked = messages.findIndex((m) => isCopy(m.clientId, id));
  return asked >= 0 && shownIn(messages.slice(asked)).some((m) => m.role === "assistant");
};

/** Sends `message`: how long until it's worth sending again, or null once
 *  the computer has settled it. */
const sendOne = async (key: string, computer: Computer, message: Outgoing): Promise<number | null> => {
  const now = (change: Partial<Outgoing>) => patchOutbox(key, (box) => changed(box, message.id, change));
  await now({ state: "sending", tried: true, why: undefined });
  try {
    const body = { id: message.id, text: message.text };
    const { kept, paused } = await hubCall<{ kept: boolean; paused?: string }>(hubOf(computer), "POST", dm(key, "say"), body);
    if (!kept) {
      await now({ state: "held" });
      return HELD_MS;
    }
    await now({ state: "kept" });
    if (!paused) took(key, message.id);
    await Promise.all([readChat(key), readFloor(computer.id)]);
    return null;
  } catch (e) {
    if (e instanceof HubError && e.status === 429) {
      await now({ state: "held", why: e.message });
      return BUSY_MS;
    }
    if (isMissing(e)) {
      await now({ state: "refused", why: NOT_TAKEN });
      await readWhoIsThere(computer.id);
      return null;
    }
    if (e instanceof HubError && e.status < 500) {
      await now({ state: "refused", why: e.message });
      if (e.code === BOSSES_ONLY) await readWhoIsThere(computer.id);
      return null;
    }
    await now({ state: "waiting" });
    return RETRY_MS;
  }
};

/** Sends what waits for one agent, in order, while its computer is online. */
export const sendWaiting = async (key: string): Promise<void> => {
  if (sending.has(key)) return;
  clearTimeout(retries.get(key));
  retries.delete(key);
  sending.add(key);
  try {
    for (;;) {
      const computer = reached(key);
      const message = nextOf(waitingFor(key));
      if (!computer || !message) return;
      const again = await sendOne(key, computer, message);
      if (again !== null) {
        if (isOpen(computer.id)) retries.set(key, setTimeout(() => void sendWaiting(key), again));
        return;
      }
    }
  } finally {
    sending.delete(key);
  }
};

export const draft = (key: string, text: string): void => {
  if (isOpen(partsOf(key).place)) useChats.setState(({ drafts }) => ({ drafts: { ...drafts, [key]: text } }));
};

export const filledIn = (key: string, form: string): Filled => useChats.getState().filled[key]?.[form] ?? {};

export const fill = (key: string, form: string, values: Filled): void => {
  if (isOpen(partsOf(key).place)) useChats.setState(({ filled }) => ({ filled: { ...filled, [key]: { ...filled[key], [form]: values } } }));
};

const send = async (key: string, id: string, text: string): Promise<void> => {
  choose(key);
  await patchOutbox(key, (box) => [...box, outgoing(partsOf(key).id, text, id, new Date().toISOString())]);
  await sendWaiting(key);
};

export const say = async (key: string): Promise<void> => {
  const words = (useChats.getState().drafts[key] ?? "").trim();
  if (!words) return;
  draft(key, "");
  await send(key, crypto.randomUUID(), words);
};

/** Resolves once the message is the person's to change no more: true when
 *  the computer has it, false when they took it back. */
const arrived = (key: string, id: string): Promise<boolean> =>
  new Promise((resolve) => {
    const check = (): void => {
      const left = waitingFor(key).find((m) => m.id === id);
      if (left && left.state !== "kept") return;
      stop();
      resolve(!!left || readOf(key).messages.some((m) => isCopy(m.clientId, id)));
    };
    const stop = useChats.subscribe(check);
    check();
  });

/** Sends what the person filled in, as any message; whether it arrived. */
export const answerForm = async (key: string, text: string): Promise<boolean> => {
  const id = crypto.randomUUID();
  const sent = send(key, id, text);
  const [there] = await Promise.all([arrived(key, id), sent]);
  return there;
};

export const takeBack = async (key: string, message: string): Promise<void> => {
  await patchOutbox(key, (box) => without(box, message));
  await sendWaiting(key);
};

export const sendAgain = async (key: string, message: string): Promise<void> => {
  await patchOutbox(key, (box) => changed(box, message, { state: "waiting", why: undefined }));
  await sendWaiting(key);
};

/** Stops what the agent is doing; false when nothing was, null when the
 *  computer didn't say. */
export const stopAgent = async (key: string): Promise<boolean | null> => {
  const computer = reached(key);
  if (!computer) return null;
  patch(key, { stopping: true, problem: null, taken: null });
  try {
    return (await hubCall<{ stopped: boolean }>(hubOf(computer), "POST", dm(key, "stop"))).stopped;
  } catch (e) {
    patch(key, { problem: isMissing(e) ? NOT_STOPPED : said(e) });
    return null;
  } finally {
    patch(key, { stopping: false });
  }
};

/** What is kept of a computer's conversations, by agent. */
interface Kept {
  agents: Record<string, Talked>;
}

/** The last used, and any a message is still held for. */
const keptOn = (place: string): Kept => {
  const { chats, outboxes } = useChats.getState();
  const waitedIn = new Set(outboxes[place]?.map((m) => m.agent));
  return {
    agents: Object.fromEntries(
      Object.entries(chats)
        .filter(([key]) => partsOf(key).place === place)
        .sort(([, a], [, b]) => b.used - a.used)
        .filter(([key], i) => i < KEPT_CHATS || waitedIn.has(partsOf(key).id))
        .map(([key, { name, used, read }]) => [partsOf(key).id, { name, used, read: read && endOf(read, KEPT_MESSAGES) }]),
    ),
  };
};

/** What was `kept`. An earlier version kept one conversation, without whose:
 *  its replies say, else it was with whoever `desk` had answer first. */
const talkedIn = (kept: Kept | Read<ChatMessage> | null, desk: Desk | null): Kept["agents"] => {
  if (!kept) return {};
  if ("agents" in kept) return kept.agents;
  const agent = kept.messages.findLast((m) => m.role === "assistant" && m.author?.id)?.author?.id ?? firstOf(desk ?? undefined);
  return agent ? { [agent]: { name: agentOn(desk ?? undefined, agent).name, used: 0, read: kept } } : {};
};

/** Shows what was kept of a computer's conversations, and the messages still
 *  to go; `desk` is what was kept of the computer itself. */
export const restoreChat = async (place: string, desk: Desk | null): Promise<void> => {
  const [kept, box] = await Promise.all([restore<Kept | Read<ChatMessage>>(place, "chat"), restore<Outbox>(place, "outbox")]);
  if (!computerOf(place)) return;
  const talked = Object.entries(talkedIn(kept, desk)).map(([agent, was]) => [keyOf(place, agent), { ...NO_CHAT, ...was }]);
  useChats.setState(({ chats, outboxes }) => ({
    chats: { ...chats, ...(Object.fromEntries(talked) as Chats["chats"]) },
    outboxes: { ...outboxes, [place]: reopened(box ?? []) },
  }));
};

/** Reads what was said meanwhile, and sends what waits. */
export const resume = (key: string): void => void readChat(key).then(() => sendWaiting(key));

/** Resumes a computer's conversations that a message waits in, and the one
 *  the person had last; not one whose agent is gone, unless there is
 *  something to send it. */
export const resumeChats = (place: string): void => {
  const { chats, outboxes } = useChats.getState();
  const last = latestOf(Object.fromEntries(Object.entries(chats).filter(([key]) => partsOf(key).place === place)));
  const desk = useLive.getState().desks[place];
  const agent = last ? partsOf(last).id : firstOf(desk);
  [...new Set([...(outboxes[place] ?? []).map((m) => m.agent), ...(agent ? [agent] : [])])]
    .map((id) => ({ key: keyOf(place, id), isGone: agentOn(desk, id).reach === "gone" }))
    .filter(({ key, isGone }) => !isGone || nextOf(waitingFor(key)))
    .forEach(({ key }) => resume(key));
};

/** Whether a message is the person's to settle in a conversation that isn't
 *  `shown`. */
export const isUnsettledElsewhere = (outboxes: Chats["outboxes"], shown: (key: string) => boolean): boolean =>
  Object.entries(outboxes).some(([place, box]) => box.some((m) => isTheirs(m) && !shown(keyOf(place, m.agent))));

const stopRetrying = (isOne: (key: string) => boolean): void =>
  [...retries].forEach(([key, timer]) => {
    if (!isOne(key)) return;
    clearTimeout(timer);
    retries.delete(key);
  });

/** Lets go of all the phone holds of one agent. */
export const forgetAgent = async (key: string): Promise<void> => {
  const { place } = partsOf(key);
  stopRetrying((k) => k === key);
  useChats.setState(({ chats: { [key]: _chat, ...chats }, drafts: { [key]: _draft, ...drafts }, filled: { [key]: _filled, ...filled } }) => ({ chats, drafts, filled }));
  saveSoon(place, "chat", () => keptOn(place));
  await patchOutbox(key, () => NO_MESSAGES);
};

export const forgetChats = (place: string): void => {
  stopRetrying((key) => partsOf(key).place === place);
  useChats.setState(({ chats, drafts, filled, outboxes: { [place]: _box, ...outboxes } }) => ({
    chats: withoutPlace(chats, place),
    drafts: withoutPlace(drafts, place),
    filled: withoutPlace(filled, place),
    outboxes,
  }));
};
