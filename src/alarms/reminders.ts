import { hubCall } from "../hub/client";
import type { HubRef } from "../hub/net";
import {
  knownAlarm,
  MAX_SNOOZES,
  minutesLabel,
  POSITION_LABEL,
  POSITIONS,
  SIZE_LABEL,
  SIZES,
  soundLabel,
  SOUNDS,
  TONE_LABEL,
  TONES,
  type AgentAlarm,
  type AlarmSettings,
  type DeskAlarm,
} from "./alarm";

// A person's reminders with an agent, as the reminder form makes, edits and
// deletes them on the agent's hub (`/api/agents/{id}/reminders`): what it
// says, when it goes off and how it repeats, and how it rings where it
// changes its agent's own settings.

export type RepeatKind = "once" | "daily" | "weekdays" | "weekly" | "after_job";

export const REPEATS: readonly [RepeatKind, string][] = [
  ["once", "Once"],
  ["daily", "Daily"],
  ["weekdays", "Weekdays"],
  ["weekly", "Weekly"],
  ["after_job", "When a job finishes"],
];

export const EARLY: readonly [number, string][] = [
  [0, "On time"],
  [5, "5 minutes before"],
  [15, "15 minutes before"],
];

/** A reminder's terms, as the hub keeps them. */
export interface PlanWire {
  /** On the person's clock: `2026-12-16T17:30:00`. */
  starts: string;
  timezone: string;
  early_minutes: number;
  repeat: { kind: Exclude<RepeatKind, "after_job"> } | { kind: "after_job"; job: string };
}

/** A reminder as the hub lists it. */
export interface ReminderWire {
  id: string;
  name: string;
  /** Its title, then its note on the lines after. */
  message: string | null;
  enabled: boolean;
  next_run: string | null;
  /** Absent on one made in conversation, which has no terms to show. */
  reminder?: PlanWire | null;
  alarm?: Omit<DeskAlarm, "name"> | null;
  /** Where it goes off: `desk` on Desk; none (Slack) or another surface
   *  on one made elsewhere. */
  deliver_to?: { surface: string } | null;
}

/** A scheduled job a reminder may follow. */
export interface JobChoice {
  id: string;
  name: string;
}

/** The form as it is being filled in. */
export interface Draft {
  title: string;
  note: string;
  /** `YYYY-MM-DD` and `HH:MM`, on this computer's clock. */
  date: string;
  time: string;
  early: number;
  repeat: RepeatKind;
  /** The job it follows, when it follows one. */
  job: string;
  /** What this reminder changes of its agent's settings, alone. */
  own: AgentAlarm;
  /** What the agent says when it is said aloud, in place of the reminder. */
  words: string;
}

/** A setting the form shows the agent's value of, and lets one reminder change. */
export interface Row<K extends keyof AlarmSettings = keyof AlarmSettings> {
  key: K;
  label: string;
  /** Its choices, each worded of the agent `name`. */
  options: (name: string) => readonly [AlarmSettings[K], string][];
}

const row = <K extends keyof AlarmSettings>(key: K, label: string, options: (name: string) => readonly [AlarmSettings[K], string][]): Row<K> => ({ key, label, options });

const minutes = (all: readonly number[], once?: string) => () => all.map((m) => [m, m === 0 && once ? once : minutesLabel(m)] as [number, string]);

/** The settings each reminder may change for itself, as the form lists them. */
export const ROWS: readonly Row[] = [
  row("position", "Pops up", () => POSITIONS.map((p) => [p, POSITION_LABEL[p]])),
  row("size", "Size", () => SIZES.map((s) => [s, SIZE_LABEL[s]])),
  row("sound", "You hear", (name) => SOUNDS.map((s) => [s, soundLabel(s, name)])),
  row("tone", "Alarm sound", () => TONES.map((t) => [t, TONE_LABEL[t].name])),
  row("repeatMinutes", "Keeps ringing", minutes([1, 2, 5, 10, 0], "Once")),
  row("snoozeMinutes", "Snooze for", minutes([5, 10, 15, 30])),
  row("snoozes", "Snoozes allowed", () => Array.from({ length: Math.min(MAX_SNOOZES, 9) + 1 }, (_, n) => [n, String(n)] as [number, string])),
] as readonly Row[];

/** How `value` of `r` reads, of the agent `name`: its choice's words, or
 *  itself when it isn't one of them. */
export const valueLabel = (r: Row, value: AlarmSettings[keyof AlarmSettings], name: string): string =>
  r.options(name).find(([v]) => v === value)?.[1] ?? (typeof value === "number" && r.key !== "snoozes" ? minutesLabel(value) : String(value));

/** Whether `sound` says the reminder aloud. */
export const spokenAloud = (sound: AlarmSettings["sound"]): boolean => sound === "voice" || sound === "tone_then_voice";

const pad = (n: number) => String(n).padStart(2, "0");

/** `at`'s date and time on this computer's clock, as the form's fields hold them. */
const onClock = (at: Date): Pick<Draft, "date" | "time"> => ({
  date: `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`,
  time: `${pad(at.getHours())}:${pad(at.getMinutes())}`,
});

/** A new reminder, due at the top of the next hour. */
export const blankDraft = (now: Date): Draft => {
  const due = new Date(now);
  due.setMinutes(0, 0, 0);
  due.setHours(due.getHours() + 1);
  return {
    title: "",
    note: "",
    ...onClock(due),
    early: 0,
    repeat: "once",
    job: "",
    own: {},
    words: "",
  };
};

/** `r` in the form, from what the hub keeps of it; one with no terms (made
 *  in conversation) starts when it next goes off. */
export const draftOf = (r: ReminderWire, now: Date): Draft => {
  const [title = "", ...rest] = (r.message ?? r.name).split("\n");
  const alarm = r.alarm ?? {};
  // Its own words are kept as the words, not as a setting of its own.
  const { says, ...own } = knownAlarm({
    ...alarm,
    overFullScreen: alarm.over_full_screen,
    repeatMinutes: alarm.repeat_minutes,
    snoozeMinutes: alarm.snooze_minutes,
  });
  const plan = r.reminder;
  const when = plan ? { date: plan.starts.slice(0, 10), time: plan.starts.slice(11, 16) } : r.next_run ? onClock(new Date(r.next_run)) : blankDraft(now);
  return {
    title: title.trim(),
    note: rest.join("\n").trim(),
    date: when.date,
    time: when.time,
    early: plan?.early_minutes ?? 0,
    repeat: plan?.repeat.kind ?? "once",
    job: plan?.repeat.kind === "after_job" ? plan.repeat.job : "",
    own: says && says !== "words" ? { ...own, says } : own,
    words: alarm.say ?? "",
  };
};

/** What `own` changes, as the hub's `alarm` takes it: its words are what
 *  the voice says. */
export const hubAlarm = (own: AgentAlarm, words: string): Omit<DeskAlarm, "name"> => {
  const said = words.trim();
  const out: Omit<DeskAlarm, "name"> = {
    ring: own.ring,
    position: own.position,
    size: own.size,
    screen: own.screen,
    over_full_screen: own.overFullScreen,
    sound: own.sound,
    tone: own.tone,
    louder: own.louder,
    says: said ? "words" : own.says,
    say: said || undefined,
    repeat_minutes: own.repeatMinutes,
    snooze_minutes: own.snoozeMinutes,
    snoozes: own.snoozes,
  };
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined));
};

/** Why `d` can't be saved yet, if it can't. */
export const problemOf = (d: Draft, now: Date): string | null => {
  if (!d.title.trim()) return "Give it a title.";
  if (d.title.includes("\n")) return "The title is one line.";
  if (d.repeat === "after_job") return d.job ? null : "Pick the scheduled job it follows.";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.date) || !/^\d{2}:\d{2}$/.test(d.time)) return "Give it a start date and time.";
  if (d.repeat === "once" && new Date(`${d.date}T${d.time}:00`).getTime() - d.early * 60_000 <= now.getTime()) return "That time has passed: pick a time still to come.";
  return null;
};

/** `d` as the hub takes it, read on the clock of `timezone`. */
export const bodyOf = (d: Draft, timezone: string) => ({
  title: d.title.trim(),
  note: d.note.trim(),
  starts: `${d.date}T${d.time}:00`,
  timezone,
  early_minutes: d.repeat === "after_job" ? 0 : d.early,
  repeat: d.repeat === "after_job" ? { kind: d.repeat, job: d.job } : { kind: d.repeat },
  alarm: hubAlarm(d.own, d.words),
});

/** This computer's timezone. */
export const localZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

/** When `r` next goes off, in a few words; or what it waits on. */
export const whenLabel = (r: ReminderWire, jobs: readonly JobChoice[]): string => {
  const follows = r.reminder?.repeat.kind === "after_job" ? r.reminder.repeat.job : null;
  if (follows) return `When ${jobs.find((j) => j.id === follows)?.name ?? "a scheduled job"} finishes`;
  if (!r.enabled || !r.next_run) return "Done";
  const at = new Date(r.next_run);
  const repeat = REPEATS.find(([k]) => k === r.reminder?.repeat.kind)?.[1];
  const said = at.toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  return repeat && repeat !== "Once" ? `${said} · ${repeat}` : said;
};

const path = (agentId: string, id?: string) => `/api/agents/${encodeURIComponent(agentId)}/reminders${id ? `/${encodeURIComponent(id)}` : ""}`;

/** The person's reminders with the agent that go off on Desk: one made on
 *  Slack goes off there, and isn't Desk's to show. */
export const listReminders = async (hub: HubRef, agentId: string): Promise<ReminderWire[]> =>
  ((await hubCall<{ reminders?: ReminderWire[] }>(hub, "GET", path(agentId))).reminders ?? []).filter((r) => r.deliver_to?.surface === "desk");

export const createReminder = async (hub: HubRef, agentId: string, body: ReturnType<typeof bodyOf>): Promise<ReminderWire> =>
  (await hubCall<{ reminder: ReminderWire }>(hub, "POST", path(agentId), body)).reminder;

export const editReminder = async (hub: HubRef, agentId: string, id: string, body: ReturnType<typeof bodyOf>): Promise<ReminderWire> =>
  (await hubCall<{ reminder: ReminderWire }>(hub, "PUT", path(agentId, id), body)).reminder;

export const deleteReminder = (hub: HubRef, agentId: string, id: string): Promise<unknown> => hubCall(hub, "DELETE", path(agentId, id));

/** The scheduled jobs on `hub` a reminder may follow: none of them reminders. */
export const listJobs = async (hub: HubRef): Promise<JobChoice[]> =>
  ((await hubCall<{ jobs?: (JobChoice & { is_reminder?: boolean })[] }>(hub, "GET", "/api/schedules")).jobs ?? [])
    .filter((j) => !j.is_reminder)
    .map(({ id, name }) => ({ id, name }));
