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

/** What is kept of a place, a computer or a workspace, encrypted, on the
 *  native side. */
export type SavedName = "desk" | "chat" | "outbox";

const listening = <T>(heard: (said: T) => void): Channel<T> => new Channel<T>(heard);

/** Every computer, now and each time one changes; null while the iPhone
 *  doesn't let the app read which there are. */
export const followComputers = (heard: (computers: Computer[] | null) => void): Promise<void> =>
  invoke("computers_follow", { events: listening(heard) }, { headers: once() });

/** Tries again to read which computers and workspaces there are. */
export const openKeys = (): Promise<void> => invoke("keys_open");

export const reconnect = (id: string): Promise<void> => invoke("computer_reconnect", { id });

/** Whether the computer is called `name` now: not every name can be shown. */
export const renameComputer = (id: string, name: string): Promise<boolean> => invoke("computer_rename", { id, name });

/** Deletes a computer's keys and everything kept of it. */
export const removeComputer = (id: string): Promise<void> => invoke("computer_remove", { id });

/** What this phone is said to be where it is connected, unless the person says otherwise:
 *  its model. */
export const phoneName = (): Promise<string> => invoke("phone_name");

export const scanAndPair = (name: string, heard: (said: Pairing) => void): Promise<void> =>
  invoke("pair_scan", { name, events: listening(heard) }, { headers: once() });

export const cancelPairing = (): Promise<void> => invoke("pair_cancel");

/** Where a workspace stands, as it last answered the app's native side. */
export type WorkspaceState = "checking" | "connected" | "signedOut" | "offline" | "unreachable" | "unwell";

/** A remote hub this phone is connected to. */
export interface Workspace {
  id: string;
  /** What the person calls it here, else what it calls itself; null when
   *  neither is known. */
  name: string | null;
  address: string;
  /** Who it takes the person for. */
  person: string | null;
  state: WorkspaceState;
}

/** Why a workspace wasn't connected. */
export type ConnectingEnd =
  | "notAnAddress"
  | "notSecure"
  | "closed"
  | "tooMany"
  | "down"
  | "notAWorkspace"
  | "tooOld"
  | "offline"
  | "unreachable"
  | "refused"
  | "expired"
  | "used"
  | "failed";

export type ConnectingStep =
  | { type: "asking" }
  /** `reached`: whether the workspace answered, when it was last asked. */
  | { type: "waiting"; code: string; reached: boolean }
  | { type: "connected" }
  | { type: "ended"; why: ConnectingEnd };

/** The workspace being connected. */
export interface Connecting {
  /** Its id; null for an address that can't be a workspace's, and until it
   *  is known. */
  hub: string | null;
  address: string;
  name: string | null;
  step: ConnectingStep;
}

export interface Workspaces {
  hubs: Workspace[];
  joining: Connecting | null;
  /** Those disconnected here that couldn't be told so. */
  untold: Pick<Workspace, "name" | "address">[];
}

/** Every workspace, now and each time one changes; null while the iPhone
 *  doesn't let the app read which there are. */
export const followWorkspaces = (heard: (all: Workspaces | null) => void): Promise<void> =>
  invoke("workspaces_follow", { events: listening(heard) }, { headers: once() });

/** Asks the workspace at `address` to let this phone in, as `name`. How it
 *  goes is told to who follows the workspaces. */
export const connectWorkspace = (address: string, name: string): Promise<void> =>
  invoke("workspace_connect", { address, name }, { headers: once() });

export const stopConnecting = (): Promise<void> => invoke("workspace_connect_stop", {}, { headers: once() });

/** Opens the page the person lets this phone in on, in the browser. */
export const openApproval = (): Promise<void> => invoke("workspace_approve", {}, { headers: once() });

/** Asks a workspace where it stands: `quietly`, without saying so meanwhile. */
export const checkWorkspace = (id: string, quietly = false): Promise<void> => invoke("workspace_check", { id, quietly });

/** Whether the workspace is called `name` now: not every name can be shown. */
export const renameWorkspace = (id: string, name: string): Promise<boolean> => invoke("workspace_rename", { id, name });

/** Has a workspace forget this phone, and deletes its keys here. */
export const disconnectWorkspace = (id: string): Promise<void> => invoke("workspace_disconnect", { id }, { headers: once() });

export const untoldSeen = (address: string): Promise<void> => invoke("workspace_untold_seen", { address });

/** What the person fetches and removes as one; so far, what any spoken
 *  conversation needs. */
export type ModelSet = "talk";

/** What the phone is online over: `limited` is a personal hotspot or a
 *  network in Low Data Mode. */
export type NetworkKind = "none" | "free" | "mobile" | "limited";

/** What a set may be fetched over: what costs the person nothing, a personal
 *  hotspot or Low Data Mode too, or mobile data as well. */
export type FetchOver = "free" | "limited" | "mobile";

/** Where the fetching of a set stands. One that is `waiting` goes on by
 *  itself, one that has `stopped` once the person says so. */
export type FetchStep =
  | { type: "missing" }
  | { type: "fetching" }
  | { type: "settling" }
  | { type: "waiting"; why: "offline" | "costly" | "lost" }
  | { type: "stopped"; why: { type: "full"; more: number } | { type: "damaged" } | { type: "gone" | "refused" | "untrusted" } | { type: "failed" } }
  | { type: "ready" };

export interface SpeechModel {
  does: "notices" | "understands" | "speaks";
  bytes: number;
  here: boolean;
}

/** Sizes are in bytes, of what is downloaded. */
export interface SpeechModels {
  name: ModelSet;
  bytes: number;
  /** How much of it is on this phone. */
  here: number;
  parts: SpeechModel[];
  /** What the person chose to have it fetched over. */
  over: FetchOver;
  step: FetchStep;
}

export interface Speech {
  sets: SpeechModels[];
  network: NetworkKind;
  /** The space they take up, unpacked. */
  onDisk: number;
  /** Whether a conversation uses them, so that they can't be removed. */
  inUse: boolean;
}

/** The speech models on this phone, now and each time that changes. */
export const followModels = (heard: (speech: Speech) => void): Promise<void> =>
  invoke("models_follow", { events: listening(heard) }, { headers: once() });

export const fetchModels = (set: ModelSet, over: FetchOver): Promise<void> => invoke("models_fetch", { set, over }, { headers: once() });

export const cancelModels = (): Promise<void> => invoke("models_cancel", {}, { headers: once() });

/** Whether `set` is gone: it stays while a conversation uses it. */
export const removeModels = (set: ModelSet): Promise<boolean> => invoke("models_remove", { set });

/** Which of light and dark the iPhone's own parts take: its status bar and
 *  keyboard. */
export const setStyle = (style: "light" | "dark" | "system"): Promise<void> => invoke("style_set", { style });

export const openSettings = (): Promise<void> => invoke("open_settings");

/** Opens a web or mail address outside the app. */
export const openLink = (url: string): Promise<void> => invoke("open_link", { url });

export const readSaved = (place: string, name: SavedName): Promise<string | null> => invoke("saved_read", { place, name });

export const writeSaved = (place: string, name: SavedName, value: string): Promise<void> =>
  invoke("saved_write", { place, name, value }, { headers: once() });
