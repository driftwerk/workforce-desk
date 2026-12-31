import { useEffect, useMemo } from "react";
import { create } from "zustand";
import { cursorIn, fetchHistory } from "../../src/chat/history";
import { readAround } from "../../src/chat/search";
import { contextBefore, fetchThreadPage } from "../../src/chat/thread";
import { FEATURES, threadChannel, type ChatMessage } from "../../src/chat/types";
import type { ReadPoint } from "../../src/hub/types";
import { putConversationRead } from "../../src/hubs/surface";
import { byName, isNamed } from "../../src/threads/answers";
import {
  ALL_THREADS,
  anchorOf,
  anchorsIn,
  DM_PAGING,
  dmRow,
  frontier,
  mergeLists,
  needsWords,
  nextSource,
  oldestOf,
  readDown,
  readInto,
  wholeRows,
  type Anchor,
  type DmOwner,
  type Filters,
  type ListedThread,
  type Paged,
  type ThreadRow,
} from "../../src/threads/list";
import { oneAtATime } from "../../src/threads/turns";
import { agentOn, agentsOn, firstOf } from "./agents";
import { useChats } from "./chat";
import { said } from "./errors";
import { conversationOf, keyOf, threadKeyOf, withoutPlace } from "./keys";
import { confirms, mayBeCommand, overIn, type Word } from "./line";
import { holdLine, lineOf, sendOn, showNoMore } from "./lines";
import { useLive, type Desk, type Fresh } from "./live";
import { useNav } from "./nav";
import { refreshed, withEarlier, type Read } from "./pages";
import { hubOf, isReached, isWorkspace, nameAmong, placeOf, placesNow, usePlaces, type Place } from "./places";
import { takingTurns } from "./turns";

// The Threads page: every thread of the person's DMs with every agent of
// every place, read a page at a time from each place, and the threads open,
// read and replied in. Each DM is read once the page or its chat is shown,
// and again when its place says its threads changed.

/** How many threads one read of a DM asks for. */
const PAGE = 50;
/** How many pages back a thread is read for the match a search opened it
 *  at. */
const FIND_PAGES = 10;
/** After a change, a DM's threads are read once things settle. */
const MOVED_MS = 300;
/** How many messages of a DM are read around the one a thread is on, where
 *  its chat as read here hasn't it: enough for its helper's answers after
 *  it and the lines a reply carries before it. */
const AROUND = 40;

type Reading = "loading" | "ready" | "failed";

/** One DM's threads, as read so far. */
export interface Feed extends Paged {
  threads: ListedThread[];
  state: Reading;
  /** Its place lists a page at a time, with marks and unread. */
  paged: boolean;
}

/** A thread as its page has read it. */
export interface Opened {
  read: Read<ChatMessage> | null;
  state: Reading;
  /** Its DM around the message it hangs on, where its chat as read here
   *  hasn't that message. */
  around: readonly ChatMessage[];
  problem: string | null;
}

/** A reply on its way, and why the last one didn't go. */
export interface Replying {
  sending: boolean;
  problem: string | null;
  /** The last one sent, under the id it went with: sent again unchanged, it
   *  goes as the same message. */
  sent: { id: string; text: string } | null;
}

interface ThreadsState {
  /** By conversation key. */
  feeds: Record<string, Feed>;
  /** By thread key; null for one not in its DM's newest page. */
  anchors: Record<string, Anchor | null>;
  /** How far each thread was read here, by its key. */
  seen: Record<string, ReadPoint>;
  filters: Filters;
  /** By thread key. */
  opened: Record<string, Opened>;
  drafts: Record<string, string>;
  replying: Record<string, Replying>;
}

export const useThreads = create<ThreadsState>(() => ({ feeds: {}, anchors: {}, seen: {}, filters: ALL_THREADS, opened: {}, drafts: {}, replying: {} }));

export const setFilters = (f: Partial<Filters>): void => useThreads.setState((s) => ({ filters: { ...s.filters, ...f } }));

const NO_FEATURES: ReadonlySet<string> = new Set();

/** What place `fresh` said it can do; nothing, where it stays silent. */
export const featuresIn = (fresh: Fresh | undefined): ReadonlySet<string> | null => fresh?.features ?? (fresh?.silent ? NO_FEATURES : null);

const featuresOf = (place: string): ReadonlySet<string> | null => featuresIn(useLive.getState().fresh[place]);

/** Whether a place that said `features` lists its DMs' threads. */
export const keepsThreads = (features: ReadonlySet<string> | null | undefined): boolean => !!features?.has(FEATURES.dmThreads);

/** The agents of `desk` whose conversations the person may read. */
export const agentsAt = (desk: Desk | undefined): string[] => agentsOn(desk).filter((id) => agentOn(desk, id).reach !== "gone");

/** Agent `agent` of place `place` as its threads' rows name it. */
const ownerOf = (place: Place, agent: string, desk: Desk | undefined, was: string | null): DmOwner => ({
  hub: place.id,
  agent,
  name: agentOn(desk, agent, was).name ?? agent,
  main: firstOf(desk) === agent,
});

const putFeed = (key: string, f: (was: Feed | undefined) => Feed | undefined): void =>
  useThreads.setState((s) => {
    const now = f(s.feeds[key]);
    return now ? { feeds: { ...s.feeds, [key]: now } } : s;
  });

/** Where conversation `key` is read from, while it can be. */
const reachedOf = (key: string): { place: Place; agent: string; thread: string | null } | null => {
  const { place: id, agent, thread } = conversationOf(key);
  const place = placeOf(id);
  return place && isReached(place) ? { place, agent, thread } : null;
};

const readAnchors = async (key: string, threads: readonly ListedThread[]): Promise<void> => {
  const at = reachedOf(key);
  const known = useThreads.getState().anchors;
  const loaded = useChats.getState().chats[key]?.read?.messages ?? [];
  const wanted = threads.filter((t) => needsWords(t) && !t.anchor && known[threadKeyOf(key, t.parent)] === undefined && !loaded.some((m) => isNamed(m, t.parent))).map((t) => t.parent);
  if (!at || !wanted.length) return;
  const page = await fetchHistory(hubOf(at.place), at.agent).catch(() => null);
  if (page) useThreads.setState((s) => ({ anchors: { ...s.anchors, ...anchorsIn(key, wanted, page.messages) } }));
};

const readFeed = async (key: string, older: boolean): Promise<void> => {
  const at = reachedOf(key);
  const features = at && featuresOf(at.place.id);
  if (!at || !keepsThreads(features)) return;
  const paged = !!features?.has(FEATURES.threads);
  const was = useThreads.getState().feeds[key];
  if (older && (!paged || !was?.more || !was.oldest)) return;
  putFeed(key, (f) => f ?? { threads: [], more: true, oldest: null, state: "loading", paged });
  try {
    const page = await fetchThreadPage(hubOf(at.place), at.agent, paged ? { limit: PAGE, ...(older ? { before: was!.oldest! } : {}) } : {});
    putFeed(key, (f) => {
      const read = paged ? readInto(f?.paged ? f.threads : [], page, { older, full: page.length >= PAGE }, DM_PAGING) : { items: page, more: false };
      return { threads: read.items, more: read.more ?? !!f?.more, oldest: oldestOf(read.items.map((t) => t.lastAt)), state: "ready", paged };
    });
    void readAnchors(key, page);
  } catch (e) {
    console.warn("a conversation’s threads couldn’t be read:", e);
    putFeed(key, (f) => f && { ...f, state: "failed" });
  }
};

/** A DM's reads of its threads, one at a time. */
const inTurn = oneAtATime();

/** Reads DM `key`'s newest threads. */
export const readNewest = (key: string): Promise<void> => inTurn(key, "newest", () => readFeed(key, false));

/** Reads DM `key`'s threads again as far down as they were read: a change
 *  needn't move a thread up (its mark, or what's unread in it). */
const reread = (key: string): Promise<void> =>
  inTurn(key, "again", async () => {
    const feed = useThreads.getState().feeds[key];
    const at = reachedOf(key);
    if (!feed?.paged || !feed.oldest || !at) return readFeed(key, false);
    try {
      const { threads, more } = await readDown((before) => fetchThreadPage(hubOf(at.place), at.agent, { limit: PAGE, ...(before ? { before } : {}) }), feed.oldest, PAGE);
      putFeed(key, (f) => f && { ...f, threads, more, oldest: oldestOf(threads.map((t) => t.lastAt)), state: "ready" });
    } catch (e) {
      console.warn("a conversation’s threads couldn’t be read again:", e);
      putFeed(key, (f) => f && { ...f, state: "failed" });
    }
  });

/** The DMs whose threads are listed, of `places` as `fresh` and `desks` say:
 *  none of a place out of reach, or of one that keeps none. */
const listedIn = (places: readonly Place[], fresh: Record<string, Fresh>, desks: Record<string, Desk>): string[] =>
  places.flatMap((p) => (isReached(p) && keepsThreads(featuresIn(fresh[p.id])) ? agentsAt(desks[p.id]).map((agent) => keyOf(p.id, agent)) : []));

/** Reads the newest threads of every DM of every place, each as soon as its
 *  place says it lists them. */
export const useReadingThreads = (): void => {
  const places = usePlaces();
  const keys = useLive((s) => listedIn(places, s.fresh, s.desks).join(" "));
  useEffect(() => {
    keys
      .split(" ")
      .filter(Boolean)
      .forEach((key) => void readNewest(key));
  }, [keys]);
};

/** Reads the newest threads of every DM again, for the person who asked:
 *  whether every one could be. */
export const refreshThreads = async (): Promise<boolean> => {
  const { fresh, desks } = useLive.getState();
  const keys = listedIn(placesNow(), fresh, desks);
  await Promise.all(keys.map(readNewest));
  const { feeds } = useThreads.getState();
  return keys.every((key) => feeds[key]?.state !== "failed");
};

/** Reads the next page of whichever DM the list waits on. */
export const readOlder = (): void => {
  const { feeds } = useThreads.getState();
  const next = nextSource(Object.entries(feeds).flatMap(([key, f]) => (f.state === "failed" ? [] : [{ key, more: f.more, oldest: f.oldest }])));
  if (next) void inTurn(next.key, "older", () => readFeed(next.key, true));
};

const moved = new Map<string, ReturnType<typeof setTimeout>>();

const later = (key: string, read: () => void): void => {
  clearTimeout(moved.get(key));
  moved.set(
    key,
    setTimeout(() => {
      moved.delete(key);
      read();
    }, MOVED_MS),
  );
};

const isOf = (key: string, place: string, agent?: string): boolean => {
  const c = conversationOf(key);
  return c.place === place && (!agent || c.agent === agent);
};

/** The threads whose pages are open. */
const shownThreads = (): string[] => useNav.getState().over.flatMap((p) => (p.page === "thread" ? [threadKeyOf(keyOf(p.computer, p.agent), p.parent)] : []));

/** Place `place` says agent `agent`'s threads changed (all of its agents'
 *  when none is named): what was read of them, and the threads open, are
 *  read again shortly, once for a burst. */
export const threadsMoved = (place: string, agent?: string): void => {
  Object.keys(useThreads.getState().feeds)
    .filter((key) => isOf(key, place, agent))
    .forEach((key) => later(key, () => void reread(key)));
  shownThreads()
    .filter((key) => isOf(key, place, agent))
    .forEach((key) => later(key, () => void readThread(key)));
};

/** What the page lists: every thread read so far, those down to where every
 *  DM is read, whether all are, and the places it can't list. */
export interface Listing {
  rows: ThreadRow[];
  shown: ThreadRow[];
  complete: boolean;
  loading: boolean;
  /** Places out of reach, or whose threads couldn't be read. */
  unreachable: string[];
  /** Places too old to list threads. */
  older: string[];
  /** Some place gives marks and unread. */
  marked: boolean;
}

/** What a DM's rows are made from, besides its threads. */
interface RowsFrom {
  place: Place;
  desk: Desk | undefined;
  /** What the person's chat with its agent is called, and what of it is
   *  read here. */
  name: string | null;
  loaded: readonly ChatMessage[];
  seen: Record<string, ReadPoint>;
  anchors: Record<string, Anchor | null>;
}

/** The rows of DM `key`'s threads `feed`. */
const rowsOf = (key: string, feed: Feed, { place, desk, name, loaded, seen, anchors }: RowsFrom): ThreadRow[] => {
  const owner = ownerOf(place, conversationOf(key).agent, desk, name);
  const named = byName(loaded);
  return feed.threads.map((t) => {
    const at = threadKeyOf(key, t.parent);
    const m = named.get(t.parent);
    return dmRow(t, owner, seen[at], m ? anchorOf(m) : (anchors[at] ?? undefined));
  });
};

/** DM `key`'s threads as rows, and whether its place's listing counts
 *  main's answers among their replies. */
export const useDmRows = (key: string): { rows: readonly ThreadRow[]; repliesOnly: boolean } => {
  const feed = useThreads((s) => s.feeds[key]);
  const place = usePlaces().find((p) => p.id === conversationOf(key).place);
  const desk = useLive((s) => s.desks[conversationOf(key).place]);
  const chat = useChats((s) => s.chats[key]);
  const seen = useThreads((s) => s.seen);
  const anchors = useThreads((s) => s.anchors);
  return useMemo(
    () => ({
      rows: feed && place ? rowsOf(key, feed, { place, desk, name: chat?.name ?? null, loaded: chat?.read?.messages ?? [], seen, anchors }) : [],
      repliesOnly: !!feed?.paged,
    }),
    [key, feed, place, desk, chat, seen, anchors],
  );
};

/** Every thread the page lists, as rows. */
export const useListing = (): Listing => {
  const places = usePlaces();
  const feeds = useThreads((s) => s.feeds);
  const anchors = useThreads((s) => s.anchors);
  const seen = useThreads((s) => s.seen);
  const desks = useLive((s) => s.desks);
  const fresh = useLive((s) => s.fresh);
  const chats = useChats((s) => s.chats);
  return useMemo(() => {
    const byId = new Map(places.map((p) => [p.id, p]));
    const rows = mergeLists(
      Object.entries(feeds).map(([key, f]) => {
        const { place: id } = conversationOf(key);
        const place = byId.get(id);
        return place ? rowsOf(key, f, { place, desk: desks[id], name: chats[key]?.name ?? null, loaded: chats[key]?.read?.messages ?? [], seen, anchors }) : [];
      }),
    );
    const listed = Object.entries(feeds).filter(([key, f]) => f.state !== "failed" && byId.has(conversationOf(key).place));
    const at = frontier(listed.map(([, f]) => f));
    const failed = new Set(Object.entries(feeds).flatMap(([key, f]) => (f.state === "failed" ? [conversationOf(key).place] : [])));
    const name = (p: Place) => nameAmong(p, places);
    return {
      rows,
      shown: wholeRows(rows, at),
      complete: !listed.some(([, f]) => f.more),
      loading: listed.some(([, f]) => f.state === "loading") || places.some((p) => isReached(p) && !featuresIn(fresh[p.id])),
      unreachable: places.filter((p) => !isReached(p) || failed.has(p.id)).map(name),
      older: places.filter((p) => isReached(p) && featuresIn(fresh[p.id]) && !keepsThreads(featuresIn(fresh[p.id]))).map(name),
      marked: listed.some(([, f]) => f.paged),
    };
  }, [places, feeds, anchors, seen, desks, fresh, chats]);
};

const NOT_READ: Opened = { read: null, state: "loading", around: [], problem: null };

const putOpened = (key: string, f: (was: Opened) => Opened): void => useThreads.setState((s) => ({ opened: { ...s.opened, [key]: f(s.opened[key] ?? NOT_READ) } }));

const pageOf = async (place: Place, agent: string, thread: string, before?: string): Promise<Read<ChatMessage>> => {
  const page = await fetchHistory(hubOf(place), agent, before, threadChannel(thread));
  const messages = page?.messages ?? [];
  return { messages, before: page?.more ? (cursorIn(messages, "first") ?? null) : null };
};

const whyNot = (place: Place, e: unknown): string => said(e, isWorkspace(place) ? "The workspace" : undefined);

/** Reads the newest of thread `key`. */
export const readThread = takingTurns(async (key): Promise<void> => {
  const at = reachedOf(key);
  if (!at?.thread) return;
  const over = overIn(lineOf(key));
  try {
    const page = await pageOf(at.place, at.agent, at.thread);
    putOpened(key, (o) => ({ ...o, read: o.read ? refreshed(o.read, page) : page, state: "ready", problem: null }));
    showNoMore(key, over);
  } catch (e) {
    putOpened(key, (o) => ({ ...o, state: o.read ? "ready" : "failed", problem: whyNot(at.place, e) }));
  }
});

/** Reads the page of thread `key` before what's read; with `until`, page
 *  after page until that message is read, at most `FIND_PAGES` of them. */
export const readThreadEarlier = async (key: string, until?: string): Promise<void> => {
  const at = reachedOf(key);
  if (!at?.thread) return;
  try {
    for (let n = 0; n < (until ? FIND_PAGES : 1); n++) {
      const was = useThreads.getState().opened[key]?.read;
      if (!was?.before || (until && was.messages.some((m) => m.id === until))) return;
      const page = await pageOf(at.place, at.agent, at.thread, was.before);
      putOpened(key, (o) => (o.read?.before === was.before ? { ...o, read: withEarlier(o.read, page) } : o));
    }
  } catch (e) {
    putOpened(key, (o) => ({ ...o, problem: whyNot(at.place, e) }));
  }
};

const mainOf = (key: string): readonly ChatMessage[] => {
  const { place, agent } = conversationOf(key);
  return useChats.getState().chats[keyOf(place, agent)]?.read?.messages ?? [];
};

/** The messages of its DM thread `key` is read with: its chat as read here
 *  where that has the message it hangs on, else what was read around it. */
export const besideOf = (main: readonly ChatMessage[], opened: Opened | undefined, parent: string): readonly ChatMessage[] =>
  main.some((m) => isNamed(m, parent)) ? main : (opened?.around ?? []);

/** Reads thread `key`'s DM around the message it hangs on, where its chat as
 *  read here hasn't that message. */
export const readBeside = async (key: string): Promise<void> => {
  const at = reachedOf(key);
  const thread = at?.thread;
  if (!at || !thread || mainOf(key).some((m) => isNamed(m, thread))) return;
  const around = await readAround(hubOf(at.place), at.agent, thread, AROUND).catch(() => null);
  if (around?.messages.length) putOpened(key, (o) => ({ ...o, around: around.messages }));
};

/** Tells its place that thread `key` was read up to `last`. */
export const markThreadRead = async (key: string, last: Pick<ChatMessage, "id" | "at">): Promise<void> => {
  const at = reachedOf(key);
  if (!at?.thread || useThreads.getState().seen[key]?.message === last.id) return;
  useThreads.setState((s) => ({ seen: { ...s.seen, [key]: { at: last.at, message: last.id } } }));
  await putConversationRead(hubOf(at.place), at.agent, { channel: threadChannel(at.thread), at: last.at, message: last.id, mark: "advance" }).catch((e: unknown) =>
    console.warn("a thread couldn’t be marked read:", e),
  );
};

export const draftReply = (key: string, text: string): void => useThreads.setState((s) => ({ drafts: { ...s.drafts, [key]: text } }));

/** Why the person can't reply in thread `key` here; null when they can. */
export const cannotReply = (key: string, place: Place, placeName: string, agentName: string): string | null => {
  const { agent } = conversationOf(key);
  if (!isWorkspace(place)) return `Replies to a thread can’t go from this phone through ${placeName}. Reply in Desk on your computer.`;
  if (!isReached(place)) return `This phone isn’t connected to ${placeName} just now.`;
  const reach = agentOn(useLive.getState().desks[place.id], agent).reach;
  if (reach === "readOnly") return `${agentName} can’t take messages from a phone. Reply in Desk on your computer.`;
  if (reach === "gone") return `${agentName} is no longer in ${placeName}.`;
  const line = lineOf(key);
  if (line.features && !confirms(line)) return `${placeName} can’t confirm messages from a phone. Reply in Desk on your computer.`;
  return null;
};

/** Why a reply to `name` didn't go, by what its line said; null where it went. */
const WHY: Readonly<Record<Word["type"], ((name: string) => string) | null>> = {
  begun: null,
  ended: null,
  command: null,
  stopped: null,
  unsent: () => "This phone isn’t connected just now. Try again in a moment.",
  lost: () => "The connection went as it was sent: it may not have arrived. Send it again: it won’t arrive twice.",
  busy: (name) => `${name} is busy with something else. Try again in a moment.`,
  refused: null,
};

const COMMANDS_NOT_HERE = "A command can’t be sent in a thread. Write it in the chat.";

/** The lines of main's chat a reply in thread `parent` carries: none where
 *  the message it hangs on began it. */
export const contextFor = (main: readonly ChatMessage[], parent: string, agentName: string) => {
  const anchor = main.find((m) => isNamed(m, parent));
  return !anchor || anchor.startsThread ? [] : contextBefore(main, anchor.id, "You", agentName);
};

/** Sends what the person wrote in thread `key`, kept until its place takes
 *  it: then it's read in the thread. */
export const replyIn = async (key: string, agentName: string): Promise<void> => {
  const { drafts, replying, opened } = useThreads.getState();
  const text = (drafts[key] ?? "").trim();
  const { place, agent, thread } = conversationOf(key);
  const was = replying[key];
  if (!text || !thread || was?.sending) return;
  const put = (r: Replying) => useThreads.setState((s) => ({ replying: { ...s.replying, [key]: r } }));
  if (mayBeCommand(text)) return put({ sending: false, problem: COMMANDS_NOT_HERE, sent: null });
  const sent = was?.sent?.text === text ? was.sent : { id: crypto.randomUUID(), text };
  put({ sending: true, problem: null, sent });
  const release = holdLine(key, () => void readThread(key));
  const word = await sendOn(key, { id: sent.id, text, context: contextFor(besideOf(mainOf(key), opened[key], thread), thread, agentName) }).next();
  release();
  const problem = word.type === "refused" ? word.why : (WHY[word.type]?.(agentName) ?? null);
  put({ sending: false, problem, sent: problem ? sent : null });
  if (problem) return;
  useThreads.setState((s) => (s.drafts[key]?.trim() === text ? { drafts: { ...s.drafts, [key]: "" } } : s));
  void readThread(key);
  threadsMoved(place, agent);
};

/** Forgets every thread of place `place`, which is no longer the person's. */
export const forgetThreads = (place: string): void =>
  useThreads.setState(({ feeds, anchors, seen, opened, drafts, replying }) => ({
    feeds: withoutPlace(feeds, place),
    anchors: withoutPlace(anchors, place),
    seen: withoutPlace(seen, place),
    opened: withoutPlace(opened, place),
    drafts: withoutPlace(drafts, place),
    replying: withoutPlace(replying, place),
  }));
