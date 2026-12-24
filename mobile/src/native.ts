import { Channel, invoke } from "@tauri-apps/api/core";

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
  /** On one that removed this phone: the messages it never got. */
  unsent: number;
}

/** Why pairing ended without a computer. */
export type PairingEnd =
  | "cancelled"
  | "noCamera"
  | "notACode"
  | "expired"
  | "declined"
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

/** Every computer, now and each time one changes. */
export const followComputers = (heard: (computers: Computer[]) => void): Promise<void> =>
  invoke("computers_follow", { events: listening(heard) });

export const reconnect = (id: string): Promise<void> => invoke("computer_reconnect", { id });

/** The app came to the front: every link is dialled again. */
export const cameForward = (): Promise<void> => invoke("app_came_forward");

export const renameComputer = (id: string, name: string): Promise<void> => invoke("computer_rename", { id, name });

/** Deletes a computer's keys and everything kept of it. */
export const removeComputer = (id: string): Promise<void> => invoke("computer_remove", { id });

/** What a computer is told this phone is, unless the person says otherwise:
 *  its model. */
export const phoneName = (): Promise<string> => invoke("phone_name");

export const scanAndPair = (name: string, heard: (said: Pairing) => void): Promise<void> =>
  invoke("pair_scan", { name, events: listening(heard) });

export const cancelPairing = (): Promise<void> => invoke("pair_cancel");

/** Which of light and dark the iPhone's own parts take: its status bar and
 *  keyboard. */
export const setStyle = (style: "light" | "dark" | "system"): Promise<void> => invoke("style_set", { style });

export const openSettings = (): Promise<void> => invoke("open_settings");

/** Opens a web or mail address outside the app. */
export const openLink = (url: string): Promise<void> => invoke("open_link", { url });

export const readSaved = (computer: string, name: SavedName): Promise<string | null> => invoke("saved_read", { computer, name });

export const writeSaved = (computer: string, name: SavedName, value: string): Promise<void> =>
  invoke("saved_write", { computer, name, value });
