import type { HubMessage } from "../chat/history";
import type { DeliveryKind } from "../chat/types";
import type { EventKind, MentionedUpdate } from "../hub/types";

/** Which of an agent's updates are read aloud while voice is on: what's
 *  important, or every one. An agent with none set has none read. */
export type SpokenUpdates = "important" | "all";

const isLevel = (v: unknown): v is SpokenUpdates => v === "important" || v === "all";

/** What the hub offers when it writes an agent's words to be heard. */
export const SPEECH_FEATURE = "desk.speech";

/** `saved` as levels by agent key, anything else left out. */
export const knownLevels = (saved: Readonly<Record<string, unknown>> | undefined): Record<string, SpokenUpdates> =>
  Object.fromEntries(Object.entries(saved ?? {}).filter((e): e is [string, SpokenUpdates] => isLevel(e[1])));

/** News worth hearing at "important": what needs you, what went wrong, what
 *  finished, and a boss stopping. */
const IMPORTANT: ReadonlySet<EventKind> = new Set<EventKind>(["needs_you", "problem", "finished", "stopped"]);

/** The kinds of news a boss reports as itself. */
const REPORTS: ReadonlySet<string> = new Set<EventKind>(["needs_you", "problem", "finished", "progress", "routine", "stopped"]);

/** The news a boss's report of kind `said` is: a decision told on its own
 *  is routine, and a roundup, or a kind this Desk doesn't know, progress. */
const reportOf = (said: string): EventKind => (REPORTS.has(said) ? (said as EventKind) : said === "decision" ? "routine" : "progress");

/** Deliveries that put something before you to answer. */
const ASKS: ReadonlySet<DeliveryKind> = new Set<DeliveryKind>(["question", "approval", "plan"]);

/** The kinds of news an update's lines are, what waits on you first. */
const linesOf = (u: MentionedUpdate): EventKind[] => [
  ...(u.needsYou?.length || u.waiting?.length ? (["needs_you"] as const) : []),
  ...[...(u.said ?? []), ...(u.roundup?.sections.flatMap((s) => s.lines) ?? [])].map((line) => line.kind ?? "progress"),
];

/** The kinds of news `said`, delivered as `kind`, brings you: what it asks
 *  of you, a boss's own words by the report they were weighed as, or an
 *  update's lines. None when it's no update: an answer to your words, a row
 *  beside them (a working note, a notice, a reaction), or anything else. */
export const newsOf = (kind: DeliveryKind, said: HubMessage): readonly EventKind[] | null => {
  const { mark, desk } = said;
  if (mark?.note || mark?.noticed || mark?.notice || mark?.reacts_to) return null;
  if (ASKS.has(kind) || desk?.item || desk?.directives) return ["needs_you"];
  if (mark?.told) return mark.said ? [reportOf(mark.said)] : null;
  if (desk?.update) {
    const lines = linesOf(desk.update);
    return lines.length ? lines : ["progress"];
  }
  if (desk?.decisions?.length) return ["routine"];
  return kind === "away" || kind === "update" ? ["progress"] : null;
};

/** Whether news of `kinds` is read aloud at `level`. */
export const heardAt = (level: SpokenUpdates | null, kinds: readonly EventKind[] | null): boolean =>
  !!level && !!kinds && (level === "all" || kinds.some((k) => IMPORTANT.has(k)));

/** Said in place of an update the hub couldn't write to be heard: never its
 *  text, which is for reading. */
export const updateInChat = (name: string): string => `${name} has an update for you. It's in the chat.`;
