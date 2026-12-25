import { Channel, invoke } from "@tauri-apps/api/core";
import { once } from "../../src/hub/broker";

/** Where the link to a computer stands, as the app's native side has it. */
export type LinkState =
  | "connecting"
  | "online"
  | "offline"
  | "asleep"
  | "unreachable"
  | "refused"
  | "updatePhone"
  | "updateDesk"
  | "removed";

/** A computer this phone is paired with, or was until it `removed` it. */
export interface Computer {
  id: string;
  /** What the person calls it here, else what it calls itself. */
  name: string;
  link: LinkState;
  /** Whether it lets this phone run things, as it last said; null until it
   *  has. */
  mayRun: boolean | null;
  /** When it was last online; null before the first time. */
  seenAt: string | null;
  /** On one that removed this phone: the messages that never left, and those
   *  sent without an answer. */
  unsent: number;
  unsure: number;
}

/** Why pairing ended without a computer. */
export type PairingEnd =
  | "cancelled"
  | "noCamera"
  | "notACode"
  | "expired"
  | "declined"
  | "late"
  | "offline"
  | "unreachable"
  | "updatePhone"
  | "updateDesk"
  | "failed";

export type Pairing =
  | { type: "scanned" }
  | { type: "words"; words: string[] }
  | { type: "paired"; computer: string }
  | { type: "ended"; why: PairingEnd };

/** What is kept of a computer, encrypted, on the native side. */
export type SavedName = "desk" | "chat" | "outbox";

const listening = <T>(heard: (said: T) => void): Channel<T> => new Channel<T>(heard);

/** Every computer, now and each time one changes; null while the iPhone
 *  doesn't let the app read which there are. */
export const followComputers = (heard: (computers: Computer[] | null) => void): Promise<void> =>
  invoke("computers_follow", { events: listening(heard) }, { headers: once() });

/** Tries again to read which computers there are. */
export const openComputers = (): Promise<void> => invoke("computers_open");

export const reconnect = (id: string): Promise<void> => invoke("computer_reconnect", { id });

export const renameComputer = (id: string, name: string): Promise<void> => invoke("computer_rename", { id, name });

/** Deletes a computer's keys and everything kept of it. */
export const removeComputer = (id: string): Promise<void> => invoke("computer_remove", { id });

/** What a computer is told this phone is, unless the person says otherwise:
 *  its model. */
export const phoneName = (): Promise<string> => invoke("phone_name");

export const scanAndPair = (name: string, heard: (said: Pairing) => void): Promise<void> =>
  invoke("pair_scan", { name, events: listening(heard) }, { headers: once() });

export const cancelPairing = (): Promise<void> => invoke("pair_cancel");

/** Which of light and dark the iPhone's own parts take: its status bar and
 *  keyboard. */
export const setStyle = (style: "light" | "dark" | "system"): Promise<void> => invoke("style_set", { style });

export const openSettings = (): Promise<void> => invoke("open_settings");

/** Opens a web or mail address outside the app. */
export const openLink = (url: string): Promise<void> => invoke("open_link", { url });

export const readSaved = (computer: string, name: SavedName): Promise<string | null> => invoke("saved_read", { computer, name });

export const writeSaved = (computer: string, name: SavedName, value: string): Promise<void> =>
  invoke("saved_write", { computer, name, value }, { headers: once() });

/** What the voice trial does, one at a time. */
export type TrialRun = "fetch" | "speed" | "sound";

export interface VoiceTrial {
  /** What the models this phone lacks take to fetch, in bytes, and how much of
   *  it has come. */
  missing: number;
  fetched: number;
  running: TrialRun | null;
  /** The models would come over mobile data, which the person hasn't allowed. */
  mobileData: boolean;
  /** Something of the trial is on the phone besides its results. */
  holds: boolean;
  /** How long the sound test still goes on: null until its microphone is known
   *  to work. */
  minutesLeft: number | null;
  problem: string | null;
  /** What each measured, every time it ran, as text. */
  speed: string;
  sound: string;
}

export const followVoiceTrial = (heard: (trial: VoiceTrial) => void): Promise<void> =>
  invoke("voice_trial_follow", { events: listening(heard) }, { headers: once() });

/** `mobileData` is whether models may be fetched over it. */
export const startVoiceTrial = (run: TrialRun, mobileData: boolean): Promise<void> =>
  invoke("voice_trial_start", { run, mobileData }, { headers: once() });

export const stopVoiceTrial = (): Promise<void> => invoke("voice_trial_stop");

/** Removes all but the results. */
export const removeVoiceTrial = (): Promise<void> => invoke("voice_trial_remove");

/** Puts all that was measured where the person can paste it from. */
export const copyVoiceTrial = (): Promise<void> => invoke("voice_trial_copy");
