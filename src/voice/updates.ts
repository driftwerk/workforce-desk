import { fromHub, type HubMessage } from "../chat/history";
import { isWorkingNote } from "../chat/notes";
import type { DeliveryKind } from "../chat/types";
import type { EventKind, MentionedUpdate } from "../hub/types";
import type { VoiceSpec } from "../platform";
import { speaks } from "../settings/voiceCatalog";

/** The kinds of update an agent may say aloud, as its Settings name them. */
export type Told = "needs_you" | "problems" | "finished" | "progress" | "routine";

export const TOLD: readonly { kind: Told; title: string; about: string }[] = [
  { kind: "needs_you", title: "Needs you", about: "A question only you can answer, or a pause only you can lift" },
  { kind: "problems", title: "Problems", about: "Stuck, failed, out of plan, or running low" },
  { kind: "finished", title: "Finished", about: "Work merged, released or closed" },
  { kind: "progress", title: "Progress", about: "A step done, a restart, work moving on" },
  { kind: "routine", title: "Routine", about: "Nudges, checks, “left it alone”" },
];

/** How one agent's updates are said aloud. An agent with none has none said. */
export interface Spoken {
  /** The kinds it says. */
  said: Told[];
  /** Each roundup as a short summary, not the whole of it. */
  brief: boolean;
  /** Said in this voice, or the agent's own. */
  voice: VoiceSpec | null;
  /** Waits while you're in a call or talking to an agent. */
  quietInCall: boolean;
  /** Says only what needs you from 22:00 to 07:00. */
  quietAtNight: boolean;
  /** Waits while another agent is speaking; else isn't said. */
  waitTurn: boolean;
  /** Starts with the agent's name. */
  name: boolean;
}

export type Level = "needs" | "important" | "all";

/** How much an agent says: each a set of kinds. */
export const LEVELS: readonly { level: Level; title: string; said: readonly Told[] }[] = [
  { level: "needs", title: "Only when it needs me", said: ["needs_you"] },
  { level: "important", title: "Important", said: ["needs_you", "problems", "finished"] },
  { level: "all", title: "Everything", said: TOLD.map((t) => t.kind) },
];

/** The kinds `level` says. */
export const saidAt = (level: Level): Told[] => [...LEVELS.find((l) => l.level === level)!.said];

/** The level `kinds` are, if they are one. */
export const levelOf = (kinds: readonly Told[]): Level | null =>
  LEVELS.find((l) => l.said.length === kinds.length && l.said.every((k) => kinds.includes(k)))?.level ?? null;

/** What an agent's updates start as when you have them said. */
export const SPOKEN: Spoken = { said: saidAt("important"), brief: true, voice: null, quietInCall: true, quietAtNight: true, waitTurn: true, name: true };

const isVoice = (v: unknown): v is VoiceSpec => typeof v === "object" && v !== null && typeof (v as VoiceSpec).provider === "string";

type Flag = "brief" | "quietInCall" | "quietAtNight" | "waitTurn" | "name";

/** `saved`, an agent's choice as a Desk kept it, if it is one: a level
 *  (`important`, `all`), as Desk first kept it, or the choice in whole. */
const spokenOf = (saved: unknown): Spoken | null => {
  if (saved === "important" || saved === "all") return { ...SPOKEN, said: saidAt(saved) };
  if (typeof saved !== "object" || saved === null) return null;
  const s = saved as Partial<Record<keyof Spoken, unknown>>;
  const flag = (key: Flag): boolean => (typeof s[key] === "boolean" ? (s[key] as boolean) : SPOKEN[key]);
  const kinds = Array.isArray(s.said) ? (s.said as unknown[]) : null;
  return {
    said: kinds ? TOLD.map((t) => t.kind).filter((k) => kinds.includes(k)) : SPOKEN.said,
    brief: flag("brief"),
    voice: isVoice(s.voice) && speaks(s.voice.provider) ? s.voice : null,
    quietInCall: flag("quietInCall"),
    quietAtNight: flag("quietAtNight"),
    waitTurn: flag("waitTurn"),
    name: flag("name"),
  };
};

/** `saved` as each agent's choice by its key, anything else left out. */
export const knownSpoken = (saved: Readonly<Record<string, unknown>> | undefined): Record<string, Spoken> =>
  Object.fromEntries(
    Object.entries(saved ?? {}).flatMap(([key, v]) => {
      const spoken = spokenOf(v);
      return spoken ? [[key, spoken] as const] : [];
    }),
  );

/** What the hub offers when it writes an agent's words to be heard. */
export const SPEECH_FEATURE = "desk.speech";

/** What a delivery brings you: news of a kind, or a roundup of it all. */
export type News = EventKind | "roundup";

/** The kinds of news a boss reports as itself. */
const REPORTS: ReadonlySet<string> = new Set<EventKind>(["needs_you", "problem", "finished", "progress", "routine", "stopped"]);

/** The news a boss's report of kind `said` is: a decision told on its own
 *  is routine, and a kind this Desk doesn't know, progress. */
const reportOf = (said: string): News =>
  said === "roundup" ? "roundup" : REPORTS.has(said) ? (said as EventKind) : said === "decision" ? "routine" : "progress";

/** Deliveries that put something before you to answer. */
const ASKS: ReadonlySet<DeliveryKind> = new Set<DeliveryKind>(["question", "approval", "plan"]);

/** The kinds of news an update's lines are, what waits on you first. */
const linesOf = (u: MentionedUpdate): EventKind[] => [
  ...(u.needsYou?.length || u.waiting?.length ? (["needs_you"] as const) : []),
  ...(u.said ?? []).map((line) => line.kind ?? "progress"),
];

/** What `said`, delivered as `kind`, brings you: what it asks of you, a
 *  boss's own words by the report they were weighed as, a roundup, or an
 *  update's lines. None when it's no update: an answer to your words, a row
 *  beside them (a working note, a notice, a reaction), or anything else. */
export const newsOf = (kind: DeliveryKind, said: HubMessage): readonly News[] | null => {
  const { mark, desk } = said;
  if (isWorkingNote(fromHub(said)) || mark?.noticed || mark?.notice || mark?.reacts_to) return null;
  if (ASKS.has(kind) || desk?.item || desk?.directives || desk?.needsList?.length) return ["needs_you"];
  if (mark?.told) return mark.said ? [reportOf(mark.said)] : null;
  if (desk?.update?.roundup) return ["roundup"];
  if (desk?.update) {
    const lines = linesOf(desk.update);
    return lines.length ? lines : ["progress"];
  }
  if (desk?.decisions?.length) return ["routine"];
  return kind === "away" || kind === "update" ? ["progress"] : null;
};

/** The kind of update news of `kind` is. */
const toldOf = (kind: EventKind): Told => (kind === "problem" || kind === "stopped" ? "problems" : kind);

/** Whether news of `kinds` is said by an agent that says `spoken`: a
 *  roundup by one that says more than what needs you. */
export const heardBy = (spoken: Spoken | null, kinds: readonly News[] | null): boolean =>
  !!spoken && !!kinds && kinds.some((k) => (k === "roundup" ? spoken.said.some((t) => t !== "needs_you") : spoken.said.includes(toldOf(k))));

/** Whether `at` is in the night, 22:00 to 07:00, when an agent that stays
 *  quiet then says only what needs you. */
export const atNight = (at: Date): boolean => at.getHours() >= 22 || at.getHours() < 7;

/** Said in place of updates the hub couldn't write to be heard, or that
 *  waited too long: never their text, which is for reading. */
export const updateInChat = (name: string, count = 1): string =>
  count === 1 ? `${name} has an update for you. It's in the chat.` : `${name} has ${count} updates for you. They're in the chat.`;

/** What a test update says, for an agent with no words of its own yet. */
export const SAMPLE_UPDATE = "Pull request #42 merged → main\nCSV export keeps quoted commas · `src/export.ts`\nchecks ✓ 3/3";
