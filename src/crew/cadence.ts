import { parse, stringify } from "smol-toml";
import type { DeskHub } from "../hub/client";
import { FEATURES } from "../chat/types";
import type { BossUpdates } from "../hub/types";

// How and when a boss tells you what happened: its `[oversight.updates]`
// cadence keys, as the hub reads them (unsaid, Balanced). Each kind of news
// comes right away, waits for the roundup, or is said only when you ask.

export type Route = "right_away" | "roundup" | "ask";
export type RoundupEvery = "30m" | "1h" | "2h" | "meals" | "never";
export type Decided = "important" | "important_right_away" | "all" | "ask";
export type PresetName = "as_it_happens" | "balanced" | "roundups_only" | "very_quiet";
export type Row = "needs_you" | "problems" | "finished" | "progress" | "routine" | "stopped";
export type WorkingNotes = "off" | "important" | "all";
/** What main shows of each update its work channels make. */
export type Pointers = "line" | "needs" | "off";
/** What comes of your words in main about one channel's work. */
export type Moves = "propose" | "auto" | "never";
/** What a hub that runs its boss as one conversation understands beyond
 *  the classic settings, as its updates API lists them. */
export type UpdatesOption = "needs_you_off" | "stopped" | "working_notes" | "very_quiet" | "channels" | "needs_you_roundup";

export interface Cadence {
  needs_you: Route;
  problems: Route;
  finished: Route;
  progress: Route;
  routine: Route;
  /** The boss itself stopped (failing, out of plan or budget), and back. */
  stopped: Route;
  roundup: RoundupEvery;
  /** "22:00" to "07:00"; null for none. */
  quiet: { from: string; until: string } | null;
  /** In the quiet hours, what needs you still comes at once. */
  quietNeedsYou: boolean;
  /** "08:30", when the morning roundup of what needs you comes; null for none. */
  needsYouRoundup: string | null;
  decisions: Decided;
  /** Which of its working notes the chat shows. */
  workingNotes: WorkingNotes;
  /** A channel of its own for each piece of work. */
  channels: "on" | "off";
  /** Null where the settings don't say, so no preset sets it. */
  pointers: Pointers | null;
  moves: Moves;
  /** How many channels take a turn at once. */
  maxParallel: number;
}

export const ROWS: readonly { key: Row; title: string; about: string }[] = [
  {
    key: "needs_you",
    title: "Needs you",
    about: "A question only you can answer, or a pause only you can lift",
  },
  {
    key: "problems",
    title: "Problems",
    about: "Stuck, failed, out of plan, or running low",
  },
  {
    key: "finished",
    title: "Finished",
    about: "Work merged, released or closed",
  },
  {
    key: "progress",
    title: "Progress",
    about: "A step done, a restart, work moving on",
  },
  {
    key: "routine",
    title: "Routine",
    about: "Nudges, checks, “left it alone”",
  },
  {
    key: "stopped",
    title: "Boss stopped",
    about: "It is failing, out of plan or budget, and when it’s back",
  },
];

export const ROUTES: readonly { key: Route; title: string }[] = [
  { key: "right_away", title: "Right away" },
  { key: "roundup", title: "In the roundup" },
  { key: "ask", title: "Only if I ask" },
];

export const EVERY: readonly { key: RoundupEvery; title: string }[] = [
  { key: "30m", title: "Every 30 min" },
  { key: "1h", title: "Hourly" },
  { key: "2h", title: "Every 2 h" },
  { key: "meals", title: "At 9:00, 12:30 and 17:30" },
  { key: "never", title: "Never" },
];

export const DECIDED: readonly { key: Decided; title: string }[] = [
  { key: "important", title: "The important ones, in each roundup" },
  { key: "important_right_away", title: "The important ones, right away" },
  { key: "all", title: "Every decision, in each roundup" },
  { key: "ask", title: "Only when I ask" },
];

export const PRESETS: readonly { key: PresetName; title: string; about: string }[] = [
  { key: "as_it_happens", title: "As it happens", about: "Everything at once" },
  { key: "balanced", title: "Balanced", about: "Urgent now, the rest in roundups" },
  { key: "roundups_only", title: "Roundups only", about: "Only what needs you between roundups" },
  { key: "very_quiet", title: "Very quiet", about: "Nothing interrupts" },
];

export const WORKING_NOTES: readonly { key: WorkingNotes; title: string; about: string }[] = [
  { key: "all", title: "All", about: "Every note, as it works." },
  { key: "important", title: "Important only", about: "A failure, a question, a request, a limit, or a turn where it acted." },
  { key: "off", title: "Off", about: "None in the chat. The roundup sums them up." },
];

export const POINTERS: readonly { key: Pointers; title: string }[] = [
  { key: "line", title: "One line" },
  { key: "needs", title: "Only what needs you" },
  { key: "off", title: "Nothing" },
];

export const MOVES: readonly { key: Moves; title: string; about: string }[] = [
  { key: "propose", title: "Offer to move it", about: "One click moves it to the work’s channel." },
  { key: "auto", title: "Move it for me", about: "Desk moves it and leaves a line in main." },
  { key: "never", title: "Leave it in main", about: "Desk answers where you wrote." },
];

const ON_OFF = [{ key: "on" }, { key: "off" }] as const;

/** The most channels that may take a turn at once, as the hub takes it. */
export const MOST_PARALLEL = 8;

/** How many channels may work at once, as offered: `kept` among them,
 *  whatever it is. */
export const parallelOffered = (kept: number): number[] => [...new Set([1, 2, 3, 5, MOST_PARALLEL, kept])].sort((a, b) => a - b);

/** What each preset sets: the six rows, the roundup, the working notes
 *  and what main shows of its channels' updates. */
const ROW_SETS: Record<PresetName, { rows: Record<Row, Route>; roundup: RoundupEvery; workingNotes: WorkingNotes; pointers: Pointers }> = {
  as_it_happens: {
    rows: { needs_you: "right_away", problems: "right_away", finished: "right_away", progress: "right_away", routine: "ask", stopped: "right_away" },
    roundup: "never",
    workingNotes: "important",
    pointers: "line",
  },
  balanced: {
    rows: { needs_you: "right_away", problems: "right_away", finished: "roundup", progress: "roundup", routine: "ask", stopped: "right_away" },
    roundup: "1h",
    workingNotes: "important",
    pointers: "line",
  },
  roundups_only: {
    rows: { needs_you: "right_away", problems: "roundup", finished: "roundup", progress: "roundup", routine: "ask", stopped: "right_away" },
    roundup: "1h",
    workingNotes: "important",
    pointers: "line",
  },
  very_quiet: {
    rows: { needs_you: "roundup", problems: "roundup", finished: "roundup", progress: "ask", routine: "ask", stopped: "roundup" },
    roundup: "2h",
    workingNotes: "off",
    pointers: "needs",
  },
};

/** What the settings offer, by what the hub understands (`options`; none
 *  for a classic boss): the rows, the presets, needs-you Off, and the
 *  working notes. */
export const offeredBy = (options: readonly string[]) => {
  const has = (o: UpdatesOption) => options.includes(o);
  return {
    rows: ROWS.filter((r) => r.key !== "stopped" || has("stopped")),
    presets: PRESETS.filter((p) => p.key !== "very_quiet" || has("very_quiet")),
    needsYouOff: has("needs_you_off"),
    workingNotes: has("working_notes"),
    channels: has("channels"),
    needsYouRoundup: has("needs_you_roundup"),
  };
};
export type Offered = ReturnType<typeof offeredBy>;

/** When the morning roundup of what needs you comes, unless you say. */
export const NEEDS_ROUNDUP_AT = "08:30";

export const BALANCED: Cadence = {
  needs_you: "right_away",
  problems: "right_away",
  finished: "roundup",
  progress: "roundup",
  routine: "ask",
  stopped: "right_away",
  roundup: "1h",
  quiet: { from: "22:00", until: "07:00" },
  quietNeedsYou: true,
  needsYouRoundup: NEEDS_ROUNDUP_AT,
  decisions: "important",
  workingNotes: "important",
  channels: "on",
  pointers: null,
  moves: "propose",
  maxParallel: 3,
};

/** `c` with preset `p`'s six rows, roundup, working notes and pointers
 *  (where `c` says them); the rest as it was. */
export const withPreset = (c: Cadence, p: PresetName): Cadence => {
  const { rows, roundup, workingNotes, pointers } = ROW_SETS[p];
  return { ...c, ...rows, roundup, workingNotes, pointers: c.pointers === null ? null : pointers };
};

/** The preset `c`'s rows, roundup and working notes are, as its hub names
 *  it: what main shows of its channels is set by one, never told by it.
 *  Null: Custom. */
export const presetOf = (c: Cadence): PresetName | null =>
  PRESETS.find(({ key }) => {
    const { rows, roundup, workingNotes } = ROW_SETS[key];
    return ROWS.every((r) => c[r.key] === rows[r.key]) && c.roundup === roundup && c.workingNotes === workingNotes;
  })?.key ?? null;

/** A change to a boss's update settings: a preset, or some of them. */
export type CadenceChange = { preset: PresetName } | { set: Partial<Cadence> };

/** `c` changed by `change`. */
export const changed = (c: Cadence, change: CadenceChange): Cadence => ("preset" in change ? withPreset(c, change.preset) : { ...c, ...change.set });

type Doc = Record<string, unknown>;
const table = (v: unknown): Doc => (v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Date) ? (v as Doc) : {});

/** "7:00" or "07:00" as "07:00", as the hub reads a time; null if it isn't one. */
const clockOf = (x: string): string | null => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(x.trim());
  if (!m) return null;
  const [h, min] = [Number(m[1]), Number(m[2])];
  return h <= 23 && min <= 59 ? `${String(h).padStart(2, "0")}:${m[2]}` : null;
};

const ROW_NAME: Record<Row, string> = {
  needs_you: "what needs you",
  problems: "problems",
  finished: "finished work",
  progress: "progress",
  routine: "routine things",
  stopped: "the boss stopping",
};

/** The cadence an agent's config says (Balanced where it says nothing), and
 *  what the hub would refuse in it, in the hub's words. A refused file
 *  oversees nothing at all: the cadence is then Balanced only as the base
 *  Desk writes afresh from. */
export const readCadence = (source: string): { cadence: Cadence; problem: string | null } => {
  try {
    const doc = (source.trim() ? parse(source) : {}) as Doc;
    const read = readUpdates(table(table(doc.oversight).updates));
    // Refused: the base Desk writes afresh from.
    return read.problem ? { ...read, cadence: BALANCED } : read;
  } catch {
    return { cadence: BALANCED, problem: "Their settings file has a mistake in it." };
  }
};

/** The cadence `[oversight.updates]` keys `u` say (Balanced's where they
 *  say nothing, or what it can't read), as a config has them or the hub's
 *  updates API answers them, and what the hub would refuse in them, in its
 *  words. Read as the hub reads them: values trimmed, an hour of one digit
 *  or two. */
export const readUpdates = (u: Readonly<Record<string, unknown>>): { cadence: Cadence; problem: string | null } => {
  const d = BALANCED;
  const text = (v: unknown): string | null => (typeof v === "string" ? v.trim() : null);
  const problems: string[] = [];
  const route = (row: Row): Route => {
    if (!(row in u)) return d[row];
    const v = text(u[row]);
    if (v === "right_away" || v === "roundup" || v === "ask") return v;
    problems.push(`When you hear of ${ROW_NAME[row]} must be right away, in the roundup, or only if you ask.`);
    return d[row];
  };
  const one = <T extends string>(key: string, keys: readonly { key: T }[], fallback: T, wrong: string): T => {
    if (!(key in u)) return fallback;
    const v = text(u[key]);
    const hit = keys.find((k) => k.key === v);
    if (!hit) problems.push(wrong);
    return hit?.key ?? fallback;
  };
  const quiet = (): Cadence["quiet"] => {
    if (!("quiet_hours" in u)) return d.quiet;
    const q = text(u.quiet_hours);
    if (q === "") return null;
    const [from, until, ...rest] = (q ?? "").split("-");
    const f = from !== undefined ? clockOf(from) : null;
    const t = until !== undefined ? clockOf(until) : null;
    if (f && t && f !== t && !rest.length) return { from: f, until: t };
    problems.push("The quiet hours must look like 22:00-07:00, or be empty for none.");
    return d.quiet;
  };
  const cadence: Cadence = {
    needs_you: route("needs_you"),
    problems: route("problems"),
    finished: route("finished"),
    progress: route("progress"),
    routine: route("routine"),
    stopped: route("stopped"),
    roundup: one(
      "roundup",
      EVERY,
      d.roundup,
      "How often the roundup comes must be every 30 minutes, every hour, every 2 hours, morning, lunch and end of day, or never.",
    ),
    quiet: quiet(),
    quietNeedsYou: (() => {
      if (!("quiet_needs_you" in u)) return d.quietNeedsYou;
      if (typeof u.quiet_needs_you === "boolean") return u.quiet_needs_you;
      problems.push("Whether telling you at once in the quiet hours when something needs you is on or off must be true or false.");
      return d.quietNeedsYou;
    })(),
    needsYouRoundup: (() => {
      if (!("needs_you_roundup" in u)) return d.needsYouRoundup;
      const t = text(u.needs_you_roundup);
      if (t === "") return null;
      const at = t === null ? null : clockOf(t);
      if (!at) problems.push("The morning roundup of what needs you must be a time like 08:30, or empty for none.");
      return at ?? d.needsYouRoundup;
    })(),
    decisions: one(
      "decisions",
      DECIDED,
      d.decisions,
      "Which of its decisions you hear of must be the important ones in the roundup, the important ones right away, every one in the roundup, or only when you ask.",
    ),
    workingNotes: one("working_notes", WORKING_NOTES, d.workingNotes, "Which of its working notes you see must be none, the important ones, or all."),
    channels: one("channels", ON_OFF, d.channels, "Work channels must be on or off."),
    pointers:
      "pointers" in u
        ? one("pointers", POINTERS, "line", "What main shows of its channels must be a line for each update, only what needs you, or nothing.")
        : d.pointers,
    moves: one(
      "move",
      MOVES,
      d.moves,
      "What happens to your words in main about a channel's work must be an offer to move them, moving them, or never.",
    ),
    maxParallel: (() => {
      if (!("max_parallel" in u)) return d.maxParallel;
      const n = u.max_parallel;
      if (Number.isInteger(n) && (n as number) >= 1 && (n as number) <= MOST_PARALLEL) return n as number;
      problems.push(`How many channels work at once must be a whole number from 1 to ${MOST_PARALLEL}.`);
      return d.maxParallel;
    })(),
  };
  return { cadence, problem: problems[0] ?? problemOf(cadence) };
};

/** Whether a conversation boss opens a channel for each piece of work, as
 *  its hub (with `features`) answers `updates`: never where that hub
 *  doesn't offer the switch, isn't known yet, or doesn't say. */
export const channelsOn = (updates: BossUpdates | null | undefined, features: ReadonlySet<string> | null | undefined): boolean =>
  !!features?.has(FEATURES.workChannels) &&
  Array.isArray(updates?.options) &&
  offeredBy(updates.options).channels &&
  typeof updates.settings?.channels === "string" &&
  updates.settings.channels.trim() === "on";

/** Which of a conversation boss's working notes its chat shows you, as
 *  its hub answers `updates`; null (all of them) where that hub doesn't
 *  offer the choice, isn't known yet, or answers what Desk can't read. */
export const workingNotesOf = (updates: BossUpdates | null | undefined): WorkingNotes | null =>
  Array.isArray(updates?.options) && offeredBy(updates.options).workingNotes ? readUpdates(updates.settings ?? {}).cadence.workingNotes : null;

/** Whether news of `row` interrupts you now by a conversation boss's
 *  `updates`, as its hub's gate puts it: it comes right away, and to Desk.
 *  In the quiet hours what would come right away waits, but for what needs
 *  you when they let it through; with no roundups, what would wait for one
 *  comes right away out of them. */
export const comesNow = (updates: BossUpdates, row: Row): boolean => {
  const settings = updates.settings ?? {};
  const { cadence } = readUpdates(settings);
  const quiet = updates.quietNow && !(row === "needs_you" && cadence.quietNeedsYou);
  const route = cadence[row];
  const toDesk = !Array.isArray(settings.also_to) || settings.also_to.includes("desk");
  return !quiet && toDesk && (route === "right_away" || (route === "roundup" && cadence.roundup === "never"));
};

/** The cadence the config says, or Balanced (the base to write from) where
 *  the hub would refuse it. */
export const cadenceOf = (source: string): Cadence => readCadence(source).cadence;

/** What is wrong with `c` as the hub would say it; null when nothing is. */
export const problemOf = (c: Cadence): string | null => {
  if (c.roundup !== "never") return null;
  const waiting = ROWS.filter((r) => c[r.key] === "roundup").map((r) => ROW_NAME[r.key]);
  if (!waiting.length) return null;
  return `With no roundups, ${waiting.join(" and ")} would never be told: send ${waiting.length === 1 ? "it" : "them"} right away or only if you ask, or choose how often the roundup comes.`;
};

const quietSaid = (q: Cadence["quiet"]): string => (q ? `${q.from}-${q.until}` : "");

/** `[oversight.updates]`'s key for each of a cadence's fields. */
const KEY_OF: Record<keyof Cadence, string> = {
  needs_you: "needs_you",
  problems: "problems",
  finished: "finished",
  progress: "progress",
  routine: "routine",
  stopped: "stopped",
  roundup: "roundup",
  quiet: "quiet_hours",
  quietNeedsYou: "quiet_needs_you",
  needsYouRoundup: "needs_you_roundup",
  decisions: "decisions",
  workingNotes: "working_notes",
  channels: "channels",
  pointers: "pointers",
  moves: "move",
  maxParallel: "max_parallel",
};

/** `change` as the hub's updates API takes it: its preset, or the keys it
 *  sets and nothing else (none it doesn't say). */
export const wireOf = (change: CadenceChange): Record<string, unknown> =>
  "preset" in change
    ? { preset: change.preset }
    : Object.fromEntries(
        (Object.entries(change.set) as [keyof Cadence, unknown][])
          .filter(([k, v]) => k === "quiet" || k === "needsYouRoundup" || v !== null)
          .map(([k, v]) => [KEY_OF[k], k === "quiet" ? quietSaid(v as Cadence["quiet"]) : k === "needsYouRoundup" ? (v ?? "") : v]),
      );

/** The keys every hub reads: the rest (the boss stopping, its working
 *  notes) would make an older one refuse the file. */
const CLASSIC_KEYS = [
  "needs_you",
  "problems",
  "finished",
  "progress",
  "routine",
  "roundup",
  "quiet",
  "quietNeedsYou",
  "decisions",
] as const satisfies readonly (keyof Cadence)[];

/** The config with `c` as its cadence keys; everything else as it was. */
export const withCadence = (source: string, c: Cadence): string => {
  const doc = (source.trim() ? parse(source) : {}) as Doc;
  const oversight = table(doc.oversight);
  const set: Partial<Cadence> = Object.fromEntries(CLASSIC_KEYS.map((k) => [k, c[k]]));
  doc.oversight = { ...oversight, updates: { ...table(oversight.updates), ...wireOf({ set }) } };
  return stringify(doc) + "\n";
};

/** Writes `change` of the agent's cadence into its config as it is now (read
 *  fresh, so nothing else is lost); answers with the config written. */
export async function setAgentCadence(hub: DeskHub, id: string, change: (c: Cadence) => Cadence): Promise<string> {
  const source = await hub.agentConfig(id);
  try {
    if (source.trim()) parse(source);
  } catch {
    throw new Error("Their settings file has a mistake in it, so Desk won’t change it.");
  }
  const next = change(cadenceOf(source));
  const problem = problemOf(next);
  if (problem) throw new Error(problem);
  const toml = withCadence(source, next);
  await hub.saveAgentConfig(id, toml);
  return toml;
}

const EVERY_SAID: Record<RoundupEvery, string> = {
  "30m": "Every 30 minutes",
  "1h": "Every hour",
  "2h": "Every 2 hours",
  meals: "At morning, lunch and end of day",
  never: "No roundups",
};

const ROW_SAID: Record<Row, string> = {
  needs_you: "anything that needs you",
  problems: "problems",
  finished: "finished work",
  progress: "progress",
  routine: "routine nudges and checks",
  stopped: "the boss stopping",
};

const NOTES_SAID: Record<WorkingNotes, string> = {
  off: "off",
  important: "important only",
  all: "all of them",
};

const EVERY_SHORT: Record<RoundupEvery, string> = {
  "30m": "Roundups every 30 min",
  "1h": "Roundups every hour",
  "2h": "Roundups every 2 h",
  meals: "Roundups morning, lunch and end of day",
  never: "No roundups",
};

/** How it reports, in one line: "Roundups every 2 h · working notes:
 *  important only". */
export const reportsOf = (c: Cadence, offered: Offered): string =>
  [EVERY_SHORT[c.roundup], offered.workingNotes ? `working notes: ${NOTES_SAID[c.workingNotes]}` : null].filter(Boolean).join(" · ");

const list = (xs: string[]): string => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);

/** The card's summary of what `offered` offers: a label and what it
 *  covers, each line. */
export const summaryOf = (c: Cadence, offered: Offered = offeredBy([])): { label: string; text: string }[] => {
  const of = (r: Route) => offered.rows.filter((x) => c[x.key] === r).map((x) => ROW_SAID[x.key]);
  const out: { label: string; text: string }[] = [];
  const now = of("right_away");
  if (now.length) out.push({ label: "Right away:", text: list(now) });
  const later = of("roundup");
  if (c.roundup === "never") out.push({ label: "No roundups", text: "" });
  else if (later.length) out.push({ label: `${EVERY_SAID[c.roundup]}:`, text: list(later) });
  else
    out.push({
      label: `Roundups ${EVERY_SAID[c.roundup].toLowerCase()}`,
      text: "",
    });
  out.push({
    label: "Decided without you:",
    text: {
      important: "the important ones, in the roundup",
      important_right_away: "the important ones, right away",
      all: "every one, in the roundup",
      ask: "only when you ask",
    }[c.decisions],
  });
  const ask = of("ask");
  if (ask.length) out.push({ label: "Only if you ask:", text: list(ask) });
  if (offered.workingNotes) out.push({ label: "Working notes:", text: NOTES_SAID[c.workingNotes] });
  if (offered.needsYouRoundup)
    out.push(c.needsYouRoundup ? { label: "Morning roundup of what needs you:", text: c.needsYouRoundup } : { label: "No morning roundup of what needs you", text: "" });
  if (c.quiet)
    out.push({
      label: `Quiet ${c.quiet.from}–${c.quiet.until}:`,
      text: c.quietNeedsYou ? "held for the morning, except what needs you" : "everything held for the morning",
    });
  return out;
};
