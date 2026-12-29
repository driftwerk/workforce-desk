import type { DeliveryKind, DeskNotification, NoticeOpen } from "../chat/types";
import type { NeedKind } from "../needs/api";
import { needKindOf } from "../needs/words";
import { firstLine } from "../ui/plain";
import type { MessageAt, Place } from "../unread/places";
import { speakable } from "../voice/speakable";

// A reminder's or a scheduled job's firing, as it rings on Desk: Desk's
// own way, each agent's own over it (Settings, by agent), and whatever the
// reminder or job sets over that (the hub's `workforce_core::alarm`). An
// agent's notification rings the same way, but sounds once and has no
// snooze.

export const POSITIONS = ["center", "top_left", "top", "top_right", "bottom_left", "bottom", "bottom_right"] as const;
export type AlarmPosition = (typeof POSITIONS)[number];

export const SIZES = ["compact", "regular", "large"] as const;
export type AlarmSize = (typeof SIZES)[number];

export const SCREENS = ["active", "desk", "every"] as const;
export type AlarmScreen = (typeof SCREENS)[number];

export const SOUNDS = ["tone", "tone_then_voice", "voice", "silent"] as const;
export type AlarmSound = (typeof SOUNDS)[number];

export const TONES = ["bell", "chime", "pulse", "marimba", "tide", "klaxon"] as const;
export type AlarmTone = (typeof TONES)[number];

export const SAYS = ["title_and_note", "title", "words"] as const;
export type AlarmSays = (typeof SAYS)[number];

/** Tones Desk no longer has, as the nearest it does. */
const TONE_WAS: Readonly<Record<string, AlarmTone>> = { beacon: "klaxon", digital: "pulse" };

export const POSITION_LABEL: Record<AlarmPosition, string> = {
  center: "Middle",
  top_left: "Top left",
  top: "Top",
  top_right: "Top right",
  bottom_left: "Bottom left",
  bottom: "Bottom",
  bottom_right: "Bottom right",
};

export const SIZE_LABEL: Record<AlarmSize, string> = { compact: "Compact", regular: "Regular", large: "Large" };

export const SCREEN_LABEL: Record<AlarmScreen, string> = {
  active: "The screen I’m using",
  desk: "The screen Desk is on",
  every: "Every screen",
};

/** What you hear, said of the agent `name`. */
export const soundLabel = (sound: AlarmSound, name: string): string =>
  ({ tone: "Alarm only", tone_then_voice: `Alarm, then ${name} says it`, voice: `${name} says it`, silent: "Silent" })[sound];

export const TONE_LABEL: Record<AlarmTone, { name: string; about: string }> = {
  bell: { name: "Harbour bell", about: "Two soft strikes" },
  chime: { name: "Chime", about: "Rising three notes" },
  pulse: { name: "Pulse", about: "Gentle beeps" },
  marimba: { name: "Marimba", about: "Warm and wooden" },
  tide: { name: "Tide", about: "Slow swell" },
  klaxon: { name: "Klaxon", about: "Hard to ignore" },
};

export const SAYS_LABEL: Record<AlarmSays, string> = {
  title_and_note: "The reminder’s title and note",
  title: "Just the title",
  words: "Words written on each reminder",
};

/** The most each number may be, as the hub holds a job's own to. */
export const MAX_REPEAT_MINUTES = 60;
export const MAX_SNOOZE_MINUTES = 24 * 60;
export const MAX_SNOOZES = 20;

/** How an alarm rings. */
export interface AlarmSettings {
  ring: boolean;
  position: AlarmPosition;
  size: AlarmSize;
  screen: AlarmScreen;
  overFullScreen: boolean;
  sound: AlarmSound;
  tone: AlarmTone;
  louder: boolean;
  says: AlarmSays;
  repeatMinutes: number;
  snoozeMinutes: number;
  snoozes: number;
}

/** How an alarm rings where neither its agent nor it says. */
export const BUILT_IN: AlarmSettings = {
  ring: true,
  position: "top_right",
  size: "regular",
  screen: "desk",
  overFullScreen: false,
  sound: "tone",
  tone: "chime",
  louder: false,
  says: "title",
  repeatMinutes: 1,
  snoozeMinutes: 5,
  snoozes: 3,
};

/** An agent's own way, as settings keep it by agent key: whatever it
 *  leaves out is Desk's own. */
export type AgentAlarm = Partial<AlarmSettings>;

/** A firing's alarm, as the hub marks it: the job's name and whatever it
 *  sets in place of its agent's. */
export interface DeskAlarm {
  name: string;
  ring?: boolean;
  position?: string;
  size?: string;
  screen?: string;
  over_full_screen?: boolean;
  sound?: string;
  tone?: string;
  louder?: boolean;
  says?: string;
  say?: string;
  repeat_minutes?: number;
  snooze_minutes?: number;
  snoozes?: number;
  /** A reminder's row in its person's History on the hub that fired it. */
  notice?: string;
}

/** A row of your History on a hub: what you do with what it pops up is
 *  told there. */
export interface HistoryRow {
  hubId: string;
  id: string;
}

/** How a ringing alarm shows and sounds. */
type Shown = Omit<AlarmSettings, "ring" | "says">;

/** A notification ringing: its row in its hub's ledger, the message it is
 *  in its conversation, where Open goes, whether it matters, and when it
 *  was sent (ms). */
export interface RingingNotice {
  hubId: string;
  agentId: string;
  id: string;
  messageId: string;
  open?: NoticeOpen;
  important: boolean;
  sentAt: number;
  /** The item of your Needs you list it pops up, and what kind it is. */
  needs?: string;
  needsKind?: NeedKind;
}

/** A reminder, job or notification ringing, Desk's own word of what waits
 *  on you somewhere (`heads_up`), or several of them together: what it
 *  says, where and how, and how many times it has been snoozed. */
export interface Ringing extends Shown {
  /** The firing's own key (`hub/agent/message`). */
  id: string;
  kind: "reminder" | "job" | "notification" | "heads_up" | "together";
  /** A notification's own, which only it has. */
  notice?: RingingNotice;
  /** Where a heads-up's Open goes: its place, at its message. */
  place?: Place;
  /** The key of the agent a heads-up of a room is of. */
  by?: string;
  message?: MessageAt;
  /** A heads-up of something that waits on you, not only news. */
  asks?: boolean;
  /** What pops up as one: those that came close together, or what came
   *  while Desk was away (`away`), each opening its own. */
  together?: { away: boolean; parts: Ringing[] };
  /** Who it's from, by name. */
  agent: string;
  /** Their hub, by name, where it isn't plain which (`hubShown`). */
  hub?: string;
  /** A reminder's row in your History, told what you do with it. */
  historyRow?: HistoryRow;
  /** The agent's key, whose voice says it. */
  agentKey: string;
  name: string;
  text: string;
  /** What the voice says, worded to be heard. */
  say: string;
  snoozed: number;
  /** When it began ringing this time (ms). */
  at: number;
  /** One rung to try the agent's settings: its snooze lasts seconds. */
  trial?: boolean;
  /** How many more wait behind it, as it is shown (`frontOf`). */
  more?: number;
}

/** The row of your History pop-up `r` is: a notification's, or a
 *  reminder's its hub kept; never a trial's. */
export const rowOf = (r: Ringing): HistoryRow | undefined => (r.trial ? undefined : (r.notice ?? r.historyRow));

const oneOf = <T extends string>(all: readonly T[], v: unknown): T | undefined => all.find((x) => x === v);

const toneOf = (v: unknown): AlarmTone | undefined => oneOf(TONES, v) ?? (typeof v === "string" ? TONE_WAS[v] : undefined);

const flag = (v: unknown): boolean | undefined => (typeof v === "boolean" ? v : undefined);

const within = (v: unknown, least: number, most: number): number | undefined =>
  typeof v === "number" && Number.isInteger(v) && v >= least && v <= most ? v : undefined;

/** What of `saved` (an agent's own, or a job's) this Desk can ring, the
 *  rest left out. */
export const knownAlarm = (saved: Readonly<Record<string, unknown>> | null | undefined): AgentAlarm => {
  const known: AgentAlarm = {
    ring: flag(saved?.ring),
    position: oneOf(POSITIONS, saved?.position),
    size: oneOf(SIZES, saved?.size),
    screen: oneOf(SCREENS, saved?.screen),
    overFullScreen: flag(saved?.overFullScreen),
    sound: oneOf(SOUNDS, saved?.sound),
    tone: toneOf(saved?.tone),
    louder: flag(saved?.louder),
    says: oneOf(SAYS, saved?.says),
    repeatMinutes: within(saved?.repeatMinutes, 0, MAX_REPEAT_MINUTES),
    snoozeMinutes: within(saved?.snoozeMinutes, 1, MAX_SNOOZE_MINUTES),
    snoozes: within(saved?.snoozes, 0, MAX_SNOOZES),
  };
  return Object.fromEntries(Object.entries(known).filter(([, v]) => v !== undefined));
};

/** What each agent keeps as saved, by `known`, each one's unknown
 *  settings left out and an agent that keeps none forgotten. */
const knownByAgent =
  <T extends object>(known: (saved: Readonly<Record<string, unknown>>) => T) =>
  (saved: Readonly<Record<string, Record<string, unknown>>> | undefined): Record<string, T> =>
    Object.fromEntries(
      Object.entries(saved ?? {})
        .map(([key, own]) => [key, known(own)] as const)
        .filter(([, own]) => Object.keys(own).length > 0),
    );

/** The agents' own ways as saved. */
export const knownAgentAlarms = knownByAgent(knownAlarm);

/** What you hear of a notification, which sounds once. */
export const NOTICE_SOUNDS = ["silent", "tone", "voice"] as const satisfies readonly AlarmSound[];

/** How an agent's notifications pop up and sound on this computer, as
 *  settings keep it by agent key: whatever it leaves out is Desk's own. */
export type AgentNotice = Partial<Pick<AlarmSettings, "ring" | "position" | "size" | "screen" | "overFullScreen" | "tone">> & {
  sound?: (typeof NOTICE_SOUNDS)[number];
};

/** What of `saved` (an agent's own notification way) this Desk can show,
 *  the rest left out. */
export const knownNotice = (saved: Readonly<Record<string, unknown>> | null | undefined): AgentNotice => {
  const { ring, position, size, screen, overFullScreen, tone } = knownAlarm(saved);
  const known: AgentNotice = { ring, position, size, screen, overFullScreen, sound: oneOf(NOTICE_SOUNDS, saved?.sound), tone };
  return Object.fromEntries(Object.entries(known).filter(([, v]) => v !== undefined));
};

/** The agents' own notification ways as saved. */
export const knownAgentNotices = knownByAgent(knownNotice);

/** A job's own way, as the hub marks its firing, in Desk's words: its own
 *  words are what the voice says unless it says otherwise. */
const ofJob = (alarm: DeskAlarm): AgentAlarm =>
  knownAlarm({
    ...alarm,
    overFullScreen: alarm.over_full_screen,
    says: alarm.says ?? (alarm.say?.trim() ? "words" : undefined),
    repeatMinutes: alarm.repeat_minutes,
    snoozeMinutes: alarm.snooze_minutes,
  });

/** How an alarm rings: Desk's own way, under each layer after it. */
export const settle = (...layers: AgentAlarm[]): AlarmSettings => Object.assign({ ...BUILT_IN }, ...layers);

const REMINDER_OPENING = /^\u{1f514}\s*Reminder:\s*/u;

/** What an alarm is called: a reminder's first line, without the bell its
 *  heading says already, or a job's or notification's name. */
export const titleOf = (r: Pick<Ringing, "kind" | "name" | "text">): string =>
  r.kind === "reminder" ? firstLine(r.text.replace(REMINDER_OPENING, "")) : r.name;

/** What more it says: a reminder's lines after its first, what a job
 *  answered, or a notification's body. */
export const noteOf = (r: Pick<Ringing, "kind" | "text">): string =>
  r.kind === "reminder" ? r.text.split("\n").slice(1).join("\n").trim() : r.text.trim();

/** What the voice says, as `says` asks, by voice mode's rules (no code,
 *  markup or links read out). */
export const spoken = (says: AlarmSays, title: string, note: string, words?: string): string => {
  const said = says === "words" && words?.trim() ? words.trim() : says === "title_and_note" && note ? `${title}. ${firstLine(note)}` : title;
  return speakable(said);
};

/** A firing of `kind` that the hub marked `alarm`, delivered by the agent
 *  `agentKey` (called `agent`, on `hub`) saying `text`, kept in your
 *  History as `historyRow` when it is a reminder: ringing as the agent's
 *  own way (`agentAlarms`) and the job's set, from `now`. Null when it
 *  doesn't ring. */
export const ringing = (
  agentAlarms: Readonly<Record<string, AgentAlarm>>,
  firing: { id: string; kind: DeliveryKind | undefined; agent: string; hub?: string; agentKey: string; text: string; alarm: DeskAlarm; historyRow?: HistoryRow },
  now: number,
): Ringing | null => {
  const { kind, alarm } = firing;
  if (kind !== "reminder" && kind !== "job") return null;
  const { ring, says, ...shown } = settle(agentAlarms[firing.agentKey] ?? {}, ofJob(alarm));
  if (!ring) return null;
  const named = { kind, name: alarm.name, text: firing.text };
  return {
    ...shown,
    id: firing.id,
    kind,
    agent: firing.agent,
    ...(firing.hub ? { hub: firing.hub } : {}),
    ...(firing.historyRow ? { historyRow: firing.historyRow } : {}),
    agentKey: firing.agentKey,
    name: alarm.name,
    text: firing.text,
    say: spoken(says, titleOf(named), noteOf(named), alarm.say),
    snoozed: 0,
    at: now,
  };
};

/** How a notification rings over its agent's way: it sounds once, softly
 *  never, with no snooze, and the voice says its title. */
const ONCE: AgentAlarm = { repeatMinutes: 0, louder: false, snoozes: 0, says: "title" };

/** Whether `url` is an address a notification's Open may go to: `https`
 *  or `http` with a host, and no user name to hide it behind
 *  (`https://github.com@evil.example`), as the hub allows. */
export const webAddress = (url: string): boolean => {
  if (!/^https?:\/\/\S+$/i.test(url.trim())) return false;
  try {
    const u = new URL(url.trim());
    return ["https:", "http:"].includes(u.protocol) && u.hostname !== "" && u.username === "" && u.password === "";
  } catch {
    return false;
  }
};

/** Where `v`, as a hub marks or Desk kept it, says Open goes; undefined
 *  for anything else. */
export const openOf = (v: unknown): NoticeOpen | undefined => {
  if (typeof v !== "object" || v === null) return undefined;
  const o = v as Record<string, unknown>;
  if (typeof o.url === "string" && webAddress(o.url)) return { url: o.url.trim() };
  if (typeof o.session === "string" && o.session.trim()) return { session: o.session };
  if (typeof o.room === "string" && o.room.trim()) return { room: o.room };
  return undefined;
};

/** A notification the agent `agentKey` (called `agent`) sent on hub
 *  `hubId` as message `messageId`, at `sentAt` (ms): ringing as the
 *  agent's own way says from `now`. Null when it doesn't pop up. */
export const notifying = (
  way: AgentNotice,
  firing: { id: string; hubId: string; agentId: string; agent: string; hub?: string; agentKey: string; messageId: string; notification: DeskNotification; sentAt: number },
  now: number,
): Ringing | null => {
  const { ring, says, ...shown } = settle(way, ONCE);
  if (!ring) return null;
  const { notification: n } = firing;
  const open = openOf(n.open);
  const body = n.body?.trim() ?? "";
  return {
    ...shown,
    id: firing.id,
    kind: "notification",
    agent: firing.agent,
    ...(firing.hub ? { hub: firing.hub } : {}),
    agentKey: firing.agentKey,
    name: n.title,
    text: body,
    say: spoken(says, n.title, body),
    snoozed: 0,
    at: now,
    notice: {
      hubId: firing.hubId,
      agentId: firing.agentId,
      id: n.id,
      messageId: firing.messageId,
      ...(open ? { open } : {}),
      important: n.importance === "important",
      sentAt: firing.sentAt,
      ...needsOf(n.needs, n.needs_kind),
    },
  };
};

/** Desk's own word, said as `title` and `body` of `from`, of what waits on
 *  you at `place` (`asks`), or answered you there (`id`: what it is about,
 *  at `message`): it pops up as a notification does, Desk's own way. */
export const headsUp = (
  n: { id: string; place: Place; by?: string; message?: MessageAt; asks: boolean; from: string; title: string; body: string },
  now: number,
): Ringing => {
  const { ring: _ring, says: _says, ...shown } = settle(ONCE);
  return {
    ...shown,
    id: `heads-up:${n.id}`,
    kind: "heads_up",
    place: n.place,
    ...(n.by ? { by: n.by } : {}),
    ...(n.message ? { message: n.message } : {}),
    asks: n.asks,
    agent: n.from,
    agentKey: "",
    name: n.title,
    text: n.body,
    say: spoken("title", n.title, n.body),
    snoozed: 0,
    at: now,
  };
};

/** Whether `r` waits on you: an item of your Needs you list, what its agent
 *  called important, or a heads-up of what asks you. */
const asksYou = (r: Ringing): boolean => (r.notice ? !!r.notice.needs || r.notice.important : !!r.asks);

/** What `r` pops up as one: its parts, else itself. */
export const partsOf = (r: Ringing): Ringing[] => r.together?.parts ?? [r];

/** Whether `r` joins what else pops up, as one: a notification, a
 *  heads-up, or several of them already. A reminder or job rings on its own,
 *  with its snooze, and so does one rung to try an agent's settings. */
export const joins = (r: Ringing): boolean => !r.trial && r.kind !== "reminder" && r.kind !== "job";

/** The one pop-up shown of all that is up, newest first, saying how many
 *  more wait behind it: a reminder or job before what only tells you. */
export const frontOf = (all: readonly Ringing[]): Ringing[] => {
  const front = all.find((r) => !joins(r)) ?? all[0];
  if (!front) return [];
  const more = all.reduce((n, r) => n + (r === front ? 0 : partsOf(r).length), 0);
  return [more ? { ...front, more } : front];
};

/** What `parts` pop up as, together: as `first` shows and sounds, under
 *  `id`, from `at`, said as what needs you when all of them do; `away`,
 *  what came while Desk was away. */
export const together = (parts: readonly Ringing[], away: boolean, at: number, id: string = parts[0]!.id, first: Ringing = parts[0]!): Ringing => {
  const n = parts.length;
  const what = parts.every(asksYou) ? `${n} ${n === 1 ? "thing needs" : "things need"} you` : `${n} new for you`;
  const name = `${away ? "While you were away: " : ""}${what}`;
  return {
    position: first.position,
    size: first.size,
    screen: first.screen,
    overFullScreen: first.overFullScreen,
    sound: first.sound,
    tone: first.tone,
    louder: false,
    repeatMinutes: 0,
    snoozeMinutes: first.snoozeMinutes,
    snoozes: 0,
    id,
    kind: "together",
    together: { away, parts: [...parts] },
    agent: first.agent,
    agentKey: first.agentKey,
    name,
    text: parts.map(titleOf).join("\n"),
    say: speakable(name),
    snoozed: 0,
    at,
  };
};

/** The item a notification pops up, and its kind, when it names one. */
const needsOf = (needs: unknown, kind: unknown): Pick<RingingNotice, "needs" | "needsKind"> => {
  if (typeof needs !== "string" || !needs) return {};
  const k = needKindOf(kind);
  return { needs, ...(k ? { needsKind: k } : {}) };
};

/** A notification's own, as Desk kept it; null when it is none. */
const keptNotice = (v: unknown): RingingNotice | null => {
  if (typeof v !== "object" || v === null) return null;
  const n = v as Record<string, unknown>;
  const named = ["hubId", "agentId", "id", "messageId"].every((k) => typeof n[k] === "string");
  if (!named || typeof n.sentAt !== "number" || !Number.isFinite(n.sentAt)) return null;
  const open = openOf(n.open);
  return {
    hubId: n.hubId as string,
    agentId: n.agentId as string,
    id: n.id as string,
    messageId: n.messageId as string,
    ...(open ? { open } : {}),
    important: n.important === true,
    sentAt: n.sentAt,
    ...needsOf(n.needs, n.needsKind),
  };
};

/** A row of History, as Desk kept it; null when it is none. */
const keptRow = (v: unknown): HistoryRow | null => {
  const r = v as Partial<HistoryRow> | null;
  return typeof r === "object" && r !== null && typeof r.hubId === "string" && typeof r.id === "string" ? { hubId: r.hubId, id: r.id } : null;
};

/** A length of minutes, as a button says it. */
export const minutesLabel = (minutes: number): string =>
  minutes >= 60 && minutes % 60 === 0 ? `${minutes / 60} hr` : `${minutes} min`;

/** How many more times `r` can be snoozed. */
export const snoozesLeft = (r: Ringing): number => Math.max(0, r.snoozes - r.snoozed);

/** Until when `r` sounds: it always sounds once. */
export const soundsUntil = (r: Ringing): number => r.at + r.repeatMinutes * 60_000;

/** How long `r`'s snooze puts it off (ms): seconds when it is a trial. */
export const snoozeMs = (r: Ringing): number => (r.trial ? 4_000 : r.snoozeMinutes * 60_000);

/** How loud `r` rings `elapsed` ms into its sounding: from soft to full
 *  over its time when it gets louder, else full. */
export const gainAt = (r: Ringing, elapsed: number): number => {
  const span = r.repeatMinutes * 60_000;
  return r.louder && span > 0 ? Math.min(1, 0.25 + (0.75 * Math.max(0, elapsed)) / span) : 1;
};

/** `v` as kept, a ringing alarm, with what a Desk before sizes and screens
 *  kept filled in as Desk's own; null when it is none. */
export const keptRinging = (v: unknown): Ringing | null => {
  if (typeof v !== "object" || v === null) return null;
  const kept = v as Record<string, unknown>;
  const named = ["id", "agent", "agentKey", "name", "text", "say"].every((k) => typeof kept[k] === "string");
  const counted = [kept.snoozed, kept.at].every((n) => typeof n === "number" && Number.isFinite(n));
  const sounded = oneOf(POSITIONS, kept.position) && oneOf(SOUNDS, kept.sound) && toneOf(kept.tone);
  if (!named || !counted || !sounded) return null;
  const { ring: _ring, says: _says, ...shown } = settle(knownAlarm(kept));
  const { notice: _notice, hub: _hub, historyRow: _row, ...unchecked } = kept as unknown as Ringing;
  const row = keptRow(kept.historyRow);
  const rest = { ...unchecked, ...(typeof kept.hub === "string" ? { hub: kept.hub } : {}) };
  if (kept.kind === "reminder" || kept.kind === "job") return { ...rest, ...shown, ...(row ? { historyRow: row } : {}) };
  const notice = kept.kind === "notification" ? keptNotice(kept.notice) : null;
  return notice && { ...rest, ...shown, notice };
};
