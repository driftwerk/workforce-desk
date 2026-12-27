import type { WorkChannel } from "../chat/channels";
import type { ConversationUnread } from "../hubs/surface";
import { readBy } from "../unread/badges";
import type { ListedThread, Mark } from "./list";
import { namedSummary } from "./summary";

// A boss's old work channels as threads, on a hub that still lists them:
// each is the thread on its anchor row, so the Threads view lists it there
// with its name, its mark and what's unread in it, and one its hub's thread
// listing leaves out is listed from the channel itself.

/** Whether `c` is a work channel: a child holding work that is no helper,
 *  or one its hub retired, whose work is main's again. */
export const isWorkChannel = (c: WorkChannel): boolean => (c.item !== null || c.retiredAt !== null) && c.helps === null;

/** Whether `c` is a work channel still running as one, not retired. */
export const isLiveChannel = (c: WorkChannel): boolean => isWorkChannel(c) && c.retiredAt === null;

/** Work channel `c`'s title, or what it's called without one. */
export const titleOf = (c: WorkChannel): string => c.title || "Untitled work";

/** Why a paused channel waits, in plain words. */
const PAUSED_LINES: Record<string, string> = {
  stop: "stopped",
  global_stop: "stopped",
  failing: "paused · its turns kept failing",
  channels: "paused while channels are off",
  plan: "paused at your plan's limit",
  limit: "paused at your limit",
  budget: "paused · its budget is spent",
  runaway: "paused · it ran far more turns than usual",
};

/** Why a channel paused for `why` waits, in plain words. */
export const pausedLine = (why: string): string => PAUSED_LINES[why] ?? "paused";

/** The work channel on row `anchor` among a boss's `children`: the open one
 *  where the row has more. */
export const workChannelOn = (children: readonly WorkChannel[], anchor: string): WorkChannel | undefined =>
  children.filter((c) => isWorkChannel(c) && c.anchor === anchor).sort((a, b) => Number(b.state === "open") - Number(a.state === "open"))[0];

/** What channel `c`'s thread row is marked: its questions first, then
 *  finished, stopped, then at work; nothing once retired, its work main's. */
export const channelMark = (c: WorkChannel): Mark | null => {
  if (c.retiredAt !== null) return null;
  if (c.state === "open" && c.needs > 0) return "needs";
  if (c.state !== "open") return "done";
  if (c.paused) return "stopped";
  return c.running || c.queued ? "running" : null;
};

/** What's unread in channel `c`: its hub's count, else one reply once it
 *  has any and its hub's read point hasn't passed it, which a read here
 *  since its last settles too. */
const unreadOf = (c: WorkChannel): ConversationUnread | null =>
  c.unread ?? (c.lastAt && !readBy(c.lastAt, c.read) ? { count: 1, for_you: 1, first: null, last: null, capped: false } : null);

/** Thread `t` as channel `c`'s: listed as an old channel, by its work's
 *  title, with its mark where the listing has none or it waits on you, its
 *  unread where the listing has none, and
 *  the channel's count of replies where the listing counts notes too (an
 *  older one, which says no latest reply). */
export const withChannel = (t: ListedThread, c: WorkChannel): ListedThread => ({
  ...t,
  name: t.name ?? (c.title || null),
  mark: channelMark(c) === "needs" ? "needs" : (t.mark ?? channelMark(c)),
  origin: "retired",
  replies: t.snippet ? t.replies : c.replies,
  unread: t.unread ?? unreadOf(c),
});

/** Channel `c` as its thread, where its hub's listing hasn't it. */
const threadOf = (c: WorkChannel): ListedThread =>
  withChannel(
    {
      parent: c.anchor,
      replies: c.replies,
      lastAt: c.lastAt ?? c.openedAt ?? "",
      authors: [],
      working: c.running,
      name: null,
      snippet: null,
      mark: null,
      helper: null,
      origin: null,
      unread: null,
      anchor: null,
    },
    c,
  );

/** Whether channel `c` holds anything to find: anything written, a
 *  question, unread replies, a pause, a session, or a turn at work. An
 *  empty one is no thread. */
export const holdsAnything = (c: WorkChannel): boolean =>
  c.replies > 0 || c.lastAt !== null || c.needs > 0 || c.running || c.queued || !!c.paused || c.sessions.length > 0 || (c.unread?.for_you ?? 0) > 0;

/** Whether a work channel in `before` is gone from `after`. */
export const leftOf = (before: readonly WorkChannel[], after: readonly WorkChannel[]): boolean => {
  const kept = new Set(after.map((c) => c.conversation));
  return before.some((c) => isWorkChannel(c) && !kept.has(c.conversation));
};

/** A DM's `listed` threads with its boss's work channels among `children`:
 *  each listed one that is a channel's as the channel's, then every channel
 *  the listing hasn't that holds anything, once. */
export const withChannels = (listed: readonly ListedThread[], children: readonly WorkChannel[]): ListedThread[] => {
  const channels = children.filter(isWorkChannel);
  if (!channels.length) return [...listed];
  const has = new Set(listed.map((t) => t.parent));
  const unlisted = [...new Set(channels.map((c) => c.anchor))]
    .filter((a) => !has.has(a))
    .map((a) => workChannelOn(channels, a)!)
    .filter(holdsAnything)
    .map(threadOf);
  return [
    ...listed.map((t) => {
      const c = workChannelOn(channels, t.parent);
      return c ? withChannel(t, c) : t;
    }),
    ...unlisted,
  ];
};

/** Old work channel `c`'s name in its thread's reply box. */
export const channelName = (c: WorkChannel): string => namedSummary(titleOf(c)).short;

/** What writing in old work channel `c` does besides: reopens it once done,
 *  and lifts your Stop. */
export const writingIn = (c: WorkChannel): string | undefined =>
  c.state !== "open" ? "Writing here reopens the channel" : c.paused === "stop" ? "Writing here resumes the channel" : undefined;

/** Why open channel `c` is paused, beyond your Stop its mark says: its
 *  hub's words, else the reason in plain words. */
export const pausedWhy = (c: WorkChannel): string | null => {
  if (c.state !== "open" || !c.paused) return null;
  if (c.pausedSaid) return c.pausedSaid;
  if (c.paused === "stop" || c.paused === "global_stop") return null;
  const line = pausedLine(c.paused);
  return `${line[0]!.toUpperCase()}${line.slice(1)}.`;
};
