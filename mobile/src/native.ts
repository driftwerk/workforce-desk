import type { EnrolStep, RoomVerdict } from "../../src/voice/api";
import { Channel, invoke } from "@tauri-apps/api/core";
import { once } from "../../src/hub/broker";
import { unframe } from "../../src/hub/net";
import type { Carried, Outbox, Outgoing } from "./outbox";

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
export type SavedName = "desk" | "chat" | "outbox" | "line" | "drafts" | "parcels" | "voices" | "voiceChoices";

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

/** What the person fetches and removes as one: what any spoken conversation
 *  needs, and what tells their voice from others'. */
export type ModelSet = "talk" | "myVoice";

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
  does: "notices" | "understands" | "speaks" | "recognises" | "separates";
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

/** Where the person attaches something from. */
export type AttachFrom = "photos" | "camera" | "files" | "paste";

/** What the person attached: the native side has it, until it's dropped. */
export interface Attached {
  id: string;
  name: string;
  type: string;
  size: number;
  /** A small picture of it, as a `data:` address. */
  preview: string | null;
}

export interface Unfit {
  name: string;
  why: "tooBig" | "empty" | "unreadable" | "tooManyPixels" | "tooMany";
}

/** What came of the person choosing what to attach: nothing, when they changed
 *  their mind. */
export type Chosen = { type: "attached"; files: Attached[]; refused: Unfit[] } | { type: "noCamera" };

export const pickFiles = (place: string, from: AttachFrom, most: number, bytes: number): Promise<Chosen> =>
  invoke("files_pick", { place, from, most, bytes }, { headers: once() });

/** Whether a picture or a file was copied. */
export const canPasteFiles = (): Promise<boolean> => invoke("files_pasteable");

export const dropFiles = (place: string, files: string[]): Promise<void> => invoke("files_drop", { place, files });

/** Deletes what was attached at `place` but for `files`. */
export const keepOnlyFiles = (place: string, files: string[]): Promise<void> => invoke("files_keep_only", { place, files });

/** What came of giving a place a file: `gone`, the phone has it no more;
 *  `later`, it may be asked again, as a place shows a file nowhere until a
 *  message has it, and whether the place `answered`. */
export type Upload = { type: "done"; file: Carried } | { type: "refused"; status: number; words: string | null } | { type: "tooOld" | "gone" } | { type: "later"; answered: boolean };

export const uploadFile = (place: string, agent: string, { id, name, type }: Attached): Promise<Upload> =>
  invoke("file_upload", { place, agent, file: id, name, kind: type }, { headers: once() });

/** Shows the person what they attached, until they close it. */
export const showAttached = (place: string, { id, name }: Attached): Promise<void> => invoke("file_show", { place, file: id, name }, { headers: once() });

/** A file of a conversation, of no more than `most` bytes. */
export const readFile = async (place: string, agent: string, artifact: string, most: number): Promise<Response> =>
  unframe(await invoke("file_read", { place, agent, artifact, most }));

/** Shows the person a file of a conversation, until they close it. */
export const openFile = (place: string, agent: string, { artifact_id: artifact, filename: name }: Carried): Promise<void> =>
  invoke("file_open", { place, agent, artifact, name }, { headers: once() });

/** Why a spoken conversation is paused. */
export type TalkPause =
  | "phoneCall"
  | "unplugged"
  | "interrupted"
  | "noRoute"
  | "soundReset"
  | "notAllowed"
  | "microphoneSilent"
  | "microphoneDead"
  | "notStarting";

/** Why one is over. */
export type TalkEnd =
  | "asked"
  | "idle"
  | "tooHot"
  | "lost"
  | "refusesPhone"
  | "mayNotHear"
  | "updateDesk"
  | "tooOld"
  | "removed"
  | "noVoice"
  /** Something went wrong in the app itself. */
  | "failed";

/** Who makes a voice, as `desk_voice::voices::Provider` names it. */
export type VoiceMaker = "kokoro" | "fish_audio" | "elevenlabs" | "openai";

/** Why the phone's built-in voice reads, and not the agent's own. */
export type TalkLack = "notConnected" | "computerSilent" | "phoneRemoved" | "phoneNotAllowed" | "slow" | "unavailable" | "busy" | "noKey" | "voiceGone" | "noAccess" | "noCredit" | "dailyLimit" | "notMoved";

/** Whether the person is listened to all the while, or only as they hold. */
export type TalkListening = "open" | "held";

/** Why everyone nearby is heard, not only the person: they didn't ask for
 *  that; Desk doesn't know their voice; what tells voices apart isn't here;
 *  where the phone is wasn't tested, or didn't pass; the phone is too hot for
 *  it, or falls behind; or it wasn't there as the conversation began. */
export type Everyone = "off" | "notTaught" | "noModels" | "notTested" | "notPassed" | "losesThem" | "tooHot" | "behind" | "notStarted";

/** A spoken conversation as it is now. */
export interface TalkView {
  place: string;
  agent: string;
  phase: "starting" | "listening" | "thinking" | "speaking" | "paused" | "ended";
  microphone: "on" | "muted" | "off";
  mode: MicrophoneMode;
  listens: TalkListening;
  /** Null while only the person is heard. */
  everyone: Everyone | null;
  /** They hold to talk now, for all the native side knows: it lets go by
   *  itself after a minute, and when the app is put away. */
  isHeld: boolean;
  /** One that is only being made isn’t lost, until Desk says that the place
   *  can’t be reached. */
  connection: "there" | "lost";
  /** Someone is talking. */
  hears: boolean;
  /** How the person cuts Desk short. */
  interrupts: "byVoice" | "byTap";
  heard: { text: string; isFinal: boolean } | null;
  saying: string | null;
  doing: string | null;
  /** What waits for the person, who can't answer it by voice. */
  asks: { what: "approval" | "signIn"; words: string }[];
  notice: string | null;
  /** For as long as it is so, with whose voice it would be. */
  lacks: { why: TalkLack; provider: string | null } | null;
  why: TalkPause | TalkEnd | null;
  needsTap: boolean;
  /** Its agent's part of the outbox, but for all but the last that were
   *  kept. */
  messages: Outbox;
}

/** A speech model that isn't on this phone. */
export interface MissingModel {
  id: string;
  bytes: number;
}

/** Which page this is, for the native side to tell it from one before it. */
const PAGE = crypto.randomUUID();

/** What is asked of a spoken conversation, in an order that matters. */
export type TalkAsk = { what: "mute"; on: boolean } | { what: "hold"; on: boolean; drops: boolean } | { what: "listen"; how: TalkListening };

/** How long an answer is waited for before it is asked again, and then again. */
const UNANSWERED_MS = 500;
const AGAIN_MS = 1_000;

let count = 0;
let asked: { ask: (TalkAsk | { what: "end" }) & { at: number }; done: () => void; isRefused: (why: string) => void }[] = [];

/** Asks for `ask`, and again for all that wasn't answered yet: what is asked
 *  for may arrive in another order, or not at all. None has to be waited
 *  for. Resolves once it was answered, or the conversation is over. */
const asksTalk = (ask: TalkAsk | { what: "end" }): Promise<void> =>
  new Promise((done, isRefused) => {
    asked = [...asked, { ask: { ...ask, at: ++count }, done, isRefused }];
    asksAgain(UNANSWERED_MS);
    void saysAsked();
  });

const saysAsked = async (): Promise<void> => {
  const at = count;
  try {
    const asks = asked.map((a) => a.ask);
    const end = asks.filter((a) => a.what === "end").at(-1);
    const said = { page: PAGE, asks: asks.filter((a) => a.what !== "end") };
    // The rest goes with the end, as it could come too late by itself.
    await (end ? invoke("talk_end", { ...said, at: end.at }) : invoke("talk_asks", said, { headers: once() }));
    forgetsAsked(at);
  } catch (e) {
    // The native side refuses in words. Anything else, it may not have heard.
    if (typeof e === "string") forgetsAsked(at, e);
    else console.warn("the spoken conversation may not have heard:", e);
  }
};

let again: ReturnType<typeof setTimeout> | undefined;

/** Nothing may be asked for after the last, which could be to let go of
 *  holding to talk. */
const asksAgain = (after: number): void => {
  clearTimeout(again);
  again = setTimeout(() => {
    asksAgain(AGAIN_MS);
    void saysAsked();
  }, after);
};

const forgetsAsked = (upTo = count, refused?: string): void => {
  const settled = asked.filter((a) => a.ask.at <= upTo);
  asked = asked.filter((a) => a.ask.at > upTo);
  if (asked.length === 0) clearTimeout(again);
  settled.forEach((a) => (refused === undefined ? a.done() : a.isRefused(refused)));
};

/** The spoken conversation, now and each time it changes: null before any. */
export const followTalk = (heard: (view: TalkView | null) => void): Promise<void> =>
  invoke(
    "talk_follow",
    {
      page: PAGE,
      events: listening((view: TalkView | null) => {
        if (view?.phase === "ended") forgetsAsked();
        heard(view);
      }),
    },
    { headers: once() },
  );

/** Why a conversation can't begin; `ended`, the page ended it before that came. */
export interface TalkRefusal {
  code: "another" | "notOver" | "ended" | "missing" | "noSuch" | "noSound";
  /** A sentence to show. */
  words: string;
  /** The speech models it lacks, if it is for those. */
  missing: MissingModel[];
}

/** Begins to talk with `agent`, handing over the messages `held` for them.
 *  Listens all the while, unless it is said how. Rejects with a
 *  {@link TalkRefusal}. */
export const startTalk = (place: string, agent: string, held: Outbox, listens?: TalkListening, speaker?: string): Promise<void> => {
  forgetsAsked();
  return invoke("talk_start", { place, agent, held, listens, speaker, page: PAGE, at: count });
};

/** Ends the conversation begun last, and never one begun after this. What they
 *  still hold is left as not sent, unless that was to be dropped. */
export const endTalk = (): Promise<void> => asksTalk({ what: "end" });

/** Stops what is being said, and the agent. */
export const interruptTalk = (): Promise<void> => invoke("talk_interrupt", {}, { headers: once() });

export const muteTalk = (on: boolean): Promise<void> => asksTalk({ what: "mute", on });

/** The person taps for a paused conversation to go on. */
export const carryOnTalk = (): Promise<void> => invoke("talk_carry_on");

/** The person presses to talk, or lets go: `drops`, of what they said too. */
export const holdToTalk = (on: boolean, drops: boolean): Promise<void> => asksTalk({ what: "hold", on, drops });

/** Whether they are listened to all the while, or only as they press. */
export const listenAs = (how: TalkListening): Promise<void> => asksTalk({ what: "listen", how });

/** Where the phone is as it hears by its own microphone. */
export type Spot = "hand" | "table" | "car";

/** What iOS makes of the microphone's sound before Desk hears it, as the person
 *  chose for Desk; `without` where iOS has no such modes. */
export type MicrophoneMode = "without" | "standard" | "wideSpectrum" | "voiceIsolation";

/** Where the phone is, and what its sound goes by; `spot` is null where a
 *  headset's or a car's own microphone hears. */
export interface Setup {
  spot: Spot | null;
  route: "nowhere" | "phone" | "wired" | "bluetooth" | "car" | "other" | "handsFree" | "plugged";
  mode: MicrophoneMode;
}

/** A part of the test of a setup: whoever else is there, and the person
 *  reading, each as it is and over music. */
export type TestPart = "quiet" | "quiet-over-music" | "read" | "read-over-music";

/** A step of teaching Desk the person's voice, on the phone. */
export type TeachStep = Exclude<EnrolStep, "headset">;

/** What this phone knows of the person's voice, and never the voice itself. */
export interface MyVoice {
  /** Whether what is kept could be read: not while the phone is locked. */
  isRead: boolean;
  /** Whether what was kept can't be read any more: the voice is gone. */
  isLost: boolean;
  /** Whether the person wants only them to be heard. */
  isWanted: boolean;
  spot: Spot;
  /** When it was taught, in seconds since 1970. */
  taughtAt: number | null;
  setups: { setup: Setup; made: number; verdict: RoomVerdict }[];
  /** The steps read so far, of a voice being taught. */
  steps: TeachStep[];
  /** A test that goes on: how often the person was heard, and how many more
   *  times it takes at the least, reading as `next`, which is null once it is
   *  enough. */
  test: { setup: Setup | null; parts: TestPart[]; heard: { trials: number; more: number; next: TestPart | null } } | null;
  /** The microphone mode it last heard by, where iOS has any. */
  mode: MicrophoneMode | null;
  doing: { type: "nothing" } | { type: "opening" } | { type: "choosing" } | { type: "recording"; seconds: number } | { type: "working" };
}

export const followMyVoice = (heard: (mine: MyVoice) => void): Promise<void> => invoke("my_voice_follow", { events: listening(heard) }, { headers: once() });

export const wantMyVoice = (on: boolean): Promise<void> => invoke("my_voice_want", { on }, { headers: once() });

export const placePhone = (spot: Spot): Promise<void> => invoke("my_voice_spot", { spot }, { headers: once() });

/** Has iOS show its microphone modes, with the microphone on until the person
 *  chose one, or `stopVoice`. */
export const chooseMode = (): Promise<void> => invoke("my_voice_mode", {}, { headers: once() });

/** The same in a conversation, which has the microphone on. */
export const chooseTalkMode = (): Promise<void> => invoke("talk_modes");

/** Records a step of teaching: how many seconds of speech it had. This, and
 *  what follows it, rejects with what to tell the person, with "cancelled" once
 *  it was stopped, or with "notAllowed" where the iPhone keeps the microphone
 *  from Desk. */
export const teachVoice = (step: TeachStep): Promise<number> => invoke("my_voice_teach", { step }, { headers: once() });

/** Makes the voice of the steps read, in place of the one before. */
export const learnVoice = (): Promise<void> => invoke("my_voice_learn", {}, { headers: once() });

/** Records a part of the test of the setup the phone is in. */
export const testVoice = (part: TestPart): Promise<void> => invoke("my_voice_listen", { part }, { headers: once() });

/** Makes the result of the parts recorded. */
export const measureVoice = (): Promise<void> => invoke("my_voice_measure", {}, { headers: once() });

/** Ends a recording. What was recorded before it stays. */
export const stopVoice = (): Promise<void> => invoke("my_voice_stop");

/** Lets go of all that was recorded and not made anything of. */
export const dropVoice = (): Promise<void> => invoke("my_voice_cancel", {}, { headers: once() });

/** Forgets the voice, and every setup that was tested with it. */
export const forgetVoice = (): Promise<void> => invoke("my_voice_forget", {}, { headers: once() });

/** Sends what the person typed, in turn with what they say. */
export const typeInTalk = (message: Outgoing): Promise<void> => invoke("talk_typed", { message }, { headers: once() });

/** The page has read what the last conversation left in the outbox. */
export const tookBackTalk = (): Promise<void> => invoke("talk_taken_back");

/** How long a spoken message took to come to each step, in milliseconds from
 *  when the person stopped talking. */
export interface TalkTimes {
  on: string;
  words: number;
  decided: number;
  judged: number | null;
  sent: number | null;
  kept: number | null;
  firstWords: number | null;
  firstSentence: number | null;
  firstSound: number | null;
  /** Who made the first sentence, and how long that alone took. */
  voice: VoiceMaker | null;
  made: number | null;
  /** Who was asked first and couldn't, and how long that took on top. */
  tried: VoiceMaker | null;
  triedFor: number | null;
  isInterrupted: boolean;
}

/** One of the phone's own voices, which needs no computer. */
export interface VoiceHere {
  id: string;
  name: string;
  description: string;
}

export const voicesHere = (): Promise<VoiceHere[]> => invoke("voices_here");

/** How `voice` sounds, which `computer` has its provider make. */
export const sampleVoice = async (computer: string, voice: { provider: string; model?: string; voice?: string; speed: number }): Promise<Response> =>
  unframe(await invoke("voice_sample", { computer, voice: JSON.stringify(voice) }, { headers: once() }));

/** How one of the phone's own voices sounds. */
export const sampleVoiceHere = async (voice: string, speed: number): Promise<Response> => unframe(await invoke("voice_sample_here", { voice, speed }));

export const talkTimes = (): Promise<TalkTimes[]> => invoke("talk_times");
