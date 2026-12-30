import type { ChatMessage } from "../chat/types";
import type { ReadPoint } from "../hub/types";
import { conversationUnreadOf, type ConversationUnread } from "../hubs/surface";
import { instant } from "../rooms/time";
import { isWorkingNote } from "../chat/notes";
import { firstLine, plural } from "../ui/glance";
import { byName } from "./answers";
import { firstSummary, namedSummary, type Summary } from "./summary";

// The Threads view's list: an agent's DM threads, each a row, as pure
// functions over what its hub lists (`/threads`).

/** What a thread's row says of it: it waits on you, is at work, was stopped,
 *  or is finished. */
export type Mark = "needs" | "running" | "stopped" | "done";

/** Where a thread lives. */
export type Origin = "main" | "dm" | "slack" | "room";

/** A thread, wherever it lives: on a DM's message, or a room's. */
export type ThreadRef = { kind: "dm"; hub: string; agent: string; parent: string } | { kind: "room"; room: string; thread: string };

/** Who said something, what, and when, as a hub says it. */
export interface Said {
  who: string;
  text: string;
  at: string;
}

/** The helper at work on a thread. */
export interface ListedHelper {
  conversation: string;
  state: string;
  /** Why it is paused, in its hub's words, while it is. */
  said: string | null;
  sessions: number;
  pr: string | null;
}

/** A thread of a DM as its hub lists it; an older hub leaves out all but
 *  the first five fields. */
export interface ListedThread {
  parent: string;
  replies: number;
  lastAt: string;
  authors: ("user" | "agent")[];
  working: boolean;
  name: string | null;
  snippet: Said | null;
  mark: Mark | null;
  helper: ListedHelper | null;
  origin: Exclude<Origin, "room"> | null;
  unread: ConversationUnread | null;
  anchor: Said | null;
  /** What its hub summed it up as, in a few words. */
  summary: string | null;
  /** The person's whole first line in it, as its hub has it. */
  line: string | null;
}

const MARKS: readonly Mark[] = ["needs", "running", "stopped", "done"];
const ORIGINS: readonly Exclude<Origin, "room">[] = ["main", "dm", "slack"];

const text = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v : null);
const words = (v: unknown): string | null => text(v)?.trim() ?? null;
const record = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

const saidOf = (v: unknown): Said | null => {
  const s = record(v);
  const at = text(s?.at);
  return s && at && typeof s.text === "string" ? { who: text(s.who) ?? "agent", text: s.text, at } : null;
};

const helperOf = (v: unknown): ListedHelper | null => {
  const h = record(v);
  const conversation = text(h?.conversation);
  if (!h || !conversation) return null;
  const sessions = Array.isArray(h.sessions) ? h.sessions.length : typeof h.sessions === "number" ? h.sessions : 0;
  return { conversation, state: text(h.state) ?? "", said: text(h.said), sessions, pr: text(h.pr) };
};

/** One row of a hub's `/threads`, or null when it isn't one. */
export const parseThread = (v: unknown): ListedThread | null => {
  const t = record(v);
  if (!t || typeof t.parent !== "string" || typeof t.replies !== "number") return null;
  return {
    parent: t.parent,
    replies: t.replies,
    lastAt: text(t.last_at) ?? "",
    authors: Array.isArray(t.authors) ? t.authors.filter((a): a is "user" | "agent" => a === "user" || a === "agent") : [],
    working: t.working === true,
    name: text(t.name),
    snippet: saidOf(t.snippet),
    mark: MARKS.find((m) => m === t.mark) ?? null,
    helper: helperOf(t.helper),
    origin: ORIGINS.find((o) => o === t.origin) ?? null,
    unread: conversationUnreadOf(t.unread),
    anchor: saidOf(t.anchor),
    summary: words(t.summary),
    line: words(t.line),
  };
};

/** A thread as its row shows it. */
export interface ThreadRow {
  ref: ThreadRef;
  key: string;
  /** What it is about, in a few words. */
  name: string;
  /** What it is about, in its whole line. */
  line: string;
  /** Its words are still being read. */
  reading: boolean;
  /** Who said the newest of it, by name. */
  who: string;
  /** The start of its newest reply. */
  snippet: string;
  lastAt: string;
  replies: number;
  mark: Mark | null;
  origin: Origin;
  /** Where it lives, in words: its type icon's name. */
  where: string;
  /** Unread replies for you; 0 when none, or where its hub doesn't count. */
  unread: number;
  /** It hangs on a message of yours; null where that isn't known. */
  mine: boolean | null;
  helper: ListedHelper | null;
  /** Its helper's pause, in words, while it is stopped. */
  paused: string | null;
}

/** The key a thread is had under: a DM thread's as its conversation's. */
export const refKey = (r: ThreadRef): string => (r.kind === "dm" ? `${r.hub}/${r.agent}#${r.parent}` : `room:${r.room}/${r.thread}`);

export const sameRef = (a: ThreadRef | null, b: ThreadRef | null): boolean => !!a && !!b && refKey(a) === refKey(b);

/** A stored value as a thread, or null. */
export const refOf = (v: unknown): ThreadRef | null => {
  const r = record(v);
  if (r?.kind === "dm" && text(r.hub) && text(r.agent) && text(r.parent)) return { kind: "dm", hub: r.hub as string, agent: r.agent as string, parent: r.parent as string };
  if (r?.kind === "room" && text(r.room) && text(r.thread)) return { kind: "room", room: r.room as string, thread: r.thread as string };
  return null;
};

export const clip = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

/** What a thread is about: the name its work was given, else the first of
 *  `words` that says something; null when none does. */
export const summaryFor = (name: string | null, words: readonly (string | null | undefined)[]): Summary | null => (name ? namedSummary(name) : firstSummary(words));

/** What a thread is about as its hub sums it up, its words made into
 *  `own` here where it doesn't: its summary, and its whole first line. */
export const listedSummary = (t: Pick<ListedThread, "summary" | "line"> | undefined, own: Summary | null): Summary | null => {
  const hub = t?.summary ? namedSummary(t.summary) : null;
  const short = hub?.short ?? own?.short;
  return short ? { short, full: t?.line ?? hub?.full ?? own?.full ?? short } : null;
};

/** What a thread is about from its words loaded: the name its work was
 *  given, else the message it is on unless that is a working note, else its
 *  first reply that says something. */
export const loadedSummary = (name: string | null, first: ChatMessage | undefined, replies: readonly ChatMessage[] | undefined): Summary | null =>
  summaryFor(name, [first && !isWorkingNote(first) ? first.content : null, replies && readRepliesOf(replies, true).first]);

/** A row's name while its thread's words are read. */
export const READING = "Reading…";
/** A row's name when its thread holds no words to read. */
export const WORDLESS = "No words yet";

/** The words of row text: `summary`, else what's known of it so far. */
export const named = (summary: Summary | null, reading: boolean): Pick<ThreadRow, "name" | "line" | "reading"> =>
  summary ? { name: summary.short, line: summary.full, reading: false } : { name: reading ? READING : WORDLESS, line: reading ? READING : WORDLESS, reading };

/** Whether something newer than `lastAt` was read here. */
const readSince = (read: ReadPoint | undefined, lastAt: string): boolean => !!read && !!lastAt && instant(read.at) >= instant(lastAt);

/** Every thread active since `depth`, read again page by page from the
 *  newest, `limit` at a time, by `page`; whether more remain past them. */
export const readDown = async (page: (before: string | null) => Promise<ListedThread[]>, depth: string, limit: number): Promise<{ threads: ListedThread[]; more: boolean }> => {
  const threads: ListedThread[] = [];
  let read: ListedThread[] = [];
  let before: string | null = null;
  do {
    read = await page(before);
    threads.push(...read);
    before = oldestOf(read.map((t) => t.lastAt));
  } while (read.length >= limit && before && instant(before) > instant(depth));
  return { threads, more: read.length >= limit };
};

/** The message a DM thread hangs on, as far as its row needs it. */
export interface Anchor {
  text: string;
  mine: boolean;
  /** It is a boss's working note, which never names a thread. */
  note: boolean;
}

/** Message `m` as the anchor of the thread on it: its words, and its files'
 *  names where it has no words. */
export const anchorOf = (m: ChatMessage): Anchor => ({
  text: m.content.trim() || (m.attachments ?? []).map((a) => a.filename).join(", "),
  mine: m.role === "user",
  note: isWorkingNote(m),
});

/** A DM thread's replies as read for its row: the first one that says
 *  something to you, how many do, and whether every reply was read. */
export interface ReadReplies {
  first: string | null;
  count: number;
  whole: boolean;
}

/** `messages`, a thread's replies oldest first, as its row reads them, every
 *  one of them read where `whole`: working notes are no replies. */
export const readRepliesOf = (messages: readonly ChatMessage[], whole: boolean): ReadReplies => {
  const said = messages.filter((m) => !isWorkingNote(m) && !m.notice && !m.reactsTo);
  return { first: said.find((m) => m.content.trim())?.content ?? null, count: said.length, whole };
};

/** A thread's replies as far as they are known here, its listing's newest
 *  at `lastAt`: from its own history once read, else from what was read of
 *  it for that same newest reply; none when neither is. */
export const knownReplies = (
  history: { state: string; messages: readonly ChatMessage[]; more: boolean } | undefined,
  cached: { lastAt: string; read: ReadReplies } | undefined,
  lastAt: string,
): ReadReplies | undefined => (history?.state === "ready" ? readRepliesOf(history.messages, !history.more) : cached?.lastAt === lastAt ? cached.read : undefined);

/** What a DM thread's row knows of its words beyond its listing: the
 *  message it hangs on, its replies, its helper's title, and whether more is
 *  being read. */
export interface Words {
  anchor?: Anchor;
  replies?: ReadReplies;
  title?: string | null;
  reading?: boolean;
}

/** Whether a thread holds no conversation, as far as is known: every reply
 *  was read and none is one, and none of its helper's answers in main can be
 *  (`helped`) unless it hangs on a working note. */
export const noConversation = (w: Words, helped: boolean): boolean => !!w.replies?.whole && w.replies.count === 0 && (!helped || !!w.anchor?.note);

/** What `messages` of DM `key` hold of the messages threads `wanted` hang
 *  on, by thread key; null for one they don't hold. */
export const anchorsIn = (key: string, wanted: readonly string[], messages: readonly ChatMessage[]): Record<string, Anchor | null> => {
  const byId = byName(messages);
  return Object.fromEntries(
    wanted.map((id) => {
      const m = byId.get(id);
      return [`${key}#${id}`, m ? anchorOf(m) : null];
    }),
  );
};

/** What the agent of a DM's threads is to its rows. */
export interface DmOwner {
  hub: string;
  agent: string;
  name: string;
  /** It is the person's main conversation on its hub. */
  main: boolean;
}

/** What the listing says was said, where the person said it: an agent's
 *  words there may be a working note the listing doesn't mark. */
export const yours = (s: Said | null): string | null => (s && (s.who === "user" || s.who === "you") ? s.text : null);

/** Whether nothing listed of thread `t` names it, so its words are read:
 *  no name, summary or first line from its hub, nor a start of yours. */
export const needsWords = (t: ListedThread): boolean => !t.name && !t.summary && !t.line && !yours(t.anchor);

/** The person's name for who said something in a DM thread. */
const whoIn = (who: string, agent: string): string => (who === "user" || who === "you" ? "You" : who === "agent" ? agent : who);

/** What DM thread `t` is about, as its row names it: its hub's summary,
 *  else the name its work was given, else the first that says something of
 *  its first line, your start of it, `anchor` the message it hangs on
 *  unless that is a working note, its helper's title, its first reply and
 *  your last word in it. */
export const dmSummary = (t: ListedThread, anchor?: Anchor, words: Words = {}): Summary | null =>
  listedSummary(t, summaryFor(t.name, [t.line, yours(t.anchor), anchor && !anchor.note ? anchor.text : null, words.title, words.replies?.first, yours(t.snippet)]));

/** DM thread `t` of `owner` as its row, read here up to `read`, with
 *  `anchor` the message it hangs on where it is loaded, and the rest of
 *  `words` read of it. */
export const dmRow = (t: ListedThread, owner: DmOwner, read: ReadPoint | undefined, anchor?: Anchor, words: Words = {}): ThreadRow => {
  const origin = t.origin ?? (owner.main ? "main" : "dm");
  const mark = t.mark ?? (t.working ? "running" : null);
  const ref: ThreadRef = { kind: "dm", hub: owner.hub, agent: owner.agent, parent: t.parent };
  const replies = words.replies?.whole ? words.replies.count : t.replies;
  return {
    ref,
    key: refKey(ref),
    ...named(dmSummary(t, anchor, words), !!words.reading),
    who: t.snippet ? whoIn(t.snippet.who, owner.name) : owner.name,
    snippet: t.snippet ? firstLine(t.snippet.text) : plural(replies, "reply", "replies"),
    lastAt: t.snippet?.at ?? t.lastAt,
    replies,
    mark,
    origin,
    where: WHERE[origin](owner.name),
    unread: readSince(read, t.lastAt) ? 0 : (t.unread?.for_you ?? 0),
    mine: t.anchor ? t.anchor.who === "user" : (anchor?.mine ?? null),
    helper: t.helper,
    paused: mark === "stopped" ? (t.helper?.said ?? null) : null,
  };
};

const WHERE: Readonly<Record<Origin, (owner: string) => string>> = {
  main: () => "Main",
  dm: (owner) => `${owner}’s DM`,
  slack: () => "Slack",
  room: (room) => `Room ${room}`,
};

const newer = (a: string, b: string): number => {
  const x = instant(a);
  const y = instant(b);
  return x > y ? -1 : x < y ? 1 : 0;
};

/** Every list's rows as one, each thread once at its newest, newest first. */
export const mergeLists = (lists: readonly (readonly ThreadRow[])[]): ThreadRow[] => {
  const by = new Map<string, ThreadRow>();
  for (const row of lists.flat()) {
    const was = by.get(row.key);
    if (!was || newer(row.lastAt, was.lastAt) < 0) by.set(row.key, row);
  }
  return [...by.values()].sort((a, b) => newer(a.lastAt, b.lastAt) || a.key.localeCompare(b.key));
};

/** One place threads are read from, a page at a time: what it has read,
 *  whether there's more, and the oldest activity it has read to. */
export interface Paged {
  more: boolean;
  /** Null until its first page is read. */
  oldest: string | null;
}

/** How far down the merged list is whole: no source still holding more
 *  has anything newer than this unread. Null when every source is read out.
 *  A source still reading its first page isn't waited on: its rows join
 *  where they fall once read. */
export const frontier = (sources: readonly Paged[]): string | null =>
  sources.reduce<string | null>((at, s) => (s.more && s.oldest !== null && (at === null || newer(s.oldest, at) < 0) ? s.oldest : at), null);

/** The source to read a page of next: the one the frontier waits on. */
export const nextSource = <S extends Paged>(sources: readonly S[]): S | undefined => {
  const at = frontier(sources);
  return at === null ? undefined : sources.find((s) => s.more && s.oldest === at);
};

/** The rows the frontier lets show: none past it. */
export const wholeRows = (rows: readonly ThreadRow[], at: string | null): ThreadRow[] =>
  at === null ? [...rows] : rows.filter((r) => instant(r.lastAt) >= instant(at));

/** The oldest of `times`, empty ones left out; null when there is none. */
export const oldestOf = (times: readonly string[]): string | null =>
  times.reduce<string | null>((at, t) => (t && (at === null || instant(t) < instant(at)) ? t : at), null);

/** How a source's items are told apart, and told unchanged. */
export interface Paging<T> {
  key: (t: T) => string;
  unchanged: (now: T, was: T) => boolean;
}

/** Page `page` (`full` when its source had a page's worth) read into the
 *  items read before it. An older page adds to them. The newest joins up
 *  with them while it holds one of them unchanged, so everything that
 *  changed since is in it; else it starts again from that page (more
 *  changed than a page holds, or fewer than a page are left). Whether
 *  there's more after, or null where that's as it was. */
export const readInto = <T>(before: readonly T[], page: readonly T[], { older, full }: { older: boolean; full: boolean }, p: Paging<T>): { items: T[]; more: boolean | null } => {
  const was = new Map(before.map((t) => [p.key(t), t]));
  const joined =
    older ||
    (full &&
      page.some((t) => {
        const w = was.get(p.key(t));
        return !!w && p.unchanged(t, w);
      }));
  const fresh = new Set(page.map(p.key));
  return { items: [...page, ...(joined ? before.filter((t) => !fresh.has(p.key(t))) : [])], more: joined && !older ? null : full };
};

export const DM_PAGING: Paging<ListedThread> = { key: (t) => t.parent, unchanged: (now, was) => now.lastAt === was.lastAt };

export type Tab = "all" | "needs" | "running" | "mine" | "finished";
export type Where = "all" | Origin;
export type Sort = "newest" | "oldest" | "replies";

export interface Filters {
  tab: Tab;
  where: Where;
  unreadOnly: boolean;
}

/** Every thread, filtered by nothing. */
export const ALL_THREADS: Filters = { tab: "all", where: "all", unreadOnly: false };

const IN_TAB: Readonly<Record<Tab, (r: ThreadRow) => boolean>> = {
  all: () => true,
  needs: (r) => r.mark === "needs",
  running: (r) => r.mark === "running",
  mine: (r) => r.mine === true,
  finished: (r) => r.mark === "done",
};

export const inTab = (r: ThreadRow, tab: Tab): boolean => IN_TAB[tab](r);

export const filterRows = (rows: readonly ThreadRow[], f: Filters): ThreadRow[] =>
  rows.filter((r) => IN_TAB[f.tab](r) && (f.where === "all" || r.origin === f.where) && (!f.unreadOnly || r.unread > 0));

const BY: Readonly<Record<Sort, (a: ThreadRow, b: ThreadRow) => number>> = {
  newest: (a, b) => newer(a.lastAt, b.lastAt),
  oldest: (a, b) => newer(b.lastAt, a.lastAt),
  replies: (a, b) => b.replies - a.replies || newer(a.lastAt, b.lastAt),
};

export const sortRows = (rows: readonly ThreadRow[], sort: Sort): ThreadRow[] => [...rows].sort((a, b) => BY[sort](a, b) || a.key.localeCompare(b.key));

/** How many rows each tab holds. */
export const tabCounts = (rows: readonly ThreadRow[]): Record<Tab, number> =>
  Object.fromEntries((Object.keys(IN_TAB) as Tab[]).map((t) => [t, rows.filter(IN_TAB[t]).length])) as Record<Tab, number>;

/** Threads with something unread for you. */
export const unreadThreads = (rows: readonly ThreadRow[]): number => rows.filter((r) => r.unread > 0).length;

/** The calendar day `iso` falls on in `timeZone` (this computer's when
 *  absent), as `YYYY-MM-DD`. */
const dayOf = (iso: string | number, timeZone?: string): string =>
  new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));

const DAY_MS = 86_400_000;

/** A day's heading: "Today", "Yesterday", else "Tue 22 Dec", with its year
 *  when it isn't this one. */
export const dayLabel = (iso: string, now: number, timeZone?: string): string => {
  const day = dayOf(iso, timeZone);
  if (day === dayOf(now, timeZone)) return "Today";
  if (day === dayOf(now - DAY_MS, timeZone)) return "Yesterday";
  const sameYear = day.slice(0, 4) === dayOf(now, timeZone).slice(0, 4);
  return new Intl.DateTimeFormat([], { timeZone, weekday: "short", day: "numeric", month: "short", ...(sameYear ? {} : { year: "numeric" }) }).format(new Date(iso));
};

export interface DayGroup {
  label: string;
  rows: ThreadRow[];
}

/** Rows, in their order, under the day each was last active on. */
export const groupByDay = (rows: readonly ThreadRow[], now: number, timeZone?: string): DayGroup[] =>
  rows.reduce<DayGroup[]>((groups, row) => {
    const label = row.lastAt ? dayLabel(row.lastAt, now, timeZone) : "Earlier";
    const last = groups.at(-1);
    if (last?.label === label) last.rows.push(row);
    else groups.push({ label, rows: [row] });
    return groups;
  }, []);

/** "14:52", in `timeZone`, as this computer writes the time. */
export const clockOf = (iso: string, timeZone?: string): string => (iso ? new Intl.DateTimeFormat([], { timeZone, hour: "2-digit", minute: "2-digit" }).format(new Date(iso)) : "");

export const MARK_WORDS: Readonly<Record<Mark, string>> = { needs: "Needs you", running: "Running", stopped: "Stopped", done: "Done" };
export const MARK_TONES: Readonly<Record<Mark, string>> = { needs: "blocked", running: "working", stopped: "idle", done: "done" };
