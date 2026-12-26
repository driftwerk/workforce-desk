import { useMemo } from "react";
import { create } from "zustand";
import { fetchHistory } from "../chat/history";
import { readAround } from "../chat/search";
import { useChat } from "../chat/store";
import { fetchThreadPage } from "../chat/thread";
import { agentKey, FEATURES, type Agent, type ChatMessage, type HubAccount } from "../chat/types";
import { merge, useDesk } from "../hub/store";
import type { RoomMessage } from "../hub/types";
import type { Restorable } from "../restore/boot";
import { authorOf } from "../rooms/names";
import { instant } from "../rooms/time";
import { useReads } from "../unread/reads";
import { useUnread } from "../unread/summary";
import {
  dmRow,
  frontier,
  mergeLists,
  nextSource,
  refOf,
  roomRow,
  sameRef,
  wholeRows,
  type Filters,
  type ListedThread,
  type Paged,
  type RoomThread,
  type Sort,
  type ThreadRef,
  type ThreadRow,
} from "./list";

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

/** The message a DM thread hangs on, as far as its row needs it. */
export interface Anchor {
  text: string;
  mine: boolean;
}

interface ThreadsState {
  open: boolean;
  selected: ThreadRef | null;
  filters: Filters;
  sort: Sort;
  dms: Record<string, DmFeed>;
  rooms: RoomFeed;
  /** Room threads' first messages, by thread key. */
  parents: Record<string, RoomMessage>;
  /** DM threads' first messages, by thread key, as read for their rows. */
  anchors: Record<string, Anchor>;
  /** The DM thread open's first message, where it isn't loaded with its DM. */
  opened: ChatMessage | null;
}

const NO_ROOMS: RoomFeed = { replies: [], more: true, oldest: null, state: "idle" };

export const useThreads = create<ThreadsState>(() => ({
  open: false,
  selected: null,
  filters: { tab: "all", where: "all", unreadOnly: false },
  sort: "newest",
  dms: {},
  rooms: NO_ROOMS,
  parents: {},
  anchors: {},
  opened: null,
}));

export const setThreadsOpen = (open: boolean): void => useThreads.setState({ open });
export const toggleThreads = (): void => useThreads.setState((s) => ({ open: !s.open }));
export const setFilters = (f: Partial<Filters>): void => useThreads.setState((s) => ({ filters: { ...s.filters, ...f } }));
export const setSort = (sort: Sort): void => useThreads.setState({ sort });

/** Shows thread `ref` in the view, opening it; none: the list alone. */
export const selectThread = (ref: ThreadRef | null): void =>
  useThreads.setState((s) => (sameRef(ref, s.selected) ? { open: true } : { open: true, selected: ref, opened: null }));

export const threadsOpen: Restorable = {
  key: "threads.open",
  read: () => useThreads.getState().open,
  write: (v) => useThreads.setState({ open: v === true }),
  subscribe: (onChange) => useThreads.subscribe(onChange),
};

export const threadsLast: Restorable = {
  key: "threads.last",
  read: () => useThreads.getState().selected,
  write: (v) => useThreads.setState((s) => (sameRef(refOf(v), s.selected) ? s : { selected: refOf(v), opened: null })),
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

const oldestOf = (times: readonly string[]): string | null =>
  times.reduce<string | null>((at, t) => (t && (at === null || instant(t) < instant(at)) ? t : at), null);

const putDm = (key: string, f: (was: DmFeed | undefined) => DmFeed | undefined): void =>
  useThreads.setState((s) => {
    const now = f(s.dms[key]);
    return now ? { dms: { ...s.dms, [key]: now } } : s;
  });

const reading = new Map<string, Promise<void>>();

/** One read at a time per source: asked again meanwhile, it waits for the
 *  read under way and reads once more. */
const oneAtATime = (key: string, read: () => Promise<void>): Promise<void> => {
  const next = (reading.get(key) ?? Promise.resolve()).then(read, read);
  reading.set(key, next);
  void next.finally(() => reading.get(key) === next && reading.delete(key));
  return next;
};

/** Reads agent `key`'s DM threads: its newest page again, or with `older`
 *  the page after those read. */
export const readDm = (key: string, older = false): Promise<void> =>
  oneAtATime(`dm:${key}`, async () => {
    const at = target(key);
    if (!at) return;
    const paged = !!useChat.getState().hubFeatures[at.agent.hubId]?.has(FEATURES.threads);
    const was = useThreads.getState().dms[key];
    if (older && (!paged || !was?.more || !was.oldest)) return;
    putDm(key, (f) => f ?? { hub: at.agent.hubId, agent: at.agent.id, threads: [], more: true, oldest: null, state: "loading", paged });
    try {
      const page = await fetchThreadPage(at.hub, at.agent.id, paged ? { limit: PAGE, ...(older ? { before: was!.oldest! } : {}) } : {});
      putDm(key, (f) => {
        const fresh = new Set(page.map((t) => t.parent));
        const threads = [...page, ...(f?.threads ?? []).filter((t) => !fresh.has(t.parent))];
        const more = paged ? (older || !f?.paged || f.oldest === null ? page.length >= PAGE : f.more) : false;
        return { hub: at.agent.hubId, agent: at.agent.id, threads, more, oldest: oldestOf(threads.map((t) => t.lastAt)), state: "ready", paged };
      });
      if (!paged) void readAnchors(key, page);
    } catch {
      putDm(key, (f) => f && { ...f, state: "failed" });
    }
  });

/** The first messages of an older hub's threads, which it doesn't list:
 *  read from the DM's newest page, for their names and the Mine tab. */
const readAnchors = async (key: string, threads: readonly ListedThread[]): Promise<void> => {
  const known = useThreads.getState().anchors;
  if (!threads.some((t) => !t.name && !known[`${key}#${t.parent}`])) return;
  const at = target(key);
  const page = at && (await fetchHistory(at.hub, at.agent.id).catch(() => null));
  if (!page) return;
  const wanted = new Set(threads.map((t) => t.parent));
  const found = Object.fromEntries(page.messages.filter((m) => wanted.has(m.id)).map((m) => [`${key}#${m.id}`, { text: m.content, mine: m.role === "user" }]));
  useThreads.setState((s) => ({ anchors: { ...s.anchors, ...found } }));
};

/** The first message of DM thread `ref` open in the view, read from its
 *  hub when its DM hasn't it loaded. */
export const readOpened = async (ref: Extract<ThreadRef, { kind: "dm" }>): Promise<void> => {
  const at = target(`${ref.hub}/${ref.agent}`);
  const around = at && (await readAround(at.hub, at.agent.id, ref.parent, 1).catch(() => null));
  const first = around?.messages.find((m) => m.id === ref.parent);
  if (first && sameRef(useThreads.getState().selected, ref)) useThreads.setState({ opened: first });
};

const placeOf = (m: RoomMessage): string => `room:${m.roomId}/${m.threadId}`;

/** Reads this computer's room threads by their newest replies: the newest
 *  again, or with `older` those before what's read. */
export const readRooms = (older = false): Promise<void> =>
  oneAtATime("rooms", async () => {
    const hub = useDesk.getState().hub;
    const was = useThreads.getState().rooms;
    if (!hub || (older && (!was.more || !was.oldest))) return;
    useThreads.setState((s) => ({ rooms: { ...s.rooms, state: s.rooms.state === "idle" ? "loading" : s.rooms.state } }));
    try {
      const hits = await hub.search({ q: "", has: [], inThread: true, ...(older ? { before: was.oldest! } : {}) }, ROOM_PAGE);
      const page = hits.map((h) => h.message).filter((m) => m.threadId);
      useThreads.setState((s) => {
        const replies = merge(s.rooms.replies, page);
        const more = older || s.rooms.oldest === null ? hits.length >= ROOM_PAGE : s.rooms.more;
        return { rooms: { replies, more, oldest: oldestOf(replies.map((m) => m.createdAt)), state: "ready" } };
      });
      await readParents(page);
    } catch {
      useThreads.setState((s) => ({ rooms: { ...s.rooms, state: "failed" } }));
    }
  });

/** The first messages of the room threads `replies` are in, where Desk
 *  hasn't them. */
const readParents = async (replies: readonly RoomMessage[]): Promise<void> => {
  const hub = useDesk.getState().hub;
  const { parents } = useThreads.getState();
  const { timelines } = useDesk.getState();
  const wanted = [...new Map(replies.map((m) => [placeOf(m), m])).values()].filter(
    (m) => !parents[placeOf(m)] && !timelines[m.roomId]?.some((p) => p.id === m.threadId),
  );
  if (!hub || !wanted.length) return;
  const read = await Promise.all(wanted.map((m) => hub.roomMessage(m.roomId, m.threadId!).catch(() => null)));
  const found = Object.fromEntries(read.flatMap((p) => (p ? [[`room:${p.roomId}/${p.id}`, p]] : [])));
  useThreads.setState((s) => ({ parents: { ...s.parents, ...found } }));
};

/** Room thread `thread` ready to show: its first message among the room's
 *  without moving what the room shows, then its newest replies. */
export const showRoomThread = async (room: string, thread: string): Promise<void> => {
  const desk = useDesk.getState();
  if (!desk.hub) return;
  const parent = desk.timelines[room]?.find((m) => m.id === thread) ?? (await desk.hub.roomMessage(room, thread).catch(() => null));
  if (!parent) return;
  useDesk.setState((s) => ({ timelines: { ...s.timelines, [room]: merge(s.timelines[room] ?? [], [parent]) } }));
  await desk.openThread(room, thread).catch(() => undefined);
};

/** The agents whose DM threads the view lists: every one on a hub with them. */
const listedAgents = (): string[] => {
  const { roster, hubFeatures } = useChat.getState();
  return roster.filter((a) => hubFeatures[a.hubId]?.has(FEATURES.dmThreads)).map(agentKey);
};

/** Reads every source's newest page again. */
export const readThreads = (): void => {
  for (const key of listedAgents()) void readDm(key);
  void readRooms();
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
 *  when none is named): read again shortly, once for a burst. */
export const threadsMoved = (hubId: string, agentId?: string): void => {
  const keys = agentId ? [agentKey({ hubId, id: agentId })] : listedAgents().filter((k) => k.startsWith(`${hubId}/`));
  for (const key of keys) later(key, () => listedAgents().includes(key) && void readDm(key));
};

/** A room thread was replied in: the rooms' threads are read again shortly. */
export const roomsMoved = (): void => later("rooms", () => void readRooms());

/** Every source, as the frontier pages them: each DM feed, then the rooms'. */
type Source = Paged & { read: () => Promise<void> };

const sourcesOf = (s: Pick<ThreadsState, "dms" | "rooms">, rooms: boolean): Source[] => [
  ...Object.entries(s.dms).flatMap(([key, f]) => (f.state !== "failed" ? [{ more: f.more, oldest: f.oldest, read: () => readDm(key, true) }] : [])),
  ...(rooms && s.rooms.state !== "failed" ? [{ more: s.rooms.more, oldest: s.rooms.oldest, read: () => readRooms(true) }] : []),
];

/** Reads the next page of whichever source the list waits on. */
export const readOlder = (): Promise<void> => {
  return nextSource(sourcesOf(useThreads.getState(), !!useDesk.getState().hub))?.read() ?? Promise.resolve();
};

/** What the view lists: every thread read so far, those down to the
 *  frontier, whether every source is read out, the hubs that didn't answer,
 *  and whether any hub gives marks. */
export interface Listing {
  rows: ThreadRow[];
  shown: ThreadRow[];
  complete: boolean;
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
  const roster = useChat((s) => s.roster);
  const hubs = useChat((s) => s.hubs);
  const histories = useChat((s) => s.histories);
  const reads = useReads((s) => s.dms);
  const local = useUnread((s) => s.local);
  const roomList = useDesk((s) => s.rooms);
  const timelines = useDesk((s) => s.timelines);
  const hasLocal = useDesk((s) => !!s.hub);
  return useMemo(() => {
    const owners = new Map(roster.map((a) => [agentKey(a), a]));
    const dmRows = Object.entries(dms).flatMap(([key, f]) => {
      const a = owners.get(key);
      if (!a) return [];
      const owner = { hub: a.hubId, agent: a.id, name: a.name, main: a.isDefault };
      const loaded = histories[key]?.messages ?? [];
      return f.threads.map((t) => {
        const k = `${key}#${t.parent}`;
        const m = loaded.find((x) => x.id === t.parent);
        return dmRow(t, owner, reads[k], m ? { text: m.content, mine: m.role === "user" } : anchors[k]);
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
    const sources = sourcesOf({ dms, rooms }, hasLocal);
    const at = frontier(sources);
    const failed = feeds.filter((f) => f.state === "failed").map((f) => hubs.find((h) => h.id === f.hub)?.label ?? f.hub);
    return {
      rows,
      shown: wholeRows(rows, at),
      complete: !sources.some((x) => x.more),
      unreachable: [...new Set([...failed, ...(rooms.state === "failed" ? ["this computer"] : [])])],
      marked: feeds.some((f) => f.paged),
      anchored: feeds.some((f) => f.threads.some((t) => t.anchor)),
    };
  }, [dms, rooms, parents, anchors, roster, hubs, histories, reads, local, roomList, timelines, hasLocal]);
};

/** Whether thread `ref` is gone for good: its agent or room is no more, or
 *  every page of its listing is read without it. Unknown while that isn't
 *  settled. */
export const goneFrom = (ref: ThreadRef, s: Pick<ThreadsState, "dms" | "rooms">, known: { agents: ReadonlySet<string> | null; rooms: ReadonlySet<string> | null }, rows: readonly ThreadRow[]): boolean => {
  if (rows.some((r) => sameRef(r.ref, ref))) return false;
  if (ref.kind === "dm") {
    const key = `${ref.hub}/${ref.agent}`;
    if (known.agents && !known.agents.has(key)) return true;
    const f = s.dms[key];
    return !!f && f.state === "ready" && !f.more;
  }
  if (known.rooms && !known.rooms.has(ref.room)) return true;
  return false;
};
