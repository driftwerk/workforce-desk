import { invoke, listen, type VoiceSpec } from "../platform";
import type { CloudVoiceFailed } from "./cloudVoice";

/** What the voice engine is doing (`voice-state`). */
export type VoiceStatus =
  | { state: "off" }
  | { state: "downloading"; model: string; progress: number }
  | { state: "listening"; conversation: string | null }
  | { state: "heard-name"; agent: string }
  | { state: "transcribing" }
  | { state: "speaking" }
  /** A cloud session is open; `agent` is the name that opened it. */
  | { state: "live"; agent: string | null };

/** Something said to an agent (`voice-utterance`). `agent` is the roster
 *  name it was addressed to, or null to continue the conversation. */
export interface Utterance {
  agent: string | null;
  text: string;
  /** Set when a cloud voice model asked: answer with `toolResult`, not `speak`. */
  callId?: string;
}

export const enableVoice = (engine: string): Promise<void> =>
  invoke("voice_enable", { engine });

export const disableVoice = (): Promise<void> => invoke("voice_disable");

/** What the on-device engine hears someone speaking to an agent in. */
/** The languages someone can be learning (as `desk_voice::Language`). */
export const LEARN_LANGUAGES = [
  { code: "pt-BR", name: "Brazilian Portuguese" },
  { code: "pt-PT", name: "European Portuguese" },
  { code: "es", name: "Spanish" },
  { code: "fr", name: "French" },
  { code: "it", name: "Italian" },
  { code: "de", name: "German" },
  { code: "nl", name: "Dutch" },
  { code: "ja", name: "Japanese" },
  { code: "zh", name: "Mandarin Chinese" },
  { code: "ko", name: "Korean" },
] as const;
export type LearnLanguage = (typeof LEARN_LANGUAGES)[number]["code"];

/** What an agent hears someone in: English, any of 25 European languages
 *  (on this computer), or a language they're learning (heard by OpenAI). */
export type Hearing = "english" | "multilingual" | { learning: LearnLanguage };

/** Only the languages this Desk knows, from settings a newer one may have saved. */
export const knownLanguages = (
  saved: Readonly<Record<string, string>> | undefined,
): Record<string, LearnLanguage> =>
  Object.fromEntries(
    Object.entries(saved ?? {}).filter((e): e is [string, LearnLanguage] =>
      LEARN_LANGUAGES.some((l) => l.code === e[1]),
    ),
  );

/** Someone to wake on, the voice a live engine opens their session in, and
 *  what they're heard in (English when absent). */
export interface RosterMember {
  name: string;
  voice?: VoiceSpec;
  hears?: Exclude<Hearing, "english">;
}

export const setVoiceRoster = (roster: RosterMember[]): Promise<void> =>
  invoke("voice_set_roster", { roster });

export const pushToTalk = (pressed: boolean): Promise<void> =>
  invoke("voice_push_to_talk", { pressed });

/** `voice`: the agent's own; the engine's default without one. Whether it
 *  was given to the engine to say: not when a stop came first. */
export const speak = (text: string, voice?: VoiceSpec): Promise<boolean> =>
  invoke("voice_speak", { text, voice });

/** Says `text` while the answer to what was asked is still to come, so the
 *  conversation goes on waiting for it. */
export const sayMeanwhile = (text: string, voice?: VoiceSpec): Promise<boolean> =>
  invoke("voice_speak", { text, voice, meanwhile: true });

/** A DM takes the microphone: `"open"`, everything said is for it;
 *  `"held"`, only push-to-talk. `null` gives it back to voice by name.
 *  `hears`: what the agent it's for is heard in. */
export const claimVoice = (
  mode: "open" | "held" | null,
  hears: Hearing,
): Promise<void> => invoke("voice_claim", { mode, hears });

export const stopSpeaking = (): Promise<void> => invoke("voice_stop_speaking");

/** Records what's said for the page itself (an exercise's "say it aloud"),
 *  heard as `hears` (more than English when absent), until `listenStop`.
 *  It takes the microphone from whatever has it, a talk included, and
 *  stops anything being read out; nothing heard reaches an agent. The first
 *  time it waits for the multilingual model, `voice-state` saying
 *  "downloading" meanwhile. Rejects, worded for the person, when the
 *  microphone isn't allowed or Desk is already listening for this. */
export const listenStart = (hears?: Hearing): Promise<void> =>
  invoke("voice_listen_start", { hears });

/** Stops recording: what was said, or null when nothing was. The
 *  microphone goes back to whatever had it. */
export const listenStop = (): Promise<string | null> =>
  invoke("voice_listen_stop");

/** Stops recording, dropping what was said. */
export const listenCancel = (): Promise<void> => invoke("voice_listen_cancel");

/** An agent's answer to what a cloud voice model asked it. */
export const toolResult = (callId: string, text: string): Promise<void> =>
  invoke("voice_tool_result", { callId, text });

export const voiceStatus = (): Promise<VoiceStatus> => invoke("voice_status");

export const onVoiceState = (
  f: (s: VoiceStatus) => void,
): Promise<() => void> =>
  listen<VoiceStatus>("voice-state", (e) => f(e.payload));

export const onUtterance = (f: (u: Utterance) => void): Promise<() => void> =>
  listen<Utterance>("voice-utterance", (e) => f(e.payload));

/** Push-to-talk was let go and nothing was said. */
export const onUnheard = (f: () => void): Promise<() => void> =>
  listen("voice-unheard", () => f());

/** Why what was being read out stopped: someone talked over it, pressed
 *  push-to-talk, or Desk asked (Stop, End). */
export type StopReason = "barge-in" | "push-to-talk" | "asked";

/** What was being read out was stopped: no more of that answer is wanted. */
export const onSpeechStopped = (f: (reason: StopReason) => void): Promise<() => void> =>
  listen<StopReason>("voice-stopped", (e) => f(e.payload));

export const onVoiceError = (
  f: (message: string) => void,
): Promise<() => void> => listen<string>("voice-error", (e) => f(e.payload));

/** A cloud voice couldn't speak a reply and Kokoro read it instead. */
export const onCloudVoiceFailed = (
  f: (failed: CloudVoiceFailed) => void,
): Promise<() => void> => listen<CloudVoiceFailed>("voice-cloud-failed", (e) => f(e.payload));

/** Who Only my voice just heard (`voice-heard`). */
export type Who = "you" | "someone";

export const onVoiceHeard = (f: (who: Who) => void): Promise<() => void> =>
  listen<Who>("voice-heard", (e) => f(e.payload));

/** Something heard that nothing was done with, and why (`voice-notice`). */
export const onVoiceNotice = (
  f: (message: string) => void,
): Promise<() => void> => listen<string>("voice-notice", (e) => f(e.payload));

/** One voice to choose from. */
export interface VoiceOption {
  id: string;
  name: string;
  description: string;
}

/** Plays `text` in `voice`, through the running engine or, with none, the
 *  speakers alone, the microphone left closed: how many milliseconds until
 *  the speakers alone have played it (none through the engine), null when a
 *  stop came while it was made. Rejects with what went wrong (e.g. the hub
 *  has no key for that provider). */
export const playAside = (voice: VoiceSpec, text: string): Promise<number | null> =>
  invoke("voice_try", { voice, text });

/** Plays `text` in `voice`, even with voice off; resolves with what went
 *  wrong, or null. */
export const tryVoice = (
  voice: VoiceSpec,
  text: string,
): Promise<string | null> =>
  playAside(voice, text).then(
    () => null,
    (e: unknown) => String(e),
  );

export const kokoroVoices = (): Promise<VoiceOption[]> =>
  invoke("voice_kokoro_voices");

/** The voices "kokoro", "gpt-live" or "gemini-live" offer. */
export const engineVoices = (engine: string): Promise<VoiceOption[]> =>
  invoke("voice_engine_voices", { engine });

/** A microphone or speaker; `id` is the system's stable id for it. */
export interface AudioDevice {
  id: string;
  name: string;
  /** The one the system uses now. */
  isDefault: boolean;
}

export interface AudioDevices {
  inputs: AudioDevice[];
  outputs: AudioDevice[];
}

/** The audio in use, and how loud the microphone is now. */
export interface AudioNow {
  /** A microphone is open (voice, or the meter). */
  listening: boolean;
  input: AudioDevice | null;
  output: AudioDevice | null;
  /** The echo canceller is removing Desk's voice from the microphone. */
  echoCancelled: boolean;
  /** No echo canceller: the microphone goes quiet while Desk speaks. */
  quietWhileSpeaking: boolean;
  /** The open microphone has heard nothing at all for a while: it's muted,
   *  switched off, or not being worn. */
  hearsNothing: boolean;
  /** Why the microphone isn't open, in the person's words. */
  problem: string | null;
  /** What isn't as chosen, in the person's words. */
  notes: string[];
  /** Root mean square, 0 to 1. */
  level: number;
}

export const audioDevices = (): Promise<AudioDevices> =>
  invoke("voice_audio_devices");

export const audioNow = (): Promise<AudioNow> => invoke("voice_audio_status");

/** How loud the microphone is now (RMS, 0 to 1). */
export const audioLevel = (): Promise<number> => invoke("voice_audio_level");

let meterCalls: Promise<unknown> = Promise.resolve();

/** Keeps a microphone open for the level meter while `on`. Calls go one
 *  after another, so a close is never overtaken by an open sent before it. */
export const audioMeter = (on: boolean): Promise<void> => {
  const call = meterCalls.then(() => invoke<void>("voice_audio_meter", { on }));
  meterCalls = call.catch(() => undefined);
  return call;
};

/** Records a few seconds from the microphone in use and plays them back on
 *  the speaker in use. */
export const audioTest = (): Promise<void> => invoke("voice_audio_test");

/** A step of teaching Desk the person's voice (as `desk_voice::voiceprint::Step`). */
export type EnrolStep =
  | "quiet-close"
  | "quiet-far"
  | "commands"
  | "room-close"
  | "room-far"
  | "headset";

/** What Desk knows of the person's voice: when it learned it (Unix
 *  seconds), and each step's microphone and seconds of speech. */
export interface VoiceprintSummary {
  made: number;
  steps: { step: EnrolStep; device: string | null; seconds: number }[];
  /** Each microphone Test my room has heard. */
  rooms: RoomSummary[];
}

/** How long each step records, in seconds (as the native side's `STEP_SECONDS`). */
export const ENROL_SECONDS = 25;

/** What Desk knows of the person's voice, or null before they've taught it. */
export const voiceprint = (): Promise<VoiceprintSummary | null> =>
  invoke("voice_voiceprint");

/** Fetches and loads the voiceprint model, `voice-state` saying
 *  "downloading" meanwhile the first time. */
export const enrolPrepare = (): Promise<void> => invoke("voice_enrol_prepare");

/** Records `step` for `ENROL_SECONDS` and keeps it: the seconds of speech
 *  heard. Rejects with what to do differently, worded for the person, or
 *  "cancelled" after `enrolCancel`. */
export const enrolStep = (step: EnrolStep): Promise<number> =>
  invoke("voice_enrol_step", { step });

/** Stops a step being recorded, keeping the steps taken: its `enrolStep`
 *  rejects with "cancelled". */
export const enrolStop = (): Promise<void> => invoke("voice_enrol_stop");

/** Stops a step being recorded and drops the steps taken. */
export const enrolCancel = (): Promise<void> => invoke("voice_enrol_cancel");

/** Makes the voiceprint from the steps taken, in place of any before it. */
export const enrolFinish = (): Promise<VoiceprintSummary> =>
  invoke("voice_enrol_finish");

/** A rate of errors out of trials, with how bad it could still be (95%). */
export interface Counted {
  errors: number;
  trials: number;
  upper: number;
}

/** What Test my room made of a room on one microphone. */
export interface RoomVerdict {
  /** Both rates are at most 1%, on enough trials. */
  passed: boolean;
  /** Something the person said that Desk ignored. */
  missed: Counted;
  /** Something someone else said that Desk acted on. */
  accepted: Counted;
  missedShort: Counted;
  acceptedShort: Counted;
  /** Of the others' trials, the people in the room. */
  roomVoices: number;
  /** Of the others' trials, Desk's reference voices. */
  referenceVoices: number;
  /** The person read over the room's voices: how often it missed them. */
  overlap: Counted | null;
  /** How loud the room was, in dB below full scale. */
  roomLevel: number | null;
  /** How loud the person was above the room, in dB. */
  speechAboveRoom: number | null;
  /** What the person read that didn't come through, where that was tried. */
  lost?: Counted | null;
  /** The words wrong, left out or put in, of all the person read. */
  wrong?: Counted | null;
}

/** What Test my room made of a microphone, and when (Unix seconds). */
export interface RoomSummary {
  device: string;
  made: number;
  verdict: RoomVerdict;
}

/** The fewest stretches of the person's reading a pass rests on (as
 *  `desk_voice::room::MIN_TARGET`). */
export const ROOM_TRIALS = 100;
/** How long each part records, in seconds (as the native side). */
export const ROOM_QUIET_SECONDS = 30;
export const ROOM_ROUND_SECONDS = 90;

export type RoomPart = "quiet" | "read";

/** What a part left Test my room with. */
export interface PartHeard {
  /** Stretches of the person's reading heard so far, over every round. */
  trials: number;
  /** Stretches of speech the room itself had. */
  roomVoices: number;
  needed: number;
}

/** Records one part of Test my room: `"quiet"` (the person stays silent while
 *  the room is heard) or `"read"` (a round of reading, added to the rounds
 *  before it). Rejects with what to do differently, or "cancelled". */
export const roomPart = (part: RoomPart): Promise<PartHeard> =>
  invoke("voice_room_part", { part });

/** Stops the part being recorded, keeping the parts heard. */
export const roomStop = (): Promise<void> => invoke("voice_room_stop");

/** Stops the part being recorded and drops what was heard. */
export const roomCancel = (): Promise<void> => invoke("voice_room_cancel");

/** Measures the room from what was heard, and keeps the result for the
 *  microphone it was heard on. */
export const roomFinish = (): Promise<RoomSummary> =>
  invoke("voice_room_finish");

/** Whether Only my voice applies, and if not, why. */
export type OnlyMyVoiceStatus =
  | { state: "off" }
  | { state: "on"; device: string }
  | {
      state: "paused";
      device: string | null;
      why: "no-voiceprint" | "not-tested";
      /** What Test my room made of this microphone, if it failed there. */
      tried: RoomVerdict | null;
    };

export const onlyMyVoiceStatus = (): Promise<OnlyMyVoiceStatus> =>
  invoke("voice_only_my_voice");

export const onOnlyMyVoice = (
  f: (status: OnlyMyVoiceStatus) => void,
): Promise<() => void> =>
  listen<OnlyMyVoiceStatus>("voice-only-my-voice", (e) => f(e.payload));

/** Why Only my voice is paused, in the person's words; null when it isn't. */
export const pausedLine = (s: OnlyMyVoiceStatus): string | null =>
  s.state !== "paused"
    ? null
    : s.why === "no-voiceprint"
      ? "Only my voice is paused: teach Desk your voice."
      : `Only my voice is paused: test your room with ${s.device ?? "this microphone"}.`;

/** Forgets the person's voice: the voiceprint and the speech kept with it. */
export const forgetVoiceprint = (): Promise<void> =>
  invoke("voice_voiceprint_forget");
