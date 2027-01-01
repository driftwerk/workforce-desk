import { create } from "zustand";
import { carriesCard } from "../../src/chat/cards";
import { fromHub, type HubMessage } from "../../src/chat/history";
import { DESK_DM, type ChatMessage } from "../../src/chat/types";
import { HubError, hubCall, refusal } from "../../src/hub/client";
import { pairedHub } from "../../src/hub/net";
import { putConversationRead } from "../../src/hubs/surface";
import { agentOn, firstOf } from "./agents";
import { attachedTo, forgetAttached, forgetAttachedAt, sayOfAttached, takeAttached } from "./attaching";
import { isCommand } from "./commands";
import { said } from "./errors";
import { keyOf, partsOf, withoutPlace } from "./keys";
import { confirms, hasGoneOn, lastUnanswered, liveIn, mayBeCommand, overIn, unansweredIn, type Unanswered } from "./line";
import { forgetAsked, forgetLines, holdLine, lineOf, renewLine, sendOn, showNoMore, standsOn, stopOn } from "./lines";
import { doubt, readAgents, readFloor, useLive, type Desk } from "./live";
import { endTalk, followTalk, interruptTalk, listenAs, startTalk, tookBackTalk, typeInTalk, type Computer, type MissingModel, type TalkListening, type TalkRefusal, type TalkView, type Workspace } from "./native";
import { aged, canTakeBack, changed, following, isCopy, isOver, isTheirs, keptOf, nextOf, outgoing, reopened, settled, without, type Carried, type Outbox, type Outgoing } from "./outbox";
import { canPack, dropBut, forgetParcels, forgetParcelsOf, giveBackOldParcels, isKnownThere, letGoOfArrived, pack, packAgain, restoreParcels, sendParcels, takeBackFrom, unpack, useParcels, type Parcel } from "./parcels";
import { endOf, refreshed, withEarlier, type Read } from "./pages";
import { atHand, seen } from "./pictures";
import { hubOf, isLetGo, isReached, isWorkspace, placeOf, type Place } from "./places";
import { restore, save, saveSoon } from "./saved";
import { isTaken, letsGo, runningIn, takes, understood, useSpoken } from "./spoken";
import { sleep, takingTurns } from "./turns";
import { speakerFor } from "./voices";

/** What is kept of the person's conversation with an agent. */
interface Talked {
  /** What the agent was last called; null when nobody has said. */
  name: string | null;
  /** The higher, the later the person chose it; 0 when they never did. */
  used: number;
  /** None until it was first read. */
  read: Read<ChatMessage> | null;
}

/** What a workspace answered by itself, and what it was asked. It keeps
 *  neither, so only this phone shows them, while the app is open. */
export interface Aside {
  /** The message it came after; null for none. */
  after: string | null;
  asked: string;
  answer: string;
  at: string;
}

export interface Chat extends Talked {
  /** The message a computer just took, until it says what the agent does
   *  with it, or for a while in which it could have. */
  taken: string | null;
  stopping: boolean;
  problem: string | null;
  /** Why the person's last message has no answer, when that was said. */
  why: string | null;
  asides: readonly Aside[];
}

export const NO_CHAT: Chat = { name: null, used: 0, read: null, taken: null, stopping: false, problem: null, why: null, asides: [] };

export const NOTHING_READ: Read<ChatMessage> = { messages: [], before: null };

export const NO_MESSAGES: Outbox = [];

/** What the person put in a form's fields, by their names. */
export type Filled = Record<string, string | boolean | string[]>;

interface Chats {
  /** By `<place>/<agent>`, as the drafts are. */
  chats: Record<string, Chat>;
  /** What the person has begun to write, apart from what a conversation
   *  is drawn from. */
  drafts: Record<string, string>;
  /** What they have begun to fill in, by conversation and form. */
  filled: Record<string, Record<string, Filled>>;
  /** The messages still to go to each place, whichever agent each is
   *  for. None for one whose chats haven't been restored: nothing is kept
   *  over what wasn't read yet. */
  outboxes: Record<string, Outbox>;
}

export const useChats = create<Chats>(() => ({ chats: {}, drafts: {}, filled: {}, outboxes: {} }));

const KEPT_MESSAGES = 50;
/** How many conversations are kept of a place, the last used of them. */
const KEPT_CHATS = 20;
const PAGE = 50;
const TAKEN_MS = 10_000;
const HELD_MS = 3_000;
const BUSY_MS = 15_000;
const RETRY_MS = 5_000;
/** The same for a workspace that seems to have no conversations: it's old,
 *  or only being brought up to date. */
const OLD_MS = 60_000;
/** How long a workspace may take to keep a message that was lost sight of. */
const KEEPS_MS = 5_000;
/** When a conversation is read again after its agent was asked to stop: what
 *  came of that isn't said. */
const AFTER_STOP_MS = [1_000, 3_000];
/** How long talking waits for a message on its way to be settled. */
const HANDS_OVER_MS = 5_000;
/** How long a spoken conversation may take to give its messages back. */
const GIVEN_BACK_MS = 10_000;
/** How long the native side may take to say which spoken conversation there
 *  is, and that one has begun. */
const FOLLOWS_MS = 5_000;
const BEGINS_MS = 10_000;
/** How long to wait before following it is tried again. */
export const FOLLOWS_AGAIN_MS = 2_000;

/** The hub's code for a message to an agent that takes none from this
 *  phone. */
const BOSSES_ONLY = "phone_bosses_only";

const NOT_TAKEN = "It isn’t there any more, or can’t take messages from a phone.";
/** Of one given back so, once its agent is there again. */
const WAS_NOT_TAKEN = "It couldn’t be sent at the time.";
const WAITED = "It waited for more than a day.";
const UNCONFIRMED = "This workspace can’t confirm messages from a phone. Write in Desk on your computer.";
const NOT_CONNECTED = "This phone isn’t connected to it just now. Try again in a moment.";
const BUSY = "It’s busy with something else. Try again in a moment.";
const TOO_OLD = "This workspace is too old to show its chats here.";
const GONE_ON = "It wasn’t sent again, as the conversation has gone on since.";
const NOT_READ_BACK = "It couldn’t be read back after you talked, so it isn’t sent by itself.";
const TALKS_ELSEWHERE = "You’re talking with someone else. End that first.";
const NOT_READY = "This phone is still reading what it kept. Send it again in a moment.";
const UNKEPT = "This phone couldn’t save your message. Keep the app open until it’s sent.";
const COMMANDS_CARRY_NONE = "A command can’t take pictures or files. Remove them, or write something else.";
const NOT_STOPPED = "It can’t be stopped from a phone. Do it in Desk on your computer.";

const chatOf = (key: string): Chat => useChats.getState().chats[key] ?? NO_CHAT;
const readOf = (key: string): Read<ChatMessage> => chatOf(key).read ?? NOTHING_READ;

const isOpen = (place: string): boolean => place in useChats.getState().outboxes;

const sending = new Map<string, Promise<void>>();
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

/** The files that this phone keeps for `box`: until a message is kept, its
 *  place may let go of them. */
const heldFor = (box: Outbox): string[] => box.flatMap((m) => (m.state === "kept" ? [] : (m.files ?? []).flatMap((f) => f.id ?? [])));

const holds = (place: string): ReadonlySet<string> => new Set(heldFor(useChats.getState().outboxes[place] ?? NO_MESSAGES));

/** Shows `box` as the messages still to go to one agent: all of its place's. */
const setBox = (key: string, box: Outbox): Outbox => {
  const { place, id } = partsOf(key);
  const held = heldFor(waitingFor(key));
  const outbox = [...useChats.getState().outboxes[place]!.filter((m) => m.agent !== id), ...box];
  useChats.setState(({ outboxes }) => ({ outboxes: { ...outboxes, [place]: outbox } }));
  mind(key);
  void dropBut(place, held, holds(place));
  return outbox;
};

/** Shows `box` as the messages still to go to one agent, and keeps it. */
const keepBox = (key: string, box: Outbox): Promise<void> =>
  save(partsOf(key).place, "outbox", setBox(key, box)).catch((e: unknown) => {
    console.warn("the messages still to go weren’t kept:", e);
    patch(key, { problem: UNKEPT });
  });

/** Changes the messages still to go to one agent, and keeps them so: one
 *  shown as waiting isn't lost with the app. Not while they are a spoken
 *  conversation's. */
const patchOutbox = async (key: string, change: (box: Outbox) => Outbox): Promise<void> => {
  const { place } = partsOf(key);
  const was = waitingFor(key);
  const box = change(was);
  if (!isOpen(place) || isTaken(key) || box === was) return;
  await keepBox(key, box);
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

/** Where `key` is, while it can be asked. */
const reached = (key: string): Place | null => {
  const { place: id } = partsOf(key);
  const place = isOpen(id) ? placeOf(id) : undefined;
  return place && isReached(place) ? place : null;
};

const isOnWorkspace = (key: string): boolean => {
  const place = placeOf(partsOf(key).place);
  return !!place && isWorkspace(place);
};

/** Keeps a workspace's conversation connected until the returned function is
 *  called: its answers are followed as they are written, with a screen or
 *  without. */
export const follow = (key: string): (() => void) => holdLine(key, (onlyReads) => (onlyReads ? void readChat(key) : resume(key)));

/** How to let go of each conversation that a message holds connected. */
const minded = new Map<string, () => void>();

const mind = (key: string): void => {
  const isWaiting = isOnWorkspace(key) && !isTaken(key) && waitingFor(key).some((m) => !isOver(m) && !isTheirs(m));
  if (isWaiting && !minded.has(key)) minded.set(key, follow(key));
  if (isWaiting) return;
  minded.get(key)?.();
  minded.delete(key);
};

const dm = (key: string, act: "say" | "stop"): string => `/api/desk/dm/${encodeURIComponent(partsOf(key).id)}/${act}`;

/** The code, of the phone's own, for a workspace that keeps no conversation
 *  for Desk. */
const NO_CHATS = "no_chats";

/** What a place refuses that asking again may get. */
const MAY_PASS: ReadonlySet<number> = new Set([401, 408, 429]);

/** Whether `e` stays so however often its place is asked. */
const isLasting = (e: unknown): e is HubError => e instanceof HubError && e.status >= 400 && e.status < 500 && !MAY_PASS.has(e.status);

const isMissing = (e: unknown): boolean => e instanceof HubError && e.status === 404;

const readWhoIsThere = (id: string): Promise<unknown> => Promise.all([readFloor(id), readAgents(id)]);

const sayWhy = (key: string, e: unknown): string => said(e, isOnWorkspace(key) ? "The workspace" : undefined);

/** Whether `agent` is in its workspace, by the list of agents last read; null
 *  when that couldn't be. */
const isIn = ({ id }: Workspace, agent: string): boolean | null => {
  const { desks, fresh } = useLive.getState();
  return fresh[id]?.agents === "read" ? agentOn(desks[id], agent).reach !== "gone" : null;
};

/** Whether `res` says that there is no such thing: with a web page, as an
 *  older workspace does and what stands before one while that restarts. */
const saysNone = (res: Response): boolean =>
  res.status === 404 || res.status === 405 || (res.ok && !(res.headers.get("content-type") ?? "").includes("json"));

/** What it means that a workspace has no conversation with `agent`, by who it
 *  says is there: only one that is gone stays so for sure. */
const whyNone = async (place: Workspace, agent: string, isFirst: boolean): Promise<HubError> => {
  await readAgents(place.id);
  const there = isIn(place, agent);
  if (there === false) return new HubError(404, NOT_TAKEN);
  return there && isFirst ? new HubError(501, TOO_OLD, NO_CHATS) : new HubError(503, "unavailable");
};

const readPage = async (place: Place, key: string, before?: string): Promise<Read<ChatMessage>> => {
  const query = new URLSearchParams({ limit: String(PAGE), channel: DESK_DM, ...(before ? { before } : {}) });
  const path = `/api/desk/conversations/${encodeURIComponent(partsOf(key).id)}?${query}`;
  const res = await pairedHub(hubOf(place)).fetch("GET", path);
  if (isWorkspace(place) && saysNone(res)) throw await whyNone(place, partsOf(key).id, !before);
  if (!res.ok) throw await refusal(res);
  const page = (await res.json()) as { messages?: HubMessage[]; more?: boolean };
  const messages = (page.messages ?? []).map(fromHub);
  return { messages, before: page.more ? (messages[0]?.id ?? null) : null };
};

/** Says why a conversation wasn't read: nothing of one whose agent is gone,
 *  which who is there now says. */
const unread = async (key: string, e: unknown): Promise<void> => {
  patch(key, { problem: isMissing(e) ? null : sayWhy(key, e) });
  if (!isMissing(e)) doubt(partsOf(key).place, e);
  else if (!isOnWorkspace(key)) await readWhoIsThere(partsOf(key).place);
};

/** Whether a workspace's message was given up for want of its agent or of
 *  conversations, or for the time it took to find out what became of it. */
const isGivenUp = (m: Outgoing): boolean => isTheirs(m) && (m.why === NOT_TAKEN || m.why === TOO_OLD || (m.state === "unsure" && m.why === WAITED));

/** How much longer a workspace may take to keep a message it was sent. */
const keepsFor = ({ at, triedAt }: Outgoing): number => {
  const since = Date.now() - Date.parse(triedAt ?? at);
  return since >= 0 && since < KEEPS_MS ? KEEPS_MS - since : 0;
};

/** Whether the workspace has `message`, as its conversation says now. */
const isKept = async (key: string, place: Workspace, { id, after }: Outgoing): Promise<boolean> => {
  let before: string | undefined;
  for (;;) {
    const page = await readPage(place, key, before);
    if (page.messages.some((m) => isCopy(m.clientId, id))) return true;
    if (!page.before || page.messages.some((m) => m.id === after)) return false;
    before = page.before;
  }
};

/** How a message given up stands once it wasn't found. */
const notFound = (m: Outgoing): Partial<Outgoing> =>
  // A command isn't kept, so that it isn't there says nothing of it.
  m.tried && mayBeCommand(m.text) ? { why: undefined } : { state: "refused", why: m.why === WAITED ? WAITED : WAS_NOT_TAKEN };

/** A look for messages through a conversation, from its end: for which, by
 *  when each was sent, and how far it got. */
interface Look {
  for: ReadonlySet<string>;
  before: string | undefined;
}

const looks = new Map<string, Look>();

/** Says how the messages given up stand, once `key` could be read: those that
 *  may have been sent are looked for, on from where that last failed. None
 *  goes again by itself: the person was told that it didn't, and may have
 *  said it elsewhere since. */
const lookForGivenUp = takingTurns(async (key): Promise<void> => {
  const place = reached(key);
  if (!place || !isWorkspace(place) || isTaken(key) || isIn(place, partsOf(key).id) === false) return;
  const sent = (m: Outgoing): string => `${m.id} ${m.triedAt}`;
  const givenUp = (): Outbox => waitingFor(key).filter((m) => isGivenUp(m) && !(m.tried && keepsFor(m) > 0));
  // Not what the person has settled meanwhile.
  const settle = (m: Outgoing, how: (box: Outbox) => Outbox): Promise<void> =>
    patchOutbox(key, (box) => (box.some((o) => o.id === m.id && isGivenUp(o)) ? how(box) : box));
  for (const m of givenUp()) if (!m.tried) await settle(m, (box) => changed(box, m.id, notFound(m)));
  const look = looks.get(key) ?? { for: new Set(givenUp().map(sent)), before: undefined };
  looks.set(key, look);
  try {
    for (;;) {
      const left = givenUp().filter((m) => look.for.has(sent(m)));
      if (left.length === 0) break;
      const page = await readPage(place, key, look.before);
      for (const m of left) {
        if (page.messages.some((o) => isCopy(o.clientId, m.id))) {
          await settle(m, (box) => without(box, m.id));
          void sendWaiting(key);
        } else if (!page.before || page.messages.some((o) => o.id === m.after)) await settle(m, (box) => changed(box, m.id, notFound(m)));
      }
      look.before = page.before ?? undefined;
    }
    looks.delete(key);
  } catch (e) {
    if (isLasting(e)) looks.delete(key);
    doubt(place.id, e);
  }
});

/** Gives back what has waited too long to go to a workspace. */
const giveBackOld = async (key: string): Promise<void> => {
  if (isOnWorkspace(key)) await patchOutbox(key, (box) => aged(box, Date.now(), WAITED));
};

/** Takes away what went wrong, or, if it `isRead`, that the conversation has
 *  gone on: the person has seen that once they write. */
const clearProblem = (key: string, isRead = false): void => {
  if ((chatOf(key).problem === GONE_ON) === isRead) patch(key, { problem: null });
};

const lastAsked = (messages: readonly ChatMessage[]): string | undefined => messages.findLast((m) => m.role === "user")?.id;

/** Reads the newest of a conversation: why it couldn't be, if it was asked
 *  for in vain. */
export const readChat = takingTurns(async (key): Promise<unknown> => {
  const place = reached(key);
  if (!place) return null;
  const kept = keptOf(waitingFor(key));
  const line = lineOf(key);
  const over = overIn(line);
  try {
    const page = await readPage(place, key);
    const asked = lastAsked(readOf(key).messages);
    if (line.asked && asked && asked !== lastAsked(page.messages)) forgetAsked(key);
    patchTalked(key, { read: refreshed(readOf(key), page) });
    showTaken(key);
    clearProblem(key);
    const { taken } = chatOf(key);
    if (taken !== null && answeredIn(page.messages, taken)) begun(key);
    const why = over.map((ref) => line.turns[ref]?.error).findLast(Boolean);
    if (why) patch(key, { why });
    showNoMore(key, over);
    const unsettled = (): number => waitingFor(key).filter(isTheirs).length;
    const were = unsettled();
    await patchOutbox(key, (box) => settled(isWorkspace(place) ? box : following(box, shownIn(page.messages)), page.messages.map((m) => m.clientId), kept));
    await letGoOfArrived(place.id, (id) => page.messages.some((m) => isCopy(m.clientId, id)));
    if (unsettled() < were) void sendWaiting(key);
    void lookForGivenUp(key);
    return null;
  } catch (e) {
    await unread(key, e);
    return e;
  }
});

export const readEarlier = async (key: string): Promise<void> => {
  const place = reached(key);
  const { before } = readOf(key);
  if (!place || !before) return;
  try {
    const page = await readPage(place, key, before);
    const was = readOf(key);
    if (was.before === before) patchTalked(key, { read: withEarlier(was, page) });
  } catch (e) {
    await unread(key, e);
  }
};

/** Tells its place that the conversation was read up to its last message. */
export const markRead = async (key: string): Promise<void> => {
  const place = reached(key);
  const last = readOf(key).messages.at(-1);
  if (!place || !last) return;
  await putConversationRead(hubOf(place), partsOf(key).id, { channel: DESK_DM, at: last.at, message: last.id, mark: "advance" }).catch(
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

/** What follows a try to send a message: the `next` one; how long until it's
 *  worth trying again; or that it `waits` for its line. */
type Then = "next" | "waits" | number;

/** Sends `message` to a computer. */
const sendToComputer = async (key: string, computer: Computer, message: Outgoing): Promise<Then> => {
  const now = (change: Partial<Outgoing>) => patchOutbox(key, (box) => changed(box, message.id, change));
  await now({ state: "sending", tried: true, why: undefined });
  try {
    const files = message.files?.flatMap((f) => f.id ?? []);
    const body = { id: message.id, text: message.text, ...(files?.length && { files }) };
    const { kept, stopped, paused } = await hubCall<{ kept: boolean; stopped?: boolean; paused?: string }>(hubOf(computer), "POST", dm(key, "say"), body);
    if (stopped) {
      await now({ state: "stopped" });
      return "next";
    }
    if (!kept) {
      await now({ state: "held" });
      return HELD_MS;
    }
    await now({ state: "kept" });
    if (!paused) took(key, message.id);
    await Promise.all([readChat(key), readFloor(computer.id)]);
    return "next";
  } catch (e) {
    if (e instanceof HubError && e.status === 429) {
      await now({ state: "held", why: sayWhy(key, e) });
      return BUSY_MS;
    }
    if (isMissing(e)) {
      await now({ state: "refused", why: NOT_TAKEN });
      await readWhoIsThere(computer.id);
      return "next";
    }
    if (e instanceof HubError && e.status < 500) {
      await now({ state: "refused", why: sayWhy(key, e) });
      if (e.code === BOSSES_ONLY) await readWhoIsThere(computer.id);
      return "next";
    }
    await now({ state: "waiting" });
    return RETRY_MS;
  }
};

/** Whether `agent` isn't in its workspace any more, as that says once more. */
const isGone = async (place: Workspace, agent: string): Promise<boolean> => {
  if (isIn(place, agent) !== false) return false;
  await readAgents(place.id);
  return isIn(place, agent) === false;
};

/** Sends `message` to a workspace. It's known to be there only once its
 *  conversation shows it, so that is read before a message goes again: it
 *  never goes twice, and one that may be neither there nor lost is the
 *  person's to settle. */
const sendToWorkspace = async (key: string, place: Workspace, message: Outgoing): Promise<Then> => {
  const { id, text, files, tried, again } = message;
  const now = (change: Partial<Outgoing>) => patchOutbox(key, (box) => changed(box, id, change));
  const isThere = async (): Promise<boolean> => {
    if (!(await isKept(key, place, message))) return false;
    await now({ state: "kept", why: undefined });
    await readChat(key);
    return true;
  };
  /** The same once it was sent; null when that can't be told. */
  const isThereNow = (): Promise<boolean | null> =>
    isThere().catch((e: unknown) => {
      doubt(place.id, e);
      return null;
    });
  /** What follows when what comes before sending failed as `e`. */
  const unready = async (e: unknown): Promise<Then> => {
    doubt(place.id, e);
    if (isLasting(e)) {
      await now({ state: tried ? "unsure" : "refused", why: sayWhy(key, e) });
      return "next";
    }
    if (!(e instanceof HubError)) return RETRY_MS;
    if (e.code === NO_CHATS) await now({ state: "waiting", why: e.message });
    return e.code === NO_CHATS ? OLD_MS : e.status === 429 ? BUSY_MS : RETRY_MS;
  };
  if (await isGone(place, message.agent)) return unready(new HubError(404, NOT_TAKEN));
  const line = lineOf(key);
  if (!line.features) return "waits";
  if (!confirms(line)) {
    await now({ state: "refused", why: UNCONFIRMED });
    return "next";
  }
  if (tried) {
    const wait = keepsFor(message);
    if (wait > 0) return wait;
    try {
      if (await isThere()) return "next";
    } catch (e) {
      return unready(e);
    }
    if (mayBeCommand(text)) {
      await now({ state: "unsure" });
      return "next";
    }
    // It isn't there, so it's only being seen to again, and can be let go of.
    if (again) {
      await now({ state: "waiting", tried: false });
      return "next";
    }
  }
  if (again) {
    try {
      const goes = await isUnanswered(key, again);
      if (goes === null) return liveIn(lineOf(key)).length > 0 ? BUSY_MS : RETRY_MS;
      if (!goes) {
        await patchOutbox(key, (box) => without(box, id));
        if (hasGoneOn(readOf(key).messages, again)) patch(key, { problem: GONE_ON });
        return "next";
      }
    } catch (e) {
      return unready(e);
    }
  }
  if (liveIn(lineOf(key)).some((t) => t.ref)) {
    await now({ state: "held" });
    return BUSY_MS;
  }
  const failed = chatOf(key).read === null ? await readChat(key) : null;
  if (failed) return unready(failed);
  const { read } = chatOf(key);
  if (read === null) return RETRY_MS;
  // It may have been taken back, or given back, while all that was asked.
  await giveBackOld(key);
  if (nextOf(waitingFor(key))?.id !== id) return "next";
  const after = message.after === undefined ? (read.messages.at(-1)?.id ?? null) : message.after;
  await now({ state: "sending", tried: true, triedAt: new Date().toISOString(), after, why: undefined });
  patch(key, { why: null });
  clearProblem(key);
  const sent = sendOn(key, { id, text, files });
  const first = await sent.next();
  if (first.type === "begun" && (await isThereNow())) return "next";
  const word = first.type === "begun" ? await sent.next() : first;
  switch (word.type) {
    case "unsent":
      await now({ state: "waiting", tried });
      return RETRY_MS;
    case "busy":
      await now({ state: "held", tried });
      return BUSY_MS;
    case "lost":
      await now({ state: "waiting" });
      return KEEPS_MS;
    case "command":
      patch(key, { asides: [...chatOf(key).asides, { after: shownIn(readOf(key).messages).at(-1)?.id ?? null, asked: text, answer: word.answer, at: new Date().toISOString() }] });
      await patchOutbox(key, (box) => without(box, id));
      renewLine(key);
      return "next";
    case "refused": {
      const there = await isThereNow();
      if (!there) await now({ state: there === null ? "unsure" : "refused", why: word.why });
      return "next";
    }
    default:
      if (word.type === "stopped") for (const ms of AFTER_STOP_MS) await sleep(ms);
      if (!(await isThereNow())) await now({ state: "unsure" });
      return "next";
  }
};

const sendOne = (key: string, place: Place, message: Outgoing): Promise<Then> =>
  isWorkspace(place) ? sendToWorkspace(key, place, message) : sendToComputer(key, place, message);

/** The conversation whose messages are about to be handed over. */
let handing: string | null = null;
/** How it is to be listened to there, if that was said. */
let listensAs: TalkListening | undefined;
/** Settled once the last spoken conversation has begun, or couldn't. */
let begins: Promise<unknown> = Promise.resolve();

/** Whether the page is the one to send what waits for an agent. */
const isOurs = (key: string): boolean => handing !== key && !isTaken(key);

const sendAll = async (key: string): Promise<void> => {
  while (isOurs(key)) {
    await giveBackOld(key);
    const place = reached(key);
    const message = nextOf(waitingFor(key));
    if (!place || !message || !isOurs(key)) return;
    const unsure = notKnownThere(key);
    if (unsure.length > 0) {
      if (!canPack(place.id)) return;
      await packAnew(key, unsure);
      continue;
    }
    const then = await sendOne(key, place, message);
    if (then === "next") continue;
    if (then !== "waits" && isOpen(place.id) && isOurs(key)) retries.set(key, setTimeout(() => void sendWaiting(key), then));
    return;
  }
};

/** Sends what waits for one agent, in order, while its place can be reached. */
export const sendWaiting = async (key: string): Promise<void> => {
  if (sending.has(key)) return;
  clearTimeout(retries.get(key));
  retries.delete(key);
  const all = sendAll(key).finally(() => sending.delete(key));
  sending.set(key, all);
  await all;
};

/** What was typed in a spoken conversation that it doesn't show yet. */
let typed: Outbox = [];
/** What was stopped and is sent anew in one, which still has it. */
const replaced = new Set<string>();

const butFor = (box: Outbox, ids: ReadonlySet<string>): Outbox => box.filter((m) => !ids.has(m.id));

/** The messages a spoken conversation `has`, as the page shows them: with what
 *  was just typed, and each where it was before. */
const boxOf = (key: string, has: Outbox): Outbox => {
  const places = new Map(waitingFor(key).map((m) => [m.id, m.after]));
  const all = [...butFor(has, replaced), ...butFor(typed, new Set(has.map((m) => m.id)))];
  return all.map((m) => (m.after === undefined && places.get(m.id) !== undefined ? { ...m, after: places.get(m.id) } : m));
};

/** Shows how the messages of the spoken conversation stand. */
const showTaken = (key: string): void => {
  const { view } = useSpoken.getState();
  const { place, id } = partsOf(key);
  if (!isTaken(key) || !isOpen(place) || view?.place !== place || view.agent !== id) return;
  const box = boxOf(key, view.messages);
  const has = new Set(view.messages.map((m) => m.id));
  typed = butFor(typed, has);
  const { messages } = readOf(key);
  const placed = isOnWorkspace(key) ? box : following(box, shownIn(messages));
  setBox(key, settled(placed, messages.map((m) => m.clientId), new Set()));
};

/** No messages are a spoken conversation's any more. */
const takesNone = (): void => {
  typed = [];
  replaced.clear();
  letsGo();
};

/** The messages of `key` are the page's again: what the outbox now holds. */
const goesOnWith = async (key: string, left: Outbox): Promise<void> => {
  const box = reopened(boxOf(key, left));
  takesNone();
  await patchOutbox(key, () => box);
  resume(key);
};

/** Takes back what a spoken conversation that is over left. The native side
 *  keeps an older outbox of the page's from undoing it until it is told. */
const takeOver = takingTurns(async (key): Promise<void> => {
  const { place, id } = partsOf(key);
  if (!isTaken(key) || useSpoken.getState().view?.phase !== "ended") return;
  const tookBack = (): Promise<void> => tookBackTalk().catch((e: unknown) => console.warn("the messages weren’t taken back:", e));
  if (isLetGo(place)) {
    takesNone();
    return tookBack();
  }
  if (!isOpen(place)) return;
  const all = await restore<Outbox>(place, "outbox");
  const shown = useSpoken.getState().view?.messages ?? [];
  await tookBack();
  if (!all) typed = typed.map(notByItself);
  await goesOnWith(key, all ? all.filter((m) => m.agent === id) : shown.map(notByItself));
});

/** `m`, of which it isn't known how it stands now, as the person's to send. */
const notByItself = (m: Outgoing): Outgoing => (isOver(m) || isTheirs(m) ? m : { ...m, state: m.tried ? "unsure" : "refused", why: NOT_READ_BACK });

/** Resolves once the messages of `key` are the page's. */
const givenBack = (key: string): Promise<void> =>
  new Promise((resolve) => {
    const check = (): void => {
      if (isTaken(key)) return;
      stop();
      resolve();
    };
    const stop = useSpoken.subscribe(check);
    check();
  });

const hearTalk = (heard: TalkView | null): void => {
  const view = heard && understood(heard);
  // The first that is heard may have ended while no page was there.
  const isFirst = useSpoken.getState().view === null;
  useSpoken.setState({ view });
  if (!view) return;
  const key = keyOf(view.place, view.agent);
  if (isFirst || view.phase !== "ended") takes(key);
  if (view.phase !== "ended") {
    mind(key);
    showTaken(key);
  } else if (isTaken(key)) void takeOver(key);
};

/** Follows the spoken conversation from now on: `first` gets how it is, and
 *  the page hears the rest. Resolves to whether that was told in time. */
const follows = (first: (view: TalkView | null) => void): Promise<boolean> =>
  new Promise((resolve) => {
    let hears = first;
    const settles = (isTold: boolean): void => {
      clearTimeout(late);
      resolve(isTold);
    };
    const late = setTimeout(() => settles(false), FOLLOWS_MS);
    followTalk((view) => {
      const hear = hears;
      hears = hearTalk;
      hear(view);
      settles(true);
    }).catch((e: unknown) => {
      console.error("following the spoken conversation failed:", e);
      settles(false);
    });
  });

let talkKnown: Promise<boolean> | null = null;

/** Resolves once it's known whether there is a spoken conversation, as its
 *  messages aren't the page's to send; or to false when that can't be told,
 *  and the next who asks tries again. */
export const followingTalk = (): Promise<boolean> =>
  (talkKnown ??= follows(hearTalk).then((isKnown) => {
    if (!isKnown) talkKnown = null;
    return isKnown;
  }));

/** No conversation began: `view` is of another that there is instead. */
class NotBegun extends Error {
  constructor(readonly view: TalkView | null) {
    super("no conversation began");
  }
}

/** Told once the native side took it that the person ended what they talk in. */
let tookEnd = (): void => undefined;

/** Ends the spoken conversation. Resolves once the native side took that. */
export const endTalking = async (): Promise<void> => {
  // Another may have begun by the time it's answered.
  const took = tookEnd;
  await endTalk();
  took();
};

/** Resolves once `start` is answered, or the conversation with `key` is heard
 *  of. The answer may be lost: then the native side is asked what there is,
 *  until it says so or took that the person ended it, and only a refusal, or
 *  that there is nothing new since the `last`, rejects. Until then the
 *  messages may be the conversation's. */
const isBegun = (key: string, start: Promise<void>, last: TalkView | null): Promise<void> =>
  new Promise((resolve, reject) => {
    let isSettled = false;
    let isEnded = false;
    let isAsking = false;
    const settles = (): void => {
      isSettled = true;
      clearTimeout(late);
      stop();
    };
    const told = (heard: TalkView | null): void => {
      const view = heard && JSON.stringify(understood(heard)) !== JSON.stringify(last) ? heard : null;
      if (view && (isSettled || keyOf(view.place, view.agent) === key)) return hearTalk(view);
      if (isSettled) return;
      settles();
      reject(new NotBegun(view));
    };
    const finds = async (): Promise<void> => {
      if (isAsking) return;
      isAsking = true;
      clearTimeout(late);
      while (!isSettled && !(await follows(told))) {
        if (isEnded) return told(null);
        await sleep(FOLLOWS_AGAIN_MS);
      }
    };
    const late = setTimeout(() => void finds(), BEGINS_MS);
    const stop = useSpoken.subscribe((now) => {
      if (isTaken(key) && !(now.view && runningIn(now) === key)) return;
      settles();
      resolve();
    });
    tookEnd = () => {
      isEnded = true;
      void finds();
    };
    start.then(
      () => {
        settles();
        resolve();
      },
      (e: unknown) => {
        if (!isRefusal(e)) return void finds();
        settles();
        reject(e);
      },
    );
  });

/** Why a conversation can't begin, in words to show. */
export class CantTalk extends Error {
  constructor(
    readonly code: Exclude<TalkRefusal["code"], "missing" | "ended"> | "notConnected",
    words: string,
  ) {
    super(words);
  }
}

const isRefusal = (e: unknown): e is TalkRefusal => typeof e === "object" && e !== null && "code" in e && "words" in e;

/** Isn't waited for: the answer may take its time. */
const listensNow = (how: TalkListening): void =>
  void listenAs(how).catch((e: unknown) => console.warn("the spoken conversation listens as before:", e));

/** Begins to talk with an agent, whose messages are the conversation's until
 *  it is over, and who `listens` from the first as is said: all the while,
 *  unless it is. One that goes on already does, and listens so from now on.
 *  Gives the speech models that are missing, if it can't begin for that; throws
 *  a {@link CantTalk}, if it can't for anything else. Nothing is begun that was
 *  called off or ended before, which is no failure. */
export const startTalking = async (key: string, listens?: TalkListening, isCalledOff = (): boolean => false): Promise<MissingModel[]> => {
  const { place, id } = partsOf(key);
  if (!(await followingTalk())) throw new Error("it isn’t known what goes on");
  if (handing === key) {
    listensAs = listens ?? listensAs;
    return [];
  }
  const last = useSpoken.getState();
  if (last.taken && last.view?.phase === "ended") await takeOver(last.taken);
  const { taken } = useSpoken.getState();
  if (taken === key) {
    if (listens) listensNow(listens);
    return [];
  }
  if (taken ?? handing) throw new CantTalk("another", TALKS_ELSEWHERE);
  handing = key;
  listensAs = listens;
  try {
    await Promise.race([sending.get(key), sleep(HANDS_OVER_MS)]);
    if (canPack(place)) await packAnew(key, notKnownThere(key));
    if (isCalledOff()) return [];
    if (!isOpen(place)) throw new CantTalk("notConnected", NOT_CONNECTED);
    useSpoken.setState({ view: null });
    takes(key);
    mind(key);
    const first = listensAs;
    const start = isBegun(key, startTalk(place, id, waitingFor(key), first, speakerFor(placeOf(place))), last.view);
    begins = start.catch(() => undefined);
    await start;
    if (listensAs && listensAs !== first) listensNow(listensAs);
    return [];
  } catch (e) {
    handing = null;
    const isBack = isTaken(key) && goesOnWith(key, waitingFor(key));
    const other = e instanceof NotBegun ? e.view : null;
    if (other) hearTalk(other);
    await isBack;
    if (other && other.phase !== "ended") throw new CantTalk("another", TALKS_ELSEWHERE);
    if (!isRefusal(e)) throw e;
    if (e.code === "missing") return e.missing;
    if (e.code === "ended") return [];
    throw new CantTalk(e.code, e.words);
  } finally {
    handing = null;
  }
};

/** Has the spoken conversation send `message`, which is kept here while it
 *  isn't known whether there is one. One that hasn't begun gets it once it
 *  has; one that is just over leaves it to the page, which goes on with it. */
const typeIn = async (key: string, message: Outgoing): Promise<void> => {
  typed = [...typed, message];
  const isKnown = useSpoken.getState().view !== null;
  if (isKnown) showTaken(key);
  else if (isOpen(partsOf(key).place)) void keepBox(key, [...waitingFor(key), message]);
  const gives = (): Promise<boolean> =>
    typeInTalk(message).then(
      () => true,
      (e: unknown) => {
        console.warn("the spoken conversation didn’t take a message:", e);
        return false;
      },
    );
  if (await gives()) return;
  await begins;
  if (isTaken(key)) await gives();
};

export const draft = (key: string, text: string): void => {
  const { place } = partsOf(key);
  if (!isOpen(place)) return;
  useChats.setState(({ drafts }) => ({ drafts: { ...drafts, [key]: text } }));
  if (text) return saveSoon(place, "chat", () => keptOn(place));
  save(place, "chat", keptOn(place)).catch((e: unknown) => console.warn("what was sent is still kept as being written:", e));
};

export const filledIn = (key: string, form: string): Filled => useChats.getState().filled[key]?.[form] ?? {};

export const fill = (key: string, form: string, values: Filled): void => {
  if (isOpen(partsOf(key).place)) useChats.setState(({ filled }) => ({ filled: { ...filled, [key]: { ...filled[key], [form]: values } } }));
};

/** A message the person writes now, after what they see of the conversation. */
const written = (key: string, id: string, text: string, files: readonly Carried[] = []): Outgoing => {
  const message = { ...outgoing(partsOf(key).id, text, id, new Date().toISOString()), ...(files.length > 0 && { files }) };
  const { read } = chatOf(key);
  return isOnWorkspace(key) || !read ? message : { ...message, after: shownIn(read.messages).at(-1)?.id ?? null };
};

const send = async (key: string, id: string, text: string, files?: readonly Carried[]): Promise<void> => {
  choose(key);
  clearProblem(key, true);
  const message = written(key, id, text, files);
  if (isTaken(key)) return typeIn(key, message);
  await patchOutbox(key, (box) => [...box, message]);
  await sendWaiting(key);
};

/** Sends a message whose files its place has. One that may have been handed
 *  over before the app was closed is looked for first, as any that may have
 *  arrived. */
const handOver = async (place: string, { id, agent, text, files: packed, isHandedOver }: Parcel, files: readonly Carried[]): Promise<void> => {
  const key = keyOf(place, agent);
  packed.forEach(({ preview, carried }) => preview && carried && seen(key, carried, preview));
  const message = { ...written(key, id, text, files), ...(isHandedOver && { tried: true }) };
  replaced.delete(id);
  if (isTaken(key)) return typeIn(key, message);
  await patchOutbox(key, (box) => (box.some((m) => m.id === id) ? box : [...box, message]));
  void sendWaiting(key);
};

/** What waits to go to a computer with files that it may have let go of. */
const notKnownThere = (key: string): Outbox => {
  const { place } = partsOf(key);
  return isOnWorkspace(key) ? NO_MESSAGES : waitingFor(key).filter((m) => (m.state === "waiting" || m.state === "held") && !isKnownThere(place, m));
};

/** Has `messages` to a computer go as when they were written: their files
 *  first, of which it is asked for what it hasn't any more. One goes under its
 *  own id, unless its computer never takes that again. */
const packAnew = async (key: string, messages: Outbox): Promise<void> => {
  if (messages.length === 0) return;
  const { place, id: agent } = partsOf(key);
  const parcels = messages.map(({ id, text, state, tried, files = [] }): Parcel => ({
    id: state === "stopped" ? crypto.randomUUID() : id,
    agent,
    text,
    at: new Date().toISOString(),
    files: files.flatMap((f) => (f.id ? [{ id: f.id, name: f.filename, type: f.media_type, size: f.size, preview: atHand(key, f) }] : [])),
    ...(tried && state !== "stopped" && state !== "refused" && { isHandedOver: true }),
  }));
  const packed = pack(place, ...parcels);
  if (isTaken(key)) {
    messages.forEach((m) => replaced.add(m.id));
    showTaken(key);
  } else setBox(key, waitingFor(key).filter((m) => !messages.includes(m)));
  await packed.catch((e: unknown) => {
    console.warn("a message with files wasn’t kept:", e);
    patch(key, { problem: UNKEPT });
  });
  if (!isTaken(key)) await patchOutbox(key, (box) => [...box]);
  void sendFiles(place);
};

/** Has the messages with files go to `place`, while it can be reached. */
export const sendFiles = (place: string): Promise<void> => sendParcels(place, { takes: handOver, holds });

export const say = async (key: string): Promise<void> => {
  const text = (useChats.getState().drafts[key] ?? "").trim();
  if (attachedTo(key).length === 0) {
    if (!text) return;
    draft(key, "");
    return send(key, crypto.randomUUID(), text);
  }
  if (isCommand(text)) return sayOfAttached(key, COMMANDS_CARRY_NONE);
  const { place, id: agent } = partsOf(key);
  if (!canPack(place)) return sayOfAttached(key, NOT_READY);
  draft(key, "");
  choose(key);
  clearProblem(key, true);
  await pack(place, { id: crypto.randomUUID(), agent, text, at: new Date().toISOString(), files: takeAttached(key) }).catch((e: unknown) => {
    console.warn("a message with files wasn’t kept:", e);
    patch(key, { problem: UNKEPT });
  });
  await sendFiles(place);
};

/** Tries again to send a message whose files were given back. */
export const sendFilesAgain = async (place: string, message: string): Promise<void> => {
  await packAgain(place, message);
  await sendFiles(place);
};

/** Lets go of a message whose files are still on their way. */
export const takeFilesBack = unpack;

/** Resolves once the message is the person's to change no more: true when
 *  the computer has it, false when they took it back or stopped it. */
const arrived = (key: string, id: string): Promise<boolean> =>
  new Promise((resolve) => {
    const check = (): void => {
      const left = waitingFor(key).find((m) => m.id === id);
      if (left && !isOver(left)) return;
      stop();
      resolve(left?.state === "kept" || readOf(key).messages.some((m) => isCopy(m.clientId, id)));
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

/** Whether `m` can be let go of now: not while a spoken conversation has it. */
export const canLetGo = (key: string, m: Outgoing): boolean => canTakeBack(m) && !isTaken(key);

export const takeBack = async (key: string, message: string): Promise<void> => {
  const { place, id: agent } = partsOf(key);
  takeBackFrom(place, agent, waitingFor(key).find((m) => m.id === message)?.files);
  await patchOutbox(key, (box) => without(box, message));
  await sendWaiting(key);
};

export const sendAgain = async (key: string, message: string): Promise<void> => {
  clearProblem(key, true);
  const again = waitingFor(key).find((o) => o.id === message);
  if (again?.files && !isOnWorkspace(key)) {
    if (!canPack(partsOf(key).place)) return patch(key, { problem: NOT_READY });
    return again.state === "stopped" || isTheirs(again) ? packAnew(key, [again]) : undefined;
  }
  if (isTaken(key)) {
    if (again?.state === "stopped") {
      replaced.add(message);
      await typeIn(key, written(key, crypto.randomUUID(), again.text, again.files));
    } else if (again && isTheirs(again)) await typeIn(key, { ...again, state: "waiting", why: undefined, at: new Date().toISOString() });
    return;
  }
  await patchOutbox(key, (box) => {
    const m = box.find((o) => o.id === message);
    if (m?.state === "stopped") return [...without(box, message), written(key, crypto.randomUUID(), m.text, m.files)];
    if (!m || !isTheirs(m)) return box;
    if (!isOnWorkspace(key)) return changed(box, message, { state: "waiting", why: undefined });
    // How long it waits counts from now, and a command is sent blindly.
    const anew: Outgoing = { ...m, state: "waiting", why: undefined, at: new Date().toISOString(), tried: m.tried && !mayBeCommand(m.text) };
    // Before any other given back, which would hold it up.
    const first = box.findIndex(isTheirs);
    return without(box, message).toSpliced(first < 0 ? box.indexOf(m) : first, 0, anew);
  });
  await sendWaiting(key);
};

/** Whether nothing answers the kept message `id`; null while that can't be
 *  told, as while a turn runs, which may answer it or something else. */
const isUnanswered = async (key: string, id: string): Promise<boolean | null> => {
  const read = async (): Promise<void> => {
    const failed = await readChat(key);
    if (failed) throw failed;
  };
  const isLast = (): boolean => lastUnanswered(readOf(key).messages)?.message.id === id;
  await read();
  if (!isLast()) return false;
  if (liveIn(lineOf(key)).length > 0 || (await standsOn(key)) !== "idle") return null;
  await read();
  return isLast() && (unansweredIn(readOf(key).messages, lineOf(key)) ? true : null);
};

/** `message` as a new one that is sent for it again. */
const anewOf = (key: string, { id, content, attachments: files }: ChatMessage): Outgoing => ({
  ...outgoing(partsOf(key).id, content, crypto.randomUUID(), new Date().toISOString()),
  ...(files?.length && { files }),
  again: id,
});

/** Has `message` go as a new one, once it's sure that nothing answers it: its
 *  workspace says the same of one that something answered and of one that
 *  waits for a turn that still runs. */
const askAnew = async (key: string, message: ChatMessage): Promise<void> => {
  await patchOutbox(key, (box) => [anewOf(key, message), ...box]);
  await sendWaiting(key);
};

/** Has a message answered that its workspace kept and nobody did: the same
 *  one, where the workspace would still take it up, else as a new one. */
export const askAgain = async (key: string, { message, failed }: Unanswered): Promise<void> => {
  patch(key, { why: null, problem: null });
  if (failed) return send(key, crypto.randomUUID(), message.content, message.attachments);
  choose(key);
  if (isTaken(key)) return typeIn(key, anewOf(key, message));
  const { type } = await sendOn(key, { id: message.clientId!, text: message.content, files: message.attachments }).next();
  if (type === "ended") return askAnew(key, message);
  if (type === "unsent" || type === "lost") patch(key, { problem: NOT_CONNECTED });
  if (type === "busy") patch(key, { problem: BUSY });
};

/** Asks a workspace's agent to stop. The workspace doesn't say whether it
 *  did: what the conversation has a little later does. */
const askToStop = async (key: string): Promise<"asked" | null> => {
  patch(key, { stopping: true, problem: null });
  if (!(await stopOn(key))) {
    patch(key, { stopping: false, problem: NOT_CONNECTED });
    return null;
  }
  const readAfter = async (): Promise<void> => {
    for (const ms of AFTER_STOP_MS) {
      await sleep(ms);
      await readChat(key);
    }
    patch(key, { stopping: false });
    await sendWaiting(key);
  };
  void readAfter();
  return "asked";
};

/** Stops what the agent is doing: `false` when nothing was; `asked` when
 *  that's all that is known; null when it couldn't be asked, or its computer
 *  didn't say. */
export const stopAgent = async (key: string): Promise<boolean | "asked" | null> => {
  if (isTaken(key)) {
    try {
      await interruptTalk();
      return "asked";
    } catch (e) {
      // It is just ending, and the agent may work on.
      console.warn("the spoken conversation couldn’t stop its agent:", e);
      await Promise.race([givenBack(key), sleep(GIVEN_BACK_MS)]);
    }
  }
  const place = reached(key);
  if (!place || isTaken(key)) {
    patch(key, { problem: NOT_CONNECTED });
    return null;
  }
  if (isWorkspace(place)) return askToStop(key);
  patch(key, { stopping: true, problem: null, taken: null });
  try {
    return (await hubCall<{ stopped: boolean }>(hubOf(place), "POST", dm(key, "stop"))).stopped;
  } catch (e) {
    patch(key, { problem: isMissing(e) ? NOT_STOPPED : sayWhy(key, e) });
    return null;
  } finally {
    patch(key, { stopping: false });
  }
};

/** What is kept of a place's conversations, by agent. */
interface Kept {
  agents: Record<string, Talked>;
  /** What the person was writing to each; an earlier version kept none. */
  drafts?: Record<string, string>;
}

/** The last used, and any a message is still held for. */
const keptOn = (place: string): Kept => {
  const { chats, drafts, outboxes } = useChats.getState();
  const waitedIn = new Set(outboxes[place]?.map((m) => m.agent));
  const written = Object.entries(drafts).filter(([key, text]) => text && partsOf(key).place === place);
  return {
    drafts: Object.fromEntries(written.map(([key, text]) => [partsOf(key).id, text])),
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

/** Shows what was kept of a place's conversations, and the messages still to
 *  go; `desk` is what was kept of the place itself. */
export const restoreChat = async (place: string, desk: Desk | null): Promise<void> => {
  const [kept, box] = await Promise.all([restore<Kept | Read<ChatMessage>>(place, "chat"), restore<Outbox>(place, "outbox"), followingTalk()]);
  const at = placeOf(place);
  if (!at) return;
  const left = reopened(box ?? []);
  const still = isWorkspace(at) ? aged(left, Date.now(), WAITED) : left;
  const talked = Object.entries(talkedIn(kept, desk)).map(([agent, was]) => [keyOf(place, agent), { ...NO_CHAT, ...was }]);
  const written = Object.entries((kept && "drafts" in kept && kept.drafts) || {}).map(([agent, text]) => [keyOf(place, agent), text]);
  useChats.setState(({ chats, drafts, outboxes }) => ({
    chats: { ...chats, ...(Object.fromEntries(talked) as Chats["chats"]) },
    drafts: { ...drafts, ...(Object.fromEntries(written) as Chats["drafts"]) },
    outboxes: { ...outboxes, [place]: still },
  }));
  new Set(box?.map((m) => m.agent)).forEach((agent) => mind(keyOf(place, agent)));
  const { taken, view } = useSpoken.getState();
  if (taken && partsOf(taken).place === place) {
    if (view?.phase === "ended") void takeOver(taken);
    else showTaken(taken);
  }
  await restoreParcels(place, still, holds(place));
  // Else a clock put right would have it go by itself after all.
  if (still !== left) await save(place, "outbox", still).catch((e: unknown) => console.warn("what was given back wasn’t kept:", e));
};

/** Reads what was said meanwhile, and sends what waits. */
export const resume = (key: string): void => void readChat(key).then(() => sendWaiting(key));

/** Resumes a place's conversations that a message waits in, and the one
 *  the person had last; not one whose agent is gone, unless there is
 *  something to send it. */
export const resumeChats = (place: string): void => {
  void sendFiles(place);
  const { chats, outboxes } = useChats.getState();
  const last = latestOf(Object.fromEntries(Object.entries(chats).filter(([key]) => partsOf(key).place === place)));
  const desk = useLive.getState().desks[place];
  const agent = last ? partsOf(last).id : firstOf(desk);
  [...new Set([...(outboxes[place] ?? []).map((m) => m.agent), ...(agent ? [agent] : [])])]
    .map((id) => ({ key: keyOf(place, id), isGone: agentOn(desk, id).reach === "gone" }))
    .filter(({ key, isGone }) => !isGone || nextOf(waitingFor(key)))
    .forEach(({ key }) => resume(key));
};

/** Resumes a workspace's conversations with a message given up, once their
 *  agent is there again: how it stands may be told now, and what is behind
 *  it be free to go. */
export const readGivenUp = (place: string): void => {
  const desk = useLive.getState().desks[place];
  const agents = (useChats.getState().outboxes[place] ?? []).filter(isGivenUp).map((m) => m.agent);
  [...new Set(agents)].filter((id) => agentOn(desk, id).reach !== "gone").forEach((id) => resume(keyOf(place, id)));
};

/** Gives back what has waited too long to go, wherever: whether its workspace
 *  can be reached or not. */
export const giveBackAllOld = (): void => {
  Object.entries(useChats.getState().outboxes).forEach(([place, box]) =>
    new Set(box.map((m) => m.agent)).forEach((agent) => void giveBackOld(keyOf(place, agent))),
  );
  Object.keys(useParcels.getState()).forEach((place) => void giveBackOldParcels(place));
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
  if (isTaken(key)) {
    await endTalking();
    await givenBack(key);
  }
  stopRetrying((k) => k === key);
  useChats.setState(({ chats: { [key]: _chat, ...chats }, drafts: { [key]: _draft, ...drafts }, filled: { [key]: _filled, ...filled } }) => ({ chats, drafts, filled }));
  saveSoon(place, "chat", () => keptOn(place));
  forgetAttached(key);
  await Promise.all([patchOutbox(key, () => NO_MESSAGES), forgetParcelsOf(place, partsOf(key).id)]);
};

export const forgetChats = (place: string): void => {
  forgetAttachedAt(place);
  forgetParcels(place);
  const isThere = (key: string): boolean => partsOf(key).place === place;
  stopRetrying(isThere);
  const { taken } = useSpoken.getState();
  if (taken && isThere(taken)) takesNone();
  [...minded.keys()].filter(isThere).forEach((key) => minded.delete(key));
  forgetLines(place);
  useChats.setState(({ chats, drafts, filled, outboxes: { [place]: _box, ...outboxes } }) => ({
    chats: withoutPlace(chats, place),
    drafts: withoutPlace(drafts, place),
    filled: withoutPlace(filled, place),
    outboxes,
  }));
};
