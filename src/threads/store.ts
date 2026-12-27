import { useShallow } from "zustand/react/shallow";
import { useMemo } from "react";
import { create } from "zustand";
import { fetchHistory, fromHub, readConversation } from "../chat/history";
import { readAround } from "../chat/search";
import { useChat } from "../chat/store";
import { fetchThreadPage, threadKey } from "../chat/thread";
import { agentKey, FEATURES, threadChannel, type Agent, type ChatMessage, type HubAccount } from "../chat/types";
import { HubError } from "../hub/client";
import { merge, useDesk } from "../hub/store";
import type { RoomMessage } from "../hub/types";
import type { Restorable } from "../restore/boot";
import { authorOf } from "../rooms/names";
import { instant } from "../rooms/time";
import { SETTINGS_SECTIONS } from "../shell/ui";
import { useReads } from "../unread/reads";
import { useUnread } from "../unread/summary";
import { answersByAnchor, answersTo, byName } from "./answers";
import { helpersByAnchor, withHelper } from "./helpers";
import {
  ALL_THREADS,
  anchorOf,
  anchorsIn,
  DM_PAGING,
  dmRow,
  frontier,
  mergeLists,
  nextSource,
  notesOnly,
  oldestOf,
  readDown,
  readInto,
  readRepliesOf,
  refOf,
  roomRow,
  sameRef,
  wholeRows,
  type Anchor,
  type Filters,
  type ListedThread,
  type Paged,
  type Paging,
  type ReadReplies,
  type RoomThread,
  type Sort,
  type ThreadRef,
  type ThreadRow,
} from "./list";
import { summaryOf } from "./summary";
import { oneAtATime } from "./turns";

// The Threads view's state: whether it is open, the thread open in it, its
// filters, and every thread it lists, read a page at a time from each
// agent's hub and from this computer's for its rooms.

/** How many threads one read of a hub asks for. */
export const PAGE = 50;
/** How many room thread replies one read of this computer's hub asks for. */
export const ROOM_PAGE = 100;

type ReadState = "loading" | "ready" | "failed";

/** One agent's DM threads, as read so far. */
export interface DmFeed extends Paged {
  hub: string;
  agent: string;
  threads: ListedThread[];
  state: ReadState;
  /** Its hub lists a page at a time, with marks and unread. */
  paged: boolean;
}

/** This computer's room threads, by their newest replies read so far. */
export interface RoomFeed extends Paged {
  replies: RoomMessage[];
  state: ReadState | "idle";
}

interface ThreadsState {
  open: boolean;
  selected: ThreadRef | null;
  filters: Filters;
  sort: Sort;
  dms: Record<string, DmFeed>;
  rooms: RoomFeed;
  /** Room threads' first messages, by thread key; null for one its hub no
   *  longer has. */
  parents: Record<string, RoomMessage | null>;
  /** DM threads' first messages, by thread key, as read for their rows; null
   *  for one its hub doesn't have, so it isn't looked for again. */
  anchors: Record<string, Anchor | null>;
  /** DM threads' replies, by thread key, as read for the rows of those whose
   *  first message says nothing of them. */
  replies: Record<string, ReadReplies>;
  /** The DM threads whose words are being read, by thread key. */
  reading: Record<string, true>;
  /** The DM thread open's first message, where it isn't loaded with its DM. */
  opened: ChatMessage | null;
  /** Its helper's answers in main read around it with it. */
  openedAnswers: readonly ChatMessage[];
  /** How often the person asked again for what main or a column shows. */
  stageAsks: number;
  /** The words searched for in the thread open, and the message to show
   *  first where a search's match opened it. */
  find: ThreadFind | null;
  /** The name a search found the thread open by, for one the list hasn't
   *  read yet. */
  named: string | null;
}

/** A search inside the thread open: its words, and the match to go to. */
export interface ThreadFind {
  q: string;
  at: string | null;
}

const NO_ANSWERS: readonly ChatMessage[] = [];

const NO_ROOMS: RoomFeed = { replies: [], more: true, oldest: null, state: "idle" };

export const useThreads = create<ThreadsState>(() => ({
  open: false,
  selected: null,
  filters: ALL_THREADS,
  sort: "newest",
  dms: {},
  rooms: NO_ROOMS,
  parents: {},
  anchors: {},
  replies: {},
  reading: {},
  opened: null,
  openedAnswers: NO_ANSWERS,
  stageAsks: 0,
  find: null,
  named: null,
}));

export const setThreadsOpen = (open: boolean): void => useThreads.setState({ open });
export const toggleThreads = (): void => useThreads.setState((s) => ({ open: !s.open }));
export const setFilters = (f: Partial<Filters>): void => useThreads.setState((s) => ({ filters: { ...s.filters, ...f } }));
export const setSort = (sort: Sort): void => useThreads.setState({ sort });

/** Shows thread `ref` in the view, opening it, searched inside for `find`
 *  where a search's match opened it, by the `named` it found; none: the
 *  list alone. */
export const selectThread = (ref: ThreadRef | null, find: ThreadFind | null = null, named: string | null = null): void =>
  useThreads.setState((s) =>
    sameRef(ref, s.selected) ? { open: true, find: find ?? s.find, named: named ?? s.named } : { open: true, selected: ref, opened: null, openedAnswers: NO_ANSWERS, find, named },
  );

/** Searches inside the thread open for `find`; null stops. */
export const setThreadFind = (find: ThreadFind | null): void => useThreads.setState({ find });

/** The person asked for what main or a column shows, perhaps what's there
 *  already: a view covering it steps back. */
export const stageWanted = (): void => useThreads.setState((s) => ({ stageAsks: s.stageAsks + 1 }));

/** The parent of the thread of DM `key` open in the view, if one is. */
export const parentOpenIn =
  (key: string) =>
  (s: Pick<ThreadsState, "open" | "selected">): string | undefined =>
    s.open && s.selected?.kind === "dm" && `${s.selected.hub}/${s.selected.agent}` === key ? s.selected.parent : undefined;

/** Thread `ref` is gone: the view, open or folded, comes back to the list. */
export const forgetThread = (ref: ThreadRef): void =>
  useThreads.setState((s) => (sameRef(ref, s.selected) ? { selected: null, opened: null, openedAnswers: NO_ANSWERS, find: null, named: null } : s));

export const threadsOpen: Restorable = {
  key: "threads.open",
  read: () => useThreads.getState().open,
  write: (v) => useThreads.setState({ open: v === true }),
  subscribe: (onChange) => useThreads.subscribe(onChange),
};

export const threadsLast: Restorable = {
  key: "threads.last",
  read: () => useThreads.getState().selected,
  write: (v) => useThreads.setState((s) => (sameRef(refOf(v), s.selected) ? s : { selected: refOf(v), opened: null, openedAnswers: NO_ANSWERS })),
  subscribe: (onChange) => useThreads.subscribe(onChange),
};

/** The state key family the view keeps. */
export const THREADS_PREFIX = "threads.";

const target = (key: string): { agent: Agent; hub: HubAccount } | null => {
  const { roster, hubs } = useChat.getState();
  const agent = roster.find((a) => agentKey(a) === key);
  const hub = agent && hubs.find((h) => h.id === agent.hubId);
  return agent && hub ? { agent, hub } : null;
};

const putDm = (key: string, f: (was: DmFeed | undefined) => DmFeed | undefined): void =>
  useThreads.setState((s) => {
    const now = f(s.dms[key]);
    return now ? { dms: { ...s.dms, [key]: now } } : s;
  });

const inTurn = oneAtATime();

const ROOM_PAGING: Paging<RoomMessage> = { key: (m) => m.id, unchanged: () => true };

/** Reads agent `key`'s DM threads: its newest page again, or with `older`
 *  the page after those read. */
export const readDm = (key: string, older = false): Promise<void> =>
  inTurn(`dm:${key}`, older ? "older" : "newest", async () => {
    const at = target(key);
    if (!at) return;
    const paged = !!useChat.getState().hubFeatures[at.agent.hubId]?.has(FEATURES.threads);
    const was = useThreads.getState().dms[key];
    if (older && (!paged || !was?.more || !was.oldest)) return;
    putDm(key, (f) => f ?? { hub: at.agent.hubId, agent: at.agent.id, threads: [], more: true, oldest: null, state: "loading", paged });
    try {
      const page = await fetchThreadPage(at.hub, at.agent.id, paged ? { limit: PAGE, ...(older ? { before: was!.oldest! } : {}) } : {});
      putDm(key, (f) => {
        const read = paged ? readInto(f?.paged ? f.threads : [], page, { older, full: page.length >= PAGE }, DM_PAGING) : { items: page, more: false };
        const more = read.more ?? !!f?.more;
        return { hub: at.agent.hubId, agent: at.agent.id, threads: read.items, more, oldest: oldestOf(read.items.map((t) => t.lastAt)), state: "ready", paged };
      });
      void readWords(key, page);
    } catch {
      putDm(key, (f) => f && { ...f, state: "failed" });
    }
  });

/** Reads agent `key`'s threads again, page by page, as far down as they
 *  were read: for a change that needn't move a thread up the list (its mark,
 *  or what's unread in it). An older hub's list is read whole anyway. */
export const rereadDm = (key: string): Promise<void> => {
  const was = useThreads.getState().dms[key];
  if (!was?.paged || !was.oldest) return readDm(key);
  return inTurn(`dm:${key}`, "again", async () => {
    const at = target(key);
    const depth = useThreads.getState().dms[key]?.oldest;
    if (!at || !depth) return;
    try {
      const { threads, more } = await readDown((before) => fetchThreadPage(at.hub, at.agent.id, { limit: PAGE, ...(before ? { before } : {}) }), depth, PAGE);
      putDm(key, (f) => f && { ...f, threads, more, oldest: oldestOf(threads.map((t) => t.lastAt)), state: "ready" });
      void readWords(key, threads);
    } catch {
      putDm(key, (f) => f && { ...f, state: "failed" });
    }
  });
};

/** How many of a DM's threads' words are read from its hub at once. */
export const WORDS_AT_ONCE = 4;
/** How many messages are read around a thread's first one: it, and those
 *  beside it, which may be other threads' first ones. */
export const WORDS_AROUND = 9;
/** How many of a thread's replies are read for its row. */
export const REPLIES_READ = 50;

/** Runs `run` over `items`, `n` at a time. */
const inBatches = async <T>(items: readonly T[], n: number, run: (item: T) => Promise<void>): Promise<void> => {
  const queue = [...items];
  const next = async (): Promise<void> => {
    const item = queue.shift();
    if (item === undefined) return;
    await run(item);
    return next();
  };
  await Promise.all(Array.from({ length: Math.min(n, queue.length) }, next));
};

/** Whether `e` says the hub has no such message. */
const absentAnswer = (e: unknown): boolean => e instanceof HubError && (e.status === 400 || e.status === 404);

/** What DM `key` has loaded of its messages, by id and client id. */
const loadedOf = (key: string): ReadonlyMap<string, ChatMessage> => byName(useChat.getState().histories[key]?.messages ?? []);

const setReading = (keys: readonly string[], on: boolean): void =>
  useThreads.setState((s) => {
    const reading = { ...s.reading };
    for (const k of keys) {
      if (on) reading[k] = true;
      else delete reading[k];
    }
    return { reading };
  });

const putAnchors = (found: Record<string, Anchor | null>): void => useThreads.setState((s) => ({ anchors: { ...s.anchors, ...found } }));

/** Whether `anchor` leaves its thread's row without words: it isn't there,
 *  is a working note, or says nothing. */
const saysNothing = (anchor: Anchor | null | undefined): boolean => anchor === null || (!!anchor && (anchor.note || !summaryOf(anchor.text)));

/** The words of agent `key`'s `threads` whose listing names none: the
 *  messages they hang on, read from its DM's newest page, then around each
 *  still missing, a few at a time; then the replies of those whose message
 *  says nothing. What its hub doesn't have isn't looked for again; what
 *  couldn't be read is, on the next read. */
export const readWords = async (key: string, threads: readonly ListedThread[]): Promise<void> => {
  const at = target(key);
  if (!at) return;
  const keyOf = (parent: string) => `${key}#${parent}`;
  const loaded = loadedOf(key);
  const unnamed = threads.filter((t) => !t.name && !t.anchor).map((t) => t.parent);
  const anchorOfThread = (parent: string): Anchor | null | undefined => {
    const m = loaded.get(parent);
    return m ? anchorOf(m) : useThreads.getState().anchors[keyOf(parent)];
  };
  const { reading } = useThreads.getState();
  const missing = unnamed.filter((p) => anchorOfThread(p) === undefined && !reading[keyOf(p)]);
  setReading(missing.map(keyOf), true);
  try {
    const page = missing.length ? await fetchHistory(at.hub, at.agent.id).catch(() => null) : null;
    if (page) putAnchors(Object.fromEntries(Object.entries(anchorsIn(key, missing, page.messages)).filter(([, a]) => a !== null)));
    await inBatches(missing, WORDS_AT_ONCE, async (parent) => {
      if (anchorOfThread(parent) !== undefined) return;
      try {
        const around = await readAround(at.hub, at.agent.id, parent, WORDS_AROUND);
        const others = missing.filter((p) => p !== parent && anchorOfThread(p) === undefined);
        const found = anchorsIn(key, [parent, ...others], around.messages);
        putAnchors(Object.fromEntries(Object.entries(found).filter(([k, a]) => a !== null || k === keyOf(parent))));
      } catch (e) {
        if (absentAnswer(e)) putAnchors({ [keyOf(parent)]: null });
      }
    });
  } finally {
    setReading(missing.map(keyOf), false);
  }
  const { replies, reading: now } = useThreads.getState();
  const bare = unnamed.filter((p) => saysNothing(anchorOfThread(p)) && !replies[keyOf(p)] && !now[keyOf(p)] && !useChat.getState().histories[threadKey(key, p)]);
  setReading(bare.map(keyOf), true);
  await inBatches(bare, WORDS_AT_ONCE, async (parent) => {
    try {
      const read = await readConversation(at.hub, at.agent.id, { channel: threadChannel(parent), limit: REPLIES_READ });
      if (read) useThreads.setState((s) => ({ replies: { ...s.replies, [keyOf(parent)]: readRepliesOf(read.messages.map(fromHub), !read.more) } }));
    } catch {
      return;
    } finally {
      setReading([keyOf(parent)], false);
    }
  });
};

/** How many messages of a DM are read around a thread's first one: enough
 *  for its helper's answers after it. */
const AROUND = 40;

/** The first message of DM thread `ref` open in the view, and its helper's
 *  answers after it, read from its hub when its DM hasn't it loaded. */
export const readOpened = async (ref: Extract<ThreadRef, { kind: "dm" }>): Promise<void> => {
  const at = target(`${ref.hub}/${ref.agent}`);
  const around = at && (await readAround(at.hub, at.agent.id, ref.parent, AROUND).catch(() => null));
  const messages = around?.messages ?? [];
  const first = messages.find((m) => m.id === ref.parent);
  if (first && sameRef(useThreads.getState().selected, ref)) useThreads.setState({ opened: first, openedAnswers: answersTo(answersByAnchor(messages), first) });
};

const placeOf = (m: RoomMessage): string => `room:${m.roomId}/${m.threadId}`;

/** Reads this computer's room threads by their newest replies: the newest
 *  again, or with `older` those before what's read. */
export const readRooms = (older = false): Promise<void> =>
  inTurn("rooms", older ? "older" : "newest", async () => {
    const hub = useDesk.getState().hub;
    const was = useThreads.getState().rooms;
    if (!hub || (older && (!was.more || !was.oldest))) return;
    useThreads.setState((s) => ({ rooms: { ...s.rooms, state: s.rooms.state === "idle" ? "loading" : s.rooms.state } }));
    try {
      const hits = await hub.search({ q: "", has: [], inThread: true, ...(older ? { before: was.oldest! } : {}) }, ROOM_PAGE);
      const page = hits.map((h) => h.message).filter((m) => m.threadId);
      useThreads.setState((s) => {
        const read = readInto(s.rooms.replies, page, { older, full: hits.length >= ROOM_PAGE }, ROOM_PAGING);
        return { rooms: { replies: read.items, more: read.more ?? s.rooms.more, oldest: oldestOf(read.items.map((m) => m.createdAt)), state: "ready" } };
      });
      await readParents(page);
    } catch {
      useThreads.setState((s) => ({ rooms: { ...s.rooms, state: "failed" } }));
    }
  });

const gone = (e: unknown): boolean => e instanceof HubError && e.status === 404;

/** The first message of room thread `thread`: null when its hub no longer
 *  has it, undefined when it couldn't be read. */
const roomParent = (room: string, thread: string): Promise<RoomMessage | null | undefined> =>
  useDesk.getState().hub?.roomMessage(room, thread).catch((e: unknown) => (gone(e) ? null : undefined)) ?? Promise.resolve(undefined);

/** The first messages of the room threads `replies` are in, where Desk
 *  hasn't them. */
export const readParents = async (replies: readonly RoomMessage[]): Promise<void> => {
  const hub = useDesk.getState().hub;
  const { parents } = useThreads.getState();
  const { timelines } = useDesk.getState();
  const wanted = [...new Map(replies.map((m) => [placeOf(m), m])).values()].filter(
    (m) => parents[placeOf(m)] === undefined && !timelines[m.roomId]?.some((p) => p.id === m.threadId),
  );
  if (!hub || !wanted.length) return;
  const read = await Promise.all(wanted.map(async (m) => [placeOf(m), await roomParent(m.roomId, m.threadId!)] as const));
  const found = Object.fromEntries(read.flatMap(([at, p]) => (p === undefined ? [] : [[at, p] as const])));
  useThreads.setState((s) => ({ parents: { ...s.parents, ...found } }));
};

/** Room thread `thread` ready to show: its first message among the room's
 *  without moving what the room shows, then its newest replies. One its hub
 *  no longer has is forgotten. */
export const showRoomThread = async (room: string, thread: string): Promise<boolean> => {
  const desk = useDesk.getState();
  if (!desk.hub) return false;
  const parent = desk.timelines[room]?.find((m) => m.id === thread) ?? (await roomParent(room, thread));
  if (parent === null) forgetThread({ kind: "room", room, thread });
  if (!parent) return false;
  useDesk.setState((s) => ({ timelines: { ...s.timelines, [room]: merge(s.timelines[room] ?? [], [parent]) } }));
  await desk.openThread(room, thread).catch(() => undefined);
  return true;
};

/** The agents whose DM threads the view lists: every one on a hub with them. */
const listedAgents = (): string[] => {
  const { roster, hubFeatures } = useChat.getState();
  return roster.filter((a) => hubFeatures[a.hubId]?.has(FEATURES.dmThreads)).map(agentKey);
};

/** The agents listed, as one string that changes only when one comes or
 *  goes, or its hub starts to page. */
export const listedSignature = ({ roster, hubFeatures }: Pick<ReturnType<typeof useChat.getState>, "roster" | "hubFeatures">): string =>
  roster
    .filter((a) => hubFeatures[a.hubId]?.has(FEATURES.dmThreads))
    .map((a) => `${agentKey(a)}${hubFeatures[a.hubId]!.has(FEATURES.threads) ? "+" : ""}`)
    .join(" ");

/** Reads every source's newest page again. */
export const readThreads = (): void => {
  for (const key of listedAgents()) void readDm(key);
  void readRooms();
};

/** Reads again the sources nothing tells Desk of: those whose last read
 *  failed, and older hubs' lists, which say nothing when they change. */
export const refreshThreads = (): void => {
  const { dms, rooms } = useThreads.getState();
  for (const [key, f] of Object.entries(dms)) if (f.state === "failed" || !f.paged) void readDm(key);
  if (rooms.state === "failed") void readRooms();
};

/** After a change, sources are read once things settle. */
export const MOVED_DEBOUNCE_MS = 300;
const moved = new Map<string, ReturnType<typeof setTimeout>>();

const later = (key: string, read: () => void): void => {
  clearTimeout(moved.get(key));
  moved.set(
    key,
    setTimeout(() => {
      moved.delete(key);
      read();
    }, MOVED_DEBOUNCE_MS),
  );
};

/** Hub `hubId` says agent `agentId`'s threads changed (all of its agents'
 *  when none is named): read again shortly, once for a burst, as far down as
 *  they were read, since a mark or a read changes a thread without moving it
 *  up. */
export const threadsMoved = (hubId: string, agentId?: string): void => {
  const keys = agentId ? [agentKey({ hubId, id: agentId })] : listedAgents().filter((k) => k.startsWith(`${hubId}/`));
  for (const key of keys) later(key, () => listedAgents().includes(key) && void rereadDm(key));
};

/** A room thread was replied in: the rooms' threads are read again shortly. */
export const roomsMoved = (): void => later("rooms", () => void readRooms());

/** Every source, as the frontier pages them: each DM feed, then the rooms'. */
type Source = Paged & { read: () => Promise<void> };

/** The sources the list pages: each listed agent's DM feed that answered,
 *  and the rooms' while this computer's hub is there. */
const sourcesOf = (s: Pick<ThreadsState, "dms" | "rooms">, listed: ReadonlySet<string>, rooms: boolean): Source[] => [
  ...Object.entries(s.dms).flatMap(([key, f]) => (f.state !== "failed" && listed.has(key) ? [{ more: f.more, oldest: f.oldest, read: () => readDm(key, true) }] : [])),
  ...(rooms && s.rooms.state !== "failed" ? [{ more: s.rooms.more, oldest: s.rooms.oldest, read: () => readRooms(true) }] : []),
];

/** Reads the next page of whichever source the list waits on. */
export const readOlder = (): Promise<void> =>
  nextSource(sourcesOf(useThreads.getState(), new Set(useChat.getState().roster.map(agentKey)), !!useDesk.getState().hub))?.read() ?? Promise.resolve();

/** What the view lists: every thread read so far, those down to the
 *  frontier, whether every source is read out, the hubs that didn't answer,
 *  and whether any hub gives marks. */
export interface Listing {
  rows: ThreadRow[];
  shown: ThreadRow[];
  complete: boolean;
  /** How far down the list is read: it moves with every page read. */
  cursor: string | null;
  unreachable: string[];
  marked: boolean;
  /** Some hub names the message each thread hangs on. */
  anchored: boolean;
}

const NO_MESSAGES: readonly RoomMessage[] = [];

/** Every thread the view lists, as rows. */
export const useListing = (): Listing => {
  const dms = useThreads((s) => s.dms);
  const rooms = useThreads((s) => s.rooms);
  const parents = useThreads((s) => s.parents);
  const anchors = useThreads((s) => s.anchors);
  const readReplies = useThreads((s) => s.replies);
  const reading = useThreads((s) => s.reading);
  const roster = useChat((s) => s.roster);
  const hubs = useChat((s) => s.hubs);
  const rosterErrors = useChat((s) => s.rosterErrors);
  const histories = useChat((s) => s.histories);
  const channels = useChat((s) => s.channels);
  const helping = useChat(useShallow((s) => Object.keys(s.conversations).filter((k) => s.conversations[k]?.features?.has(FEATURES.threadsAreHelpers))));
  const reads = useReads((s) => s.dms);
  const local = useUnread((s) => s.local);
  const roomList = useDesk((s) => s.rooms);
  const timelines = useDesk((s) => s.timelines);
  const hasLocal = useDesk((s) => !!s.hub);
  return useMemo(() => {
    const owners = new Map(roster.map((a) => [agentKey(a), a]));
    const helpersOf = (key: string) => (helping.includes(key) ? helpersByAnchor(channels[key] ?? []) : null);
    const dmRows = Object.entries(dms).flatMap(([key, f]) => {
      const a = owners.get(key);
      if (!a) return [];
      const owner = { hub: a.hubId, agent: a.id, name: a.name, main: a.isDefault };
      const loaded = byName(histories[key]?.messages ?? []);
      const helpers = helpersOf(key);
      return f.threads.flatMap((t) => {
        const k = `${key}#${t.parent}`;
        const m = loaded.get(t.parent);
        const anchor = m ? anchorOf(m) : (anchors[k] ?? undefined);
        const thread = histories[threadKey(key, t.parent)];
        const replies = thread?.state === "ready" ? readRepliesOf(thread.messages, !thread.more) : readReplies[k];
        const helper = helpers?.get(t.parent);
        const words = { anchor, replies, title: helper?.title ?? null, reading: !!reading[k] };
        return notesOnly(words) ? [] : [dmRow(helper ? withHelper(t, helper) : t, owner, reads[k], anchor, words)];
      });
    });
    const nameOf = (author: string) => authorOf(author, roster, hubs).name;
    const parentOf = (room: string, thread: string) => parents[`room:${room}/${thread}`] ?? (timelines[room] ?? NO_MESSAGES).find((m) => m.id === thread);
    const unreadIn = new Map<string, number>((local?.rooms ?? []).flatMap((r) => r.threads.map((t) => [`room:${r.roomId}/${t.parent.id}`, t.unread.forYou || t.unread.count] as const)));
    const newest = new Map<string, RoomMessage>();
    for (const m of rooms.replies) {
      const k = placeOf(m);
      const was = newest.get(k);
      if (!was || instant(m.createdAt) > instant(was.createdAt)) newest.set(k, m);
    }
    const roomThreads: RoomThread[] = [
      ...[...newest.values()].flatMap((m) => {
        const parent = parentOf(m.roomId, m.threadId!);
        const room = roomList[m.roomId];
        return parent && room ? [{ room: room.id, roomName: room.name, parent, newest: m, unread: unreadIn.get(placeOf(m)) ?? 0 }] : [];
      }),
      ...(local?.rooms ?? []).flatMap((r) =>
        r.threads.flatMap((t) => {
          const room = roomList[r.roomId];
          return room && !newest.has(`room:${r.roomId}/${t.parent.id}`) ? [{ room: room.id, roomName: room.name, parent: t.parent, newest: null, unread: t.unread.forYou || t.unread.count }] : [];
        }),
      ),
    ];
    const rows = mergeLists([dmRows, roomThreads.map((t) => roomRow(t, nameOf))]);
    const feeds = Object.values(dms);
    const sources = sourcesOf({ dms, rooms }, new Set(owners.keys()), hasLocal);
    const at = frontier(sources);
    const failed = [...feeds.filter((f) => f.state === "failed").map((f) => f.hub), ...Object.keys(rosterErrors)].map((id) => hubs.find((h) => h.id === id)?.label ?? id);
    return {
      rows,
      shown: wholeRows(rows, at),
      complete: !sources.some((x) => x.more),
      cursor: at,
      unreachable: [...new Set([...failed, ...(rooms.state === "failed" ? [hubs.find((h) => h.local)?.label ?? SETTINGS_SECTIONS.computer] : [])])],
      marked: feeds.some((f) => f.paged),
      anchored: feeds.some((f) => f.threads.some((t) => t.anchor)),
    };
  }, [dms, rooms, parents, anchors, readReplies, reading, roster, hubs, rosterErrors, histories, channels, helping, reads, local, roomList, timelines, hasLocal]);
};

/** Whether thread `ref` is gone for good: its agent or room is no more, or
 *  every page of its listing is read without it, unless a search `found`
 *  it (a finished thread the listing leaves out). Unknown while that isn't
 *  settled. */
export const goneFrom = (
  ref: ThreadRef,
  s: Pick<ThreadsState, "dms" | "rooms">,
  known: { agents: ReadonlySet<string> | null; rooms: ReadonlySet<string> | null },
  rows: readonly ThreadRow[],
  found = false,
): boolean => {
  if (rows.some((r) => sameRef(r.ref, ref))) return false;
  if (ref.kind === "dm") {
    const key = `${ref.hub}/${ref.agent}`;
    if (known.agents && !known.agents.has(key)) return true;
    const f = s.dms[key];
    return !found && !!f && f.state === "ready" && !f.more && !f.threads.some((t) => t.parent === ref.parent);
  }
  if (known.rooms && !known.rooms.has(ref.room)) return true;
  return false;
};
