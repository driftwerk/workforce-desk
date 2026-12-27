import type { WorkChannel } from "../chat/channels";
import type { ThreadSummary } from "../chat/thread";
import type { ChatMessage } from "../chat/types";
import { prLabel } from "../rooms/workList";
import { firstLine, plural } from "../unread/rows";
import { clip, NAME_MAX, nameOf, type ListedThread, type Mark } from "./list";

// A boss's helper as its thread shows it, on a hub whose threads are
// helpers: the chip under the person's message in main, and the open
// thread's header. A helper's answers are rows of main replying to the
// message its thread is on.

/** Where a helper stands. */
export type HelperState = "needs" | "running" | "waiting" | "stopped" | "failed" | "done" | "ended" | "idle";

export const STATE_WORDS: Readonly<Record<HelperState, string | null>> = {
  needs: "needs you",
  running: "running",
  waiting: "waiting for a slot",
  stopped: "stopped",
  failed: "failed",
  done: "done",
  ended: "ended",
  idle: null,
};

export const STATE_TONES: Readonly<Record<HelperState, string>> = {
  needs: "blocked",
  running: "working",
  waiting: "idle",
  stopped: "idle",
  failed: "failed",
  done: "done",
  ended: "idle",
  idle: "idle",
};

/** The longest line a helper's chip says. */
export const SAID_MAX = 120;

/** Whether `m` is a helper's answer in main: its words to you, replying to
 *  the message its thread is on. */
export const isAnswerRow = (m: ChatMessage): boolean => m.role === "assistant" && !!m.told && !!m.replyTo;

/** The answer rows among `messages`, oldest first, by the message each
 *  replies to. */
export const answersByAnchor = (messages: readonly ChatMessage[]): ReadonlyMap<string, readonly ChatMessage[]> =>
  messages.filter(isAnswerRow).reduce((by, m) => by.set(m.replyTo!, [...(by.get(m.replyTo!) ?? []), m]), new Map<string, ChatMessage[]>());

/** The answers to `anchor`, kept under its id or Desk's own. */
export const answersTo = (by: ReadonlyMap<string, readonly ChatMessage[]>, anchor: Pick<ChatMessage, "id" | "clientId">): readonly ChatMessage[] => [
  ...(by.get(anchor.id) ?? []),
  ...((anchor.clientId && anchor.clientId !== anchor.id && by.get(anchor.clientId)) || []),
];

/** Whether `m` counts as a reply: a note, a notice or a reaction never
 *  does. */
export const isReply = (m: ChatMessage): boolean => !m.note && !m.notice && !m.reactsTo;

/** `replies` with main's `answers` among them, each once, in time order. */
export const withAnswers = (replies: readonly ChatMessage[], answers: readonly ChatMessage[]): ChatMessage[] => {
  const had = new Set(replies.map((m) => m.id));
  const extra = [...new Map(answers.filter((m) => !had.has(m.id)).map((m) => [m.id, m])).values()];
  if (!extra.length) return [...replies];
  const at = (m: ChatMessage) => Date.parse(m.at) || 0;
  return extra.reduce(
    (all, m) => {
      const i = all.findIndex((r) => at(r) > at(m));
      return i < 0 ? [...all, m] : [...all.slice(0, i), m, ...all.slice(i)];
    },
    [...replies],
  );
};

/** A boss's helpers among its `children`, by the row each is on: the open
 *  one where a row has more. */
export const helpersByAnchor = (children: readonly WorkChannel[]): ReadonlyMap<string, WorkChannel> =>
  children.reduce((by, c) => {
    const had = by.get(c.anchor);
    return c.helps === null || (had && (had.state === "open" || c.state !== "open")) ? by : by.set(c.anchor, c);
  }, new Map<string, WorkChannel>());

/** The helper on row `anchor` among a boss's children. */
export const helperOn = (children: readonly WorkChannel[], anchor: string): WorkChannel | undefined => helpersByAnchor(children).get(anchor);

/** Where helper `c` stands, its turn `live` here too, `answered` once it
 *  told you an answer. */
export const helperState = (c: WorkChannel, live: boolean, answered: boolean): HelperState => {
  if (c.state !== "open") return c.paused === "failing" ? "failed" : answered ? "done" : "ended";
  if (c.needs > 0) return "needs";
  if (c.paused === "failing") return "failed";
  if (c.paused) return "stopped";
  if (c.running || live) return "running";
  if (c.queued) return "waiting";
  return "idle";
};

/** A helper's name: the one its hub gives, else its title's start, else
 *  the start of the message it is on. */
export const helperName = (c: WorkChannel, anchor: string | undefined): string => nameOf(c.name ?? (c.title ? clip(c.title, NAME_MAX) : null), anchor);

/** What a helper's chip reads of its thread's listing. */
type Listed = Pick<ThreadSummary, "replies" | "snippet">;

/** What a thread's chip says of a helper. */
export interface HelperChip {
  name: string;
  state: HelperState;
  /** Its newest line to you, or why it is paused, clipped. */
  said: string | null;
  replies: number;
  /** Its sessions and pull request, where it has them. */
  facts: string[];
  /** Its turn runs or waits for a slot, whether or not it needs you. */
  working: boolean;
}

/** How many replies a helper's thread has: the hub's count where it counts
 *  replies alone and main's answers with them (`repliesOnly`), else the
 *  helper's own words and yours, with its answers in main. */
export const helperReplies = (c: WorkChannel, thread: Listed | undefined, answers: number, repliesOnly: boolean): number =>
  repliesOnly && thread ? thread.replies : c.replies + answers;

/** Helper `c`'s chip on the thread `thread` lists, on a message saying
 *  `anchor`, answered by `answers` in main; `live` while its turn runs
 *  here, and `repliesOnly` on a hub whose listing counts replies alone. */
export const helperChip = ({
  helper: c,
  thread,
  anchor,
  answers,
  live,
  repliesOnly,
}: {
  helper: WorkChannel;
  thread: Listed | undefined;
  anchor: string | undefined;
  answers: readonly ChatMessage[];
  live: boolean;
  repliesOnly: boolean;
}): HelperChip => {
  const state = helperState(c, live, answers.length > 0);
  const newest = answers.at(-1)?.content ?? (thread?.snippet && thread.snippet.who !== "user" ? thread.snippet.text : null);
  const said = state === "stopped" || state === "failed" ? (c.pausedSaid ?? newest) : newest;
  return {
    name: helperName(c, anchor),
    state,
    said: said ? clip(firstLine(said), SAID_MAX) || null : null,
    replies: helperReplies(c, thread, answers.length, repliesOnly),
    facts: [c.sessions.length ? plural(c.sessions.length, "session", "sessions") : null, c.pr ? prLabel(c.pr) : null].filter((f): f is string => f !== null),
    working: c.state === "open" && !c.paused && (c.running || c.queued || live),
  };
};

/** "3 helpers working · 2 need you", of a boss's open helpers; null when
 *  none works or needs you. */
export const helpersLine = (children: readonly WorkChannel[]): string | null => {
  const open = children.filter((c) => c.helps !== null && c.state === "open");
  const working = open.filter((c) => c.needs === 0 && !c.paused && (c.running || c.queued)).length;
  const needs = open.filter((c) => c.needs > 0).length;
  const parts = [working ? `${plural(working, "helper", "helpers")} working` : null, needs ? `${needs} need${needs === 1 ? "s" : ""} you` : null].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
};

const MARKS: Readonly<Record<HelperState, Mark | null>> = {
  needs: "needs",
  running: "running",
  waiting: "running",
  stopped: "stopped",
  failed: "stopped",
  done: "done",
  ended: "done",
  idle: null,
};

/** Listed thread `t` with what its helper `c` says where its hub's listing
 *  doesn't: its name, its mark and the helper itself; `anchor` the words
 *  of the message it is on. */
export const withHelper = (t: ListedThread, c: WorkChannel, anchor: string | undefined): ListedThread => ({
  ...t,
  name: t.name ?? helperName(c, anchor),
  mark: t.mark ?? MARKS[helperState(c, false, false)],
  helper: t.helper ?? { conversation: c.conversation, state: c.state, said: c.pausedSaid, sessions: c.sessions.length, pr: c.pr },
});
