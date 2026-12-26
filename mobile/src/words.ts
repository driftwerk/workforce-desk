import { bossHandles, sessionLine, shownState, waitsOnYou } from "../../src/floor/background";
import { since } from "../../src/floor/time";
import type { Session } from "../../src/hub/types";
import type { Computer, ConnectingEnd, Fate, FetchOver, FetchStep, LinkState, NetworkKind, PairingEnd, SpeechModel, SpeechModels, Stopped, Workspace, WorkspaceState } from "./native";
import { isTheirs, type Outbox } from "./outbox";

export const seenWords = ({ seenAt }: Pick<Computer, "seenAt">, now = Date.now()): string => {
  const ago = since(seenAt, now);
  if (!ago) return "Not seen yet";
  return ago === "just now" ? "Last seen just now" : `Last seen ${ago} ago`;
};

/** A session's line; what it was, when its computer hasn't said since. */
export const lineOf = (s: Session, fresh: boolean): string => {
  if (fresh) return sessionLine(s);
  if (waitsOnYou(s)) return "Was waiting for you";
  return isBusy(s) ? "Was working" : sessionLine(s);
};

export const isBusy = (s: Session): boolean => ["working", "starting"].includes(shownState(s)) || bossHandles(s);

/** A computer's link in a word or two, beside its name. */
export const linkWords = (c: Computer, now = Date.now()): string => {
  const words: Partial<Record<LinkState, string>> = {
    online: "Online",
    connecting: "Connecting…",
    refused: "Not accepting this phone",
    updatePhone: "Update this app",
    updateDesk: "Update Desk there",
    removed: "Disconnected",
  };
  return words[c.link] ?? seenWords(c, now);
};

/** What the person is told of a computer that can't be reached, and what
 *  they can do. */
export interface Trouble {
  title: string;
  text: string;
  retry: boolean;
}

/** None while it's online, or still being reached. */
export const troubleWith = (c: Computer, now = Date.now()): Trouble | null => {
  switch (c.link) {
    case "offline":
      return { title: "You’re offline", text: "This is what Desk last knew.", retry: false };
    case "asleep":
      return { title: `${c.name} is asleep or off`, text: `Nothing is lost. Anything you send waits on this phone until it’s back. ${seenWords(c, now)}.`, retry: true };
    case "unreachable":
      return { title: `Can’t reach ${c.name}`, text: "The relay between you isn’t answering. Desk keeps trying.", retry: true };
    case "refused":
      return { title: `${c.name} isn’t accepting this phone`, text: "Look in Desk there: Settings, then Phones.", retry: true };
    case "updatePhone":
      return { title: "This app is too old", text: `Update it to reach ${c.name} again.`, retry: false };
    case "updateDesk":
      return { title: `Desk on ${c.name} is too old`, text: "Update Desk there, then try again.", retry: true };
    default:
      return null;
  }
};

/** Why pairing ended, and whether scanning again may help. */
export const PAIRING_ENDS: Record<Exclude<PairingEnd, "cancelled">, { title: string; text: string }> = {
  noCamera: { title: "Desk can’t use the camera", text: "Allow it in the iPhone’s Settings, then come back." },
  notACode: { title: "That isn’t a Desk code", text: "In Desk on your computer, open Settings, then Phones, then Connect a phone." },
  expired: { title: "That code has run out", text: "A code works once, for two minutes. Make a new one on your computer." },
  declined: { title: "Your computer said no", text: "Someone chose Don’t allow there. Make a new code to try again." },
  late: { title: "Nobody allowed it in time", text: "Your computer waits ten minutes for someone to answer. Make a new code to try again." },
  offline: { title: "You’re offline", text: "Connect to Wi-Fi or mobile data, then scan the code again." },
  unreachable: { title: "Can’t reach your computer", text: "The relay between you didn’t answer. Try again in a moment." },
  updatePhone: { title: "This app is too old", text: "Update it, then scan the code again." },
  updateDesk: { title: "Desk on your computer is too old", text: "Update it, then make a new code." },
  failed: { title: "Something went wrong", text: "Nothing was connected. Make a new code and try again." },
};

/** Where a workspace stands, beside its name. */
export const WORKSPACE_STATES: Record<WorkspaceState, string> = {
  checking: "Connecting…",
  connected: "Connected",
  signedOut: "Connect it again",
  offline: "You’re offline",
  unreachable: "Can’t be reached",
  unwell: "Not working just now",
};

export const personWords = ({ person }: Pick<Workspace, "person">): string => (person ? `Connected as ${person}.` : "Connected.");

/** What the person is told of a workspace that can't be used. */
export const workspaceTrouble = (state: WorkspaceState): string | null => {
  switch (state) {
    case "signedOut":
      return "It no longer lets this phone in. Connect it again: its name and place here stay.";
    case "offline":
      return "You’re offline. This phone reconnects by itself.";
    case "unreachable":
      return "It isn’t answering. Check that you’re on the network it needs, such as your company’s VPN.";
    case "unwell":
      return "It answered, but something is wrong there. You’re still connected. Try again in a moment.";
    default:
      return null;
  }
};

/** Why a workspace wasn't connected; `again` when asking it once more may
 *  help. */
export const CONNECTING_ENDS: Record<ConnectingEnd, { title: string; text: string; again: boolean }> = {
  notAnAddress: { title: "That isn’t a workspace address", text: "Type the one your team opens in the browser, like hub.example.com.", again: false },
  notSecure: { title: "That address isn’t secure", text: "This phone connects only to addresses that start with https. Ask your admin for that one.", again: false },
  closed: { title: "It doesn’t let new devices in", text: "Ask its admin to turn on device pairing. Check the address too.", again: true },
  tooMany: { title: "Too many tries just now", text: "Wait a few minutes, then try again.", again: true },
  down: { title: "The workspace isn’t working just now", text: "Something is wrong there. Try again in a moment.", again: true },
  notAWorkspace: { title: "That doesn’t look like a workspace", text: "Something answered there, but not as a workspace does. Check the address.", again: true },
  tooOld: { title: "That workspace is too old", text: "It can’t let a phone in from the browser yet. Ask its admin to update it.", again: true },
  offline: { title: "You’re offline", text: "Connect to Wi-Fi or mobile data, then try again.", again: true },
  unreachable: { title: "Can’t reach that workspace", text: "Check the address, and that you’re on the network it needs, such as your company’s VPN.", again: true },
  refused: { title: "This phone was turned down", text: "Someone chose not to let it in. If that wasn’t meant, try again.", again: true },
  expired: { title: "The code has run out", text: "It wasn’t allowed in time. Try again to get a new code.", again: true },
  used: { title: "That code was already used", text: "If that wasn’t you, tell the workspace’s admin. Try again to get a new code.", again: true },
  failed: { title: "Something went wrong", text: "This phone couldn’t keep what it needs to connect. Try again.", again: true },
};

/** Why none of a computer's workspaces was connected. */
export const STOPPED: Record<Stopped, { title: string; text: string }> = {
  deskOld: { title: "Desk there is too old for this", text: "Desk on your computer is too old to connect its workspaces for you. Update it there to skip this." },
  deskClosed: { title: "Desk isn’t open there", text: "Open Desk on your computer, then try again." },
  unreachable: { title: "Can’t reach your computer", text: "Check that it’s awake and online, then try again." },
  declined: { title: "You turned it down there", text: "Nothing was connected. If that wasn’t meant, try again." },
  open: { title: "Desk still has a question open", text: "Answer it on your computer, then try again." },
  wait: { title: "Desk won’t ask again just yet", text: "Someone chose Cancel on your computer, so Desk waits before it asks again." },
  often: { title: "Too many tries", text: "This phone asked your computer too often." },
  late: { title: "Nobody allowed it in time", text: "Your computer waits five minutes for you. Try again when you’re at it." },
  failed: { title: "Something went wrong", text: "Nothing was connected. Try again." },
};

const LATER = "To connect them later, go to Settings, then Workspaces.";

/** The same in a line, where the computer itself was just connected. */
export const NOT_THROUGH: Record<Stopped, string> = {
  deskOld: "Its workspaces aren’t connected yet: Desk there is too old to connect them. Update it, then go to Settings, then Workspaces.",
  deskClosed: `Its workspaces aren’t connected yet: Desk isn’t open there. ${LATER}`,
  unreachable: `Its workspaces aren’t connected yet: it stopped answering. ${LATER}`,
  declined: `Its workspaces aren’t connected yet: you turned that down there. ${LATER}`,
  open: `Its workspaces aren’t connected yet: Desk there has another question open. ${LATER}`,
  wait: `Its workspaces aren’t connected yet: someone chose Cancel there, so Desk waits before it asks again. ${LATER}`,
  often: `Its workspaces aren’t connected yet: this phone asked too often. ${LATER}`,
  late: `Its workspaces aren’t connected yet: nobody allowed it in time. ${LATER}`,
  failed: `Its workspaces aren’t connected yet: something went wrong. ${LATER}`,
};

const waitWords = (seconds: number): string => {
  if (seconds <= 90) return `${seconds} second${seconds === 1 ? "" : "s"}`;
  return `${Math.ceil(seconds / 60)} minutes`;
};

/** Those words, with how long to wait where the computer said. */
export const stoppedWords = (why: Stopped, waitSecs: number | null): { title: string; text: string } => {
  const { title, text } = STOPPED[why];
  return { title, text: waitSecs ? `${text} Try again in ${waitWords(waitSecs)}.` : text };
};

/** What came of a workspace, and whether signing in there may do instead. */
export const FATES: Record<Fate, { text: string; signIn: boolean }> = {
  waiting: { text: "Connecting…", signIn: false },
  connected: { text: "Connected", signIn: false },
  signInThere: { text: "It wants you to sign in on this phone.", signIn: true },
  adminsOnly: { text: "Only its admins can connect devices. Ask one of them.", signIn: false },
  suspended: { text: "Your account there is suspended. Ask an admin.", signIn: false },
  deskSignedOut: { text: "Desk on your computer was signed out there.", signIn: true },
  changed: { text: "Your computer isn’t connected to it there any more.", signIn: true },
  limited: { text: "Too many tries. Wait a few minutes.", signIn: true },
  tooMany: { text: "It has as many phones from your computer as it takes. Remove one in Desk there, or sign in here.", signIn: true },
  deskCantReach: { text: "Your computer can’t reach it right now. If this phone can, sign in here.", signIn: true },
  unreachable: { text: "This phone can’t reach it right now.", signIn: false },
  late: { text: "That took too long.", signIn: true },
  failed: { text: "This phone couldn’t keep what it needs to connect.", signIn: true },
};

const MEGABYTE = 1_000_000;

/** A size as the iPhone's own Settings say it, never broken over two lines. */
export const sizeWords = (bytes: number): string => {
  const megabytes = bytes / MEGABYTE;
  return `${megabytes < 10 ? Number(megabytes.toFixed(1)) : Math.round(megabytes)}\u00a0MB`;
};

/** What a speech model does for the person. */
export const MODEL_WORDS: Record<SpeechModel["does"], string> = {
  notices: "Notices when you speak",
  understands: "Turns what you say into words",
  speaks: "Speaks the answers",
};

/** What is still to come of a set. */
export const toFetch = ({ bytes, here }: Pick<SpeechModels, "bytes" | "here">): string => sizeWords(bytes - here);

export const fetchedWords = ({ bytes, here }: Pick<SpeechModels, "bytes" | "here">): string => `${Math.floor(here / MEGABYTE)} of ${sizeWords(bytes)}`;

const COSTLY = {
  mobile: "You’re on mobile data.",
  limited: "You’re on a personal hotspot, or in Low Data Mode.",
} as const;

/** Why a set isn't being fetched, and whether asking again may help. */
export const pausedWords = (step: Extract<FetchStep, { type: "waiting" | "stopped" }>, network: NetworkKind, over: FetchOver): { title: string; text: string; again: boolean } => {
  if (step.type === "waiting")
    switch (step.why) {
      case "offline":
        return { title: "Paused: you’re offline", text: `It goes on by itself once you’re ${over === "mobile" ? "back online" : "on Wi-Fi"}.`, again: false };
      case "costly":
        return network === "limited"
          ? { title: "Paused: this network may cost you", text: `${COSTLY.limited} It goes on by itself on another Wi-Fi.`, again: false }
          : { title: "Paused until you’re on Wi-Fi", text: `${COSTLY.mobile} It goes on by itself on Wi-Fi.`, again: false };
      case "lost":
        return { title: "Paused: the connection was lost", text: "Desk keeps trying, and goes on from where it stopped.", again: true };
    }
  switch (step.why.type) {
    case "full":
      return { title: "This phone is too full", text: `Free ${sizeWords(Math.ceil(step.why.more / MEGABYTE) * MEGABYTE)} more, then come back. What is already here stays.`, again: true };
    case "damaged":
      return { title: "What came wasn’t right", text: "Desk didn’t keep it. Try again, on another network if you can.", again: true };
    case "gone":
      return { title: "Desk’s voice isn’t where it was", text: "Update this app, then try again.", again: true };
    case "refused":
      return { title: "Desk’s voice can’t be fetched now", text: "Its server turned this phone away. What is already here stays. Try again later.", again: true };
    case "untrusted":
      return { title: "This network got in the way", text: "Desk couldn’t connect securely. If this Wi-Fi asks you to sign in, do that first, or use another network.", again: true };
    case "failed":
      return { title: "Something went wrong on this phone", text: "What is already here stays. Try again.", again: true };
  }
};

/** How a set can be fetched over `network`: what it costs, and what the
 *  person can choose. */
export const fetchChoices = (network: NetworkKind): { note: string | null; wait: string; anyway: { words: string; over: FetchOver } | null } => {
  switch (network) {
    case "free":
      return { note: null, wait: "Fetch it", anyway: null };
    case "none":
      return { note: "You’re offline.", wait: "Fetch it once I’m on Wi-Fi", anyway: null };
    case "mobile":
      return { note: COSTLY.mobile, wait: "Fetch it once I’m on Wi-Fi", anyway: { words: "Use mobile data", over: "mobile" } };
    case "limited":
      return { note: COSTLY.limited, wait: "Wait for another network", anyway: { words: "Fetch it over this one", over: "limited" } };
  }
};

/** Where a set stands, in a few words beside its name. */
export const standWords = (set: SpeechModels): string => {
  switch (set.step.type) {
    case "missing":
      return `${toFetch(set)} to fetch`;
    case "fetching":
    case "settling":
      return `Fetching, ${fetchedWords(set)}`;
    case "waiting":
      return "Fetching is paused";
    case "stopped":
      return "Couldn’t be fetched";
    case "ready":
      return "On this phone";
  }
};

const messages = (n: number): string => (n === 1 ? "1 message" : `${n} messages`);

/** What the person wrote an agent that isn't there yet. */
export const leftWords = (left: Outbox): string => {
  const theirs = left.filter(isTheirs).length;
  return theirs > 0 ? `${messages(theirs)} for you to look at` : `${messages(left.length)} waiting to send`;
};

/** What becomes of what the person wrote, as a place goes. */
export const lostWords = ({ unsent, unsure }: { unsent: number; unsure: number }): string =>
  [
    ...(unsent > 0 ? [`${messages(unsent)} you wrote ${unsent === 1 ? "was" : "were"} never sent.`] : []),
    ...(unsure > 0 ? [`${messages(unsure)} you wrote may not have been sent.`] : []),
  ].join(" ");
