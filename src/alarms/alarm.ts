import type { DeliveryKind } from "../chat/types";
import { firstLine } from "../unread/notices";
import { speakable } from "../voice/speakable";

// A reminder's or a scheduled job's firing, as it rings on Desk: Desk's
// own way, each agent's own over it (Settings, by agent), and whatever the
// reminder or job sets over that (the hub's `workforce_core::alarm`).

export const POSITIONS = ["center", "top_left", "top", "top_right", "bottom_left", "bottom", "bottom_right"] as const;
export type AlarmPosition = (typeof POSITIONS)[number];

export const SOUNDS = ["tone", "voice", "tone_then_voice", "silent"] as const;
export type AlarmSound = (typeof SOUNDS)[number];

export const TONES = ["chime", "bell", "beacon", "pulse", "digital"] as const;
export type AlarmTone = (typeof TONES)[number];

export const POSITION_LABEL: Record<AlarmPosition, string> = {
  center: "Middle",
  top_left: "Top left",
  top: "Top",
  top_right: "Top right",
  bottom_left: "Bottom left",
  bottom: "Bottom",
  bottom_right: "Bottom right",
};

export const SOUND_LABEL: Record<AlarmSound, string> = {
  tone: "Alarm tone",
  voice: "Voice says the message",
  tone_then_voice: "Alarm tone, then the voice",
  silent: "No sound",
};

export const TONE_LABEL: Record<AlarmTone, string> = {
  chime: "Chime",
  bell: "Bell",
  beacon: "Beacon",
  pulse: "Pulse",
  digital: "Digital",
};

/** The most each number may be, as the hub holds a job's own to. */
export const MAX_REPEAT_MINUTES = 60;
export const MAX_SNOOZE_MINUTES = 24 * 60;
export const MAX_SNOOZES = 20;

/** How an alarm rings. */
export interface AlarmSettings {
  ring: boolean;
  position: AlarmPosition;
  sound: AlarmSound;
  tone: AlarmTone;
  repeatMinutes: number;
  snoozeMinutes: number;
  snoozes: number;
}

/** How an alarm rings where neither its agent nor it says. */
export const BUILT_IN: AlarmSettings = {
  ring: true,
  position: "top_right",
  sound: "tone",
  tone: "chime",
  repeatMinutes: 1,
  snoozeMinutes: 5,
  snoozes: 3,
};

/** An agent's own way, as settings keep it by agent key: whatever it
 *  leaves out is Desk's own. */
export type AgentAlarm = Partial<AlarmSettings>;

/** A firing's alarm, as the hub marks it: the job's name and whatever it
 *  sets in place of your defaults. */
export interface DeskAlarm {
  name: string;
  ring?: boolean;
  position?: string;
  sound?: string;
  tone?: string;
  say?: string;
  repeat_minutes?: number;
  snooze_minutes?: number;
  snoozes?: number;
}

/** A reminder or job ringing: what it says, where and how, and how many
 *  times it has been snoozed. */
export interface Ringing {
  /** The firing's own key (`hub/agent/message`). */
  id: string;
  kind: "reminder" | "job";
  /** Who it's from, by name. */
  agent: string;
  /** The agent's key, whose voice says it. */
  agentKey: string;
  name: string;
  text: string;
  position: AlarmPosition;
  sound: AlarmSound;
  tone: AlarmTone;
  /** What the voice says, worded to be heard. */
  say: string;
  repeatMinutes: number;
  snoozeMinutes: number;
  snoozes: number;
  snoozed: number;
  /** When it began ringing this time (ms). */
  at: number;
}

const oneOf = <T extends string>(all: readonly T[], v: unknown): T | undefined => all.find((x) => x === v);

const within = (v: unknown, least: number, most: number): number | undefined =>
  typeof v === "number" && Number.isInteger(v) && v >= least && v <= most ? v : undefined;

/** What of `saved` (an agent's own, or a job's) this Desk can ring, the
 *  rest left out. */
export const knownAlarm = (saved: Readonly<Record<string, unknown>> | null | undefined): AgentAlarm => {
  const known: AgentAlarm = {
    ring: typeof saved?.ring === "boolean" ? saved.ring : undefined,
    position: oneOf(POSITIONS, saved?.position),
    sound: oneOf(SOUNDS, saved?.sound),
    tone: oneOf(TONES, saved?.tone),
    repeatMinutes: within(saved?.repeatMinutes, 0, MAX_REPEAT_MINUTES),
    snoozeMinutes: within(saved?.snoozeMinutes, 1, MAX_SNOOZE_MINUTES),
    snoozes: within(saved?.snoozes, 0, MAX_SNOOZES),
  };
  return Object.fromEntries(Object.entries(known).filter(([, v]) => v !== undefined));
};

/** The agents' own ways as saved, each one's unknown settings left out
 *  and an agent that keeps none forgotten. */
export const knownAgentAlarms = (saved: Readonly<Record<string, Record<string, unknown>>> | undefined): Record<string, AgentAlarm> =>
  Object.fromEntries(
    Object.entries(saved ?? {})
      .map(([key, alarm]) => [key, knownAlarm(alarm)] as const)
      .filter(([, alarm]) => Object.keys(alarm).length > 0),
  );

/** A job's own way, as the hub marks its firing, in Desk's words. */
const ofJob = ({ ring, position, sound, tone, repeat_minutes, snooze_minutes, snoozes }: DeskAlarm): AgentAlarm =>
  knownAlarm({ ring, position, sound, tone, repeatMinutes: repeat_minutes, snoozeMinutes: snooze_minutes, snoozes });

/** How an alarm rings: Desk's own way, under each layer after it. */
export const settle = (...layers: AgentAlarm[]): AlarmSettings => Object.assign({ ...BUILT_IN }, ...layers);

/** What the voice says: the job's own words or the message's first line,
 *  by voice mode's rules (no code, markup or links read out). */
export const spoken = (text: string, say?: string): string => speakable(say?.trim() || firstLine(text));

/** A firing of `kind` that the hub marked `alarm`, delivered by the agent
 *  `agentKey` (called `agent`) saying `text`: ringing as the agent's own
 *  way (`agentAlarms`) and the job's set, from `now`. Null when it
 *  doesn't ring. */
export const ringing = (
  agentAlarms: Readonly<Record<string, AgentAlarm>>,
  firing: { id: string; kind: DeliveryKind | undefined; agent: string; agentKey: string; text: string; alarm: DeskAlarm },
  now: number,
): Ringing | null => {
  const { kind, alarm } = firing;
  if (kind !== "reminder" && kind !== "job") return null;
  const { ring, ...settings } = settle(agentAlarms[firing.agentKey] ?? {}, ofJob(alarm));
  if (!ring) return null;
  return {
    ...settings,
    id: firing.id,
    kind,
    agent: firing.agent,
    agentKey: firing.agentKey,
    name: alarm.name,
    text: firing.text,
    say: spoken(firing.text, alarm.say),
    snoozed: 0,
    at: now,
  };
};

/** How many more times `r` can be snoozed. */
export const snoozesLeft = (r: Ringing): number => Math.max(0, r.snoozes - r.snoozed);

/** Until when `r` sounds: it always sounds once. */
export const soundsUntil = (r: Ringing): number => r.at + r.repeatMinutes * 60_000;

/** Whether `v`, as kept, is a ringing alarm. */
export const isRinging = (v: unknown): v is Ringing => {
  const r = v as Partial<Ringing> | null;
  return (
    typeof r === "object" &&
    r !== null &&
    typeof r.id === "string" &&
    (r.kind === "reminder" || r.kind === "job") &&
    typeof r.agent === "string" &&
    typeof r.agentKey === "string" &&
    typeof r.name === "string" &&
    typeof r.text === "string" &&
    typeof r.say === "string" &&
    oneOf(POSITIONS, r.position) !== undefined &&
    oneOf(SOUNDS, r.sound) !== undefined &&
    oneOf(TONES, r.tone) !== undefined &&
    [r.repeatMinutes, r.snoozeMinutes, r.snoozes, r.snoozed, r.at].every((n) => typeof n === "number" && Number.isFinite(n))
  );
};
