import { useShallow } from "zustand/react/shallow";
import type { WorkChannel } from "../chat/channels";
import { useMemo } from "react";
import { create } from "zustand";
import { fetchHistory, fromHub, readConversation } from "../chat/history";
import { readAround } from "../chat/search";
import { useChat } from "../chat/store";
import { fetchThreadPage, threadKey } from "../chat/thread";
import { agentKey, FEATURES, threadChannel, type Agent, type ChatMessage, type HubAccount } from "../chat/types";
import { HubError } from "../hub/client";
import { useDesk } from "../hub/store";
import type { Restorable } from "../restore/boot";
import { useUi } from "../shell/ui";
import { useReads } from "../unread/reads";
import { answersByAnchor, answersTo, byName } from "./answers";
import { holdsAnything, isWorkChannel, unlistedThread, withChannel, withChannels, workChannelOn } from "./channels";
import { helpersByAnchor, withHelper } from "./helpers";
import {
  ALL_THREADS,
  anchorOf,
  anchorsIn,
  DM_PAGING,
  dmRow,
  dmSummary,
  frontier,
  mergeLists,
  needsWords,
  nextSource,
  knownReplies,
  loadedSummary,
  noConversation,
  oldestOf,
  readDown,
  readInto,
  readRepliesOf,
  refOf,
  sameRef,
  wholeRows,
  type Anchor,
  type Filters,
  type ListedThread,
  type Paged,
  type ReadReplies,
  type Sort,
  type ThreadRef,
  type ThreadRow,
  type Words,
} from "./list";
import { useArchivedChannels } from "./oldChannels";
import { summaryOf, type Summary } from "./summary";
import { oneAtATime } from "./turns";

// The Threads view's state: whether it is open, the thread open on the
// stage, its filters, and every agent's DM threads, read a page at a time
// from each agent's hub.

/** How many threads one read of a hub asks for. */
export const PAGE = 50;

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

interface ThreadsState {
  /** The list is open. */
  open: boolean;
  /** The thread open, on the stage's far right: the one thread open in
   *  Desk's main window. */
  selected: ThreadRef | null;
  /** It was opened by the person, so it stays while the list doesn't hold
   *  it (one that has no replies yet, or a finished one a search found). */
  kept: boolean;
  filters: Filters;
  sort: Sort;
  dms: Record<string, DmFeed>;
  /** DM threads' first messages, by thread key, as read for their rows; null
   *  for one its hub doesn't have, so it isn't looked for again. */
  anchors: Record<string, Anchor | null>;
  /** DM threads' replies, by thread key, as read for the rows of those whose
   *  first message says nothing of them, at the last activity listed then. */
  replies: Record<string, { lastAt: string; read: ReadReplies }>;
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
const NO_CHANNELS: readonly WorkChannel[] = [];

type ChatState = ReturnType<typeof useChat.getState>;

export const useThreads = create<ThreadsState>(() => ({
  open: false,
  selected: null,
  kept: false,
  filters: ALL_THREADS,
  sort: "newest",
  dms: {},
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

/** Opens thread `ref` on the stage's far right in place of any thread
 *  open there, searched inside for `find` where a search's match opened it,
 *  by the `named` it was found by; none closes it. Asked for again, it is
 *  asked for on the stage, so a view covering it steps back. */
export const selectThread = (ref: ThreadRef | null, find: ThreadFind | null = null, named: string | null = null): void => {
  if (ref) useUi.setState((u) => (Object.keys(u.roomThreads).length || Object.keys(u.dmThreads).length ? { roomThreads: {}, dmThreads: {} } : u));
  useThreads.setState((s) =>
    sameRef(ref, s.selected)
      ? { find: find ?? s.find, named: named ?? s.named, stageAsks: ref ? s.stageAsks + 1 : s.stageAsks }
      : { selected: ref, kept: ref !== null, opened: null, openedAnswers: NO_ANSWERS, find, named },
  );
};

/** Closes the thread open on an agent's chat, the view's or one opened
 *  beside its DM, so the list shows again where it stood in for it. */
export const putThreadAway = (): void => {
  const dm = useChat.getState().activeAgent;
  if (useThreads.getState().selected) selectThread(null);
  if (dm && useUi.getState().dmThreads[dm]) useUi.getState().setDmThread(dm, null);
};

/** Keeps one thread open in Desk's main window: one opened beside a room
 *  or a DM closes the one the view opened. */
export const oneThreadOpen = (): (() => void) =>
  useUi.subscribe((u, was) => {
    const opened = (now: Record<string, string>, before: Record<string, string>) => Object.entries(now).some(([k, v]) => before[k] !== v);
    if (opened(u.roomThreads, was.roomThreads) || opened(u.dmThreads, was.dmThreads)) selectThread(null);
  });

/** Searches inside the thread open for `find`; null stops. */
export const setThreadFind = (find: ThreadFind | null): void => useThreads.setState({ find });

/** The person asked for what main or a column shows, perhaps what's there
 *  already: a view covering it steps back. */
export const stageWanted = (): void => useThreads.setState((s) => ({ stageAsks: s.stageAsks + 1 }));

/** The parent of the thread of DM `key` open on the stage, if one is. */
export const parentOpenIn =
  (key: string) =>
  (s: Pick<ThreadsState, "selected">): string | undefined =>
    s.selected?.kind === "dm" && `${s.selected.hub}/${s.selected.agent}` === key ? s.selected.parent : undefined;

/** Thread `ref` is gone: it closes. */
export const forgetThread = (ref: ThreadRef): void =>
  useThreads.setState((s) => (sameRef(ref, s.selected) ? { selected: null, kept: false, opened: null, openedAnswers: NO_ANSWERS, find: null, named: null } : s));

export const threadsOpen: Restorable = {
  key: "threads.open",
  read: () => useThreads.getState().open,
  write: (v) => useThreads.setState({ open: v === true }),
  subscribe: (onChange) => useThreads.subscribe(onChange),
};

export const threadsLast: Restorable = {
  key: "threads.last",
  read: () => useThreads.getState().selected,
  write: (v) => useThreads.setState((s) => (sameRef(refOf(v), s.selected) ? s : { selected: refOf(v), kept: false, opened: null, openedAnswers: NO_ANSWERS })),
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
 *  says nothing, again once more was said in them. What its hub doesn't
 *  have isn't looked for again; what couldn't be read is, on the next read. */
export const readWords = async (key: string, threads: readonly ListedThread[]): Promise<void> => {
  const at = target(key);
  if (!at) return;
  const keyOf = (parent: string) => `${key}#${parent}`;
  const loaded = loadedOf(key);
  const unnamed = threads.filter(needsWords).map((t) => t.parent);
  const lastAt = new Map(threads.map((t) => [t.parent, t.lastAt]));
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
  const bare = unnamed.filter((p) => saysNothing(anchorOfThread(p)) && replies[keyOf(p)]?.lastAt !== lastAt.get(p) && !now[keyOf(p)] && !useChat.getState().histories[threadKey(key, p)]);
  setReading(bare.map(keyOf), true);
  await inBatches(bare, WORDS_AT_ONCE, async (parent) => {
    const read = await readConversation(at.hub, at.agent.id, { channel: threadChannel(parent), limit: REPLIES_READ }).catch(() => null);
    if (read) useThreads.setState((s) => ({ replies: { ...s.replies, [keyOf(parent)]: { lastAt: lastAt.get(parent) ?? "", read: readRepliesOf(read.messages.map(fromHub), !read.more) } } }));
    setReading([keyOf(parent)], false);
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

/** Reads every agent's newest page again. */
export const readThreads = (): void => {
  for (const key of listedAgents()) void readDm(key);
};

/** Reads again the sources nothing tells Desk of: those whose last read
 *  failed, and older hubs' lists, which say nothing when they change. */
export const refreshThreads = (): void => {
  for (const [key, f] of Object.entries(useThreads.getState().dms)) if (f.state === "failed" || !f.paged) void readDm(key);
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

/** Every source, as the frontier pages them: each DM feed. */
type Source = Paged & { read: () => Promise<void> };

/** The sources the list pages: each listed agent's DM feed that answered. */
const sourcesOf = (dms: Record<string, DmFeed>, listed: ReadonlySet<string>): Source[] =>
  Object.entries(dms).flatMap(([key, f]) => (f.state !== "failed" && listed.has(key) ? [{ more: f.more, oldest: f.oldest, read: () => readDm(key, true) }] : []));

/** Reads the next page of whichever source the list of agent `only`'s
 *  threads, or of every thread, waits on. */
export const readOlder = (only?: string): Promise<void> => {
  const listed = new Set(useChat.getState().roster.map(agentKey).filter((k) => !only || k === only));
  return nextSource(sourcesOf(useThreads.getState().dms, listed))?.read() ?? Promise.resolve();
};

/** Whether agent `a`'s DM has threads, as its hub or its chat says. */
export const hasThreads = (s: ReturnType<typeof useChat.getState>, a: Agent): boolean => {
  const said = (f: string) => !!s.hubFeatures[a.hubId]?.has(f) || !!s.conversations[agentKey(a)]?.features?.has(f);
  return said(FEATURES.dmThreads) || said(FEATURES.threadsAreHelpers);
};

/** The agent whose chat main shows, on its chat tab and with Settings
 *  closed, where its DM has threads, boss or not: the one whose threads the
 *  view lists. */
export const useChatAgent = (): string | null => {
  const settings = useUi((u) => u.settings !== null);
  const shows = useDesk((s) => s.view === "rooms" && !s.activeRoom) && !settings;
  const tabs = useUi((u) => u.agentTabs);
  return useChat((s) => chatAgentOf(s, shows, tabs));
};

/** The agent whose chat main shows now, as `useChatAgent` has it. */
export const chatAgent = (): string | null => {
  const { view, activeRoom } = useDesk.getState();
  const { settings, agentTabs } = useUi.getState();
  return chatAgentOf(useChat.getState(), view === "rooms" && !activeRoom && settings === null, agentTabs);
};

/** Of chat state `s`, the agent whose chat main shows where main shows a
 *  chat (`shows`), on its chat tab by `tabs`, where its DM has threads. */
const chatAgentOf = (s: ReturnType<typeof useChat.getState>, shows: boolean, tabs: Readonly<Record<string, string>>): string | null => {
  const a = shows ? s.roster.find((r) => agentKey(r) === s.activeAgent) : undefined;
  return a && (tabs[agentKey(a)] ?? "chat") === "chat" && hasThreads(s, a) ? agentKey(a) : null;
};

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

/** What's read here of a DM thread beyond its listing: the message it hangs
 *  on where its DM has it loaded, else that message as read for its row,
 *  its own history, its replies as read for its row, and whether its words
 *  are being read. */
interface ReadOf {
  message: ChatMessage | undefined;
  anchor: Anchor | null | undefined;
  history: ChatState["histories"][string] | undefined;
  replies: ThreadsState["replies"][string] | undefined;
  reading: boolean;
}

/** A DM thread as its row knows it: with its work channel's and helper's
 *  words, what's read of it beyond its listing, and whether it is a
 *  helper's. */
export interface Known {
  thread: ListedThread;
  words: Words;
  helped: boolean;
}

/** Thread `t`, its helper `helper` where it has one, as known of what's
 *  `read` of it. */
const knownOf = (t: ListedThread, helper: WorkChannel | undefined, read: ReadOf): Known => ({
  thread: helper ? withHelper(t, helper) : t,
  words: {
    anchor: read.message ? anchorOf(read.message) : (read.anchor ?? undefined),
    replies: knownReplies(read.history, read.replies, t.lastAt),
    title: helper?.title ?? null,
    reading: read.reading,
  },
  helped: !!helper,
});

/** What DM threads are known by in the view: the threads state, chat
 *  histories, a DM's boss's work channels and archived ones, and whether
 *  its threads are its helpers. */
interface KnownFrom {
  threads: Pick<ThreadsState, "anchors" | "replies" | "reading">;
  histories: ChatState["histories"];
  channels: readonly WorkChannel[];
  archived: readonly WorkChannel[];
  helping: boolean;
}

/** DM `key`'s `listed` threads with its boss's work channels, as known
 *  `from` what's read here. */
const knownThreads = (key: string, listed: readonly ListedThread[], from: KnownFrom): Known[] => {
  const loaded = byName(from.histories[key]?.messages ?? []);
  const helpers = from.helping ? helpersByAnchor(from.channels) : null;
  return withChannels(listed, [...from.channels, ...from.archived]).map((t) => {
    const k = `${key}#${t.parent}`;
    return knownOf(t, helpers?.get(t.parent), {
      message: loaded.get(t.parent),
      anchor: from.threads.anchors[k],
      history: from.histories[threadKey(key, t.parent)],
      replies: from.threads.replies[k],
      reading: !!from.threads.reading[k],
    });
  });
};

/** What one DM thread is known by: its listing, its boss's work channels
 *  and archived ones on its row, whether its DM's threads are helpers, and
 *  what's read of it. */
interface OneFrom {
  listed: ListedThread | undefined;
  channels: readonly WorkChannel[];
  archived: readonly WorkChannel[];
  helping: boolean;
  read: ReadOf;
}

/** The thread on `parent` as its row knows it, `from` what's known of it:
 *  as its listing has it, else as its work channel or helper makes it;
 *  undefined where none has it. */
const knownOne = (parent: string, from: OneFrom): Known | undefined => {
  const children = [...from.channels, ...from.archived];
  const helper = from.helping ? helpersByAnchor(from.channels).get(parent) : undefined;
  const work = workChannelOn(children, parent);
  const child = work ?? helper;
  const seed = from.listed ?? (child && unlistedThread(child));
  return seed && knownOf(work ? withChannel(seed, work) : seed, helper, from.read);
};

/** The pieces of threads, chat and archived channels' state that DM
 *  `key`'s thread on `parent` is known by, each picked alone. */
const piecesOf = (key: string, parent: string) => {
  const k = `${key}#${parent}`;
  const orNone = (cs: readonly WorkChannel[] | undefined) => cs ?? NO_CHANNELS;
  return {
    listed: (s: ThreadsState) => s.dms[key]?.threads.find((t) => t.parent === parent),
    anchor: (s: ThreadsState) => s.anchors[k],
    replies: (s: ThreadsState) => s.replies[k],
    reading: (s: ThreadsState) => !!s.reading[k],
    message: (s: ChatState) => {
      const messages = s.histories[key]?.messages;
      return messages?.find((m) => m.id === parent) ?? messages?.find((m) => m.clientId === parent);
    },
    history: (s: ChatState) => s.histories[threadKey(key, parent)],
    channels: (s: ChatState) => orNone(s.channels[key]),
    helping: (s: ChatState) => helpingIn(s, key),
    archived: (s: Record<string, readonly WorkChannel[]>) => orNone(s[key]),
  };
};

/** What a DM thread is about: as its row names it where it is `known`,
 *  else from the words loaded of it, `first` the message it is on and
 *  `replies` its replies. */
export const threadSummary = (known: Known | undefined, first: ChatMessage | undefined, replies: readonly ChatMessage[] | undefined): Summary | null =>
  (known && dmSummary(known.thread, known.words.anchor, known.words)) ?? loadedSummary(null, first, replies);

/** Whether DM `key`'s threads are its helpers, of chat state `s`. */
const helpingIn = (s: ChatState, key: string): boolean => !!s.conversations[key]?.features?.has(FEATURES.threadsAreHelpers);

/** DM `key`'s thread on `parent` as its row knows it now. */
export const knownThreadNow = (key: string, parent: string): Known | undefined => {
  const p = piecesOf(key, parent);
  const threads = useThreads.getState();
  const chat = useChat.getState();
  return knownOne(parent, {
    listed: p.listed(threads),
    channels: p.channels(chat),
    archived: p.archived(useArchivedChannels.getState()),
    helping: p.helping(chat),
    read: { message: p.message(chat), anchor: p.anchor(threads), history: p.history(chat), replies: p.replies(threads), reading: p.reading(threads) },
  });
};

/** DM `key`'s thread on `parent` as its row knows it, kept current. */
export const useKnownThread = (key: string, parent: string): Known | undefined => {
  const p = useMemo(() => piecesOf(key, parent), [key, parent]);
  const listed = useThreads(p.listed);
  const anchor = useThreads(p.anchor);
  const replies = useThreads(p.replies);
  const reading = useThreads(p.reading);
  const message = useChat(p.message);
  const history = useChat(p.history);
  const channels = useChat(p.channels);
  const helping = useChat(p.helping);
  const archived = useArchivedChannels(p.archived);
  return useMemo(
    () => knownOne(parent, { listed, channels, archived, helping, read: { message, anchor, history, replies, reading } }),
    [parent, listed, channels, archived, helping, message, anchor, history, replies, reading],
  );
};

/** Every thread read, as rows: agent `only`'s alone where given. */
export const useListing = (only?: string): Listing => {
  const dms = useThreads((s) => s.dms);
  const anchors = useThreads((s) => s.anchors);
  const readReplies = useThreads((s) => s.replies);
  const reading = useThreads((s) => s.reading);
  const roster = useChat((s) => s.roster);
  const hubs = useChat((s) => s.hubs);
  const rosterErrors = useChat((s) => s.rosterErrors);
  const histories = useChat((s) => s.histories);
  const channels = useChat((s) => s.channels);
  const archived = useArchivedChannels();
  const helping = useChat(useShallow((s) => Object.keys(s.conversations).filter((k) => helpingIn(s, k))));
  const reads = useReads((s) => s.dms);
  return useMemo(() => {
    const owners = new Map(roster.map((a) => [agentKey(a), a]));
    const scoped = only ? Object.fromEntries(Object.entries(dms).filter(([key]) => key === only)) : dms;
    const feedRows = Object.entries(scoped).map(([key, f]) => {
      const a = owners.get(key);
      if (!a) return [];
      const owner = { hub: a.hubId, agent: a.id, name: a.name, main: a.isDefault };
      const from = { threads: { anchors, replies: readReplies, reading }, histories, channels: channels[key] ?? NO_CHANNELS, archived: archived[key] ?? NO_CHANNELS, helping: helping.includes(key) };
      return knownThreads(key, f.threads, from).flatMap(({ thread, words, helped }) =>
        noConversation(words, helped) ? [] : [dmRow(thread, owner, reads[`${key}#${thread.parent}`], words.anchor, words)],
      );
    });
    const rows = mergeLists(feedRows);
    const feeds = Object.values(scoped);
    const sources = sourcesOf(scoped, new Set(owners.keys()));
    const at = frontier(sources);
    const erring = Object.keys(rosterErrors).filter((id) => !only || only.startsWith(`${id}/`));
    const failed = [...feeds.filter((f) => f.state === "failed").map((f) => f.hub), ...erring].map((id) => hubs.find((h) => h.id === id)?.label ?? id);
    return {
      rows,
      shown: wholeRows(rows, at),
      complete: !sources.some((x) => x.more),
      cursor: at,
      unreachable: [...new Set(failed)],
      marked: feeds.some((f) => f.paged) || Object.keys(scoped).some((key) => [...(channels[key] ?? []), ...(archived[key] ?? [])].some((c) => isWorkChannel(c) && holdsAnything(c))),
      anchored: feeds.some((f) => f.threads.some((t) => t.anchor)),
    };
  }, [only, dms, anchors, readReplies, reading, roster, hubs, rosterErrors, histories, channels, archived, helping, reads]);
};

/** Whether thread `ref` is gone for good: its agent is no more, or every
 *  page of its listing is read without it, unless it was `kept` (opened by
 *  the person: a finished thread a search found, or one with no replies
 *  yet). Unknown while that isn't settled. A room's thread is never the
 *  view's. */
export const goneFrom = (ref: ThreadRef, dms: Record<string, DmFeed>, agents: ReadonlySet<string> | null, rows: readonly ThreadRow[], kept = false): boolean => {
  if (ref.kind === "room") return true;
  if (rows.some((r) => sameRef(r.ref, ref))) return false;
  const key = `${ref.hub}/${ref.agent}`;
  if (agents && !agents.has(key)) return true;
  const f = dms[key];
  return !kept && !!f && f.state === "ready" && !f.more && !f.threads.some((t) => t.parent === ref.parent);
};
