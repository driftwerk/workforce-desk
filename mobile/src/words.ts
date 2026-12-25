import { bossHandles, sessionLine, shownState, waitsOnYou } from "../../src/floor/background";
import { since } from "../../src/floor/time";
import { nameOfHost } from "../../src/hubs/address";
import type { Session } from "../../src/hub/types";
import type { Computer, ConnectingEnd, LinkState, PairingEnd, Workspace, WorkspaceState } from "./native";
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

/** A workspace as the person knows it: its name, else what its address says. */
export const workspaceName = ({ name, address }: Pick<Workspace, "name" | "address">): string => name ?? nameOfHost(address);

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

export const CHATS_LATER = "Its chats come to this phone in the next version.";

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

const messages = (n: number): string => (n === 1 ? "1 message" : `${n} messages`);

/** What the person wrote an agent that its computer doesn't have. */
export const leftWords = (left: Outbox): string => {
  const theirs = left.filter(isTheirs).length;
  return theirs > 0 ? `${messages(theirs)} for you to look at` : `${messages(left.length)} waiting to send`;
};

/** What becomes of what the person wrote, as a computer goes. */
export const lostWords = ({ unsent, unsure }: { unsent: number; unsure: number }): string =>
  [
    ...(unsent > 0 ? [`${messages(unsent)} you wrote ${unsent === 1 ? "was" : "were"} never sent.`] : []),
    ...(unsure > 0 ? [`${messages(unsure)} you wrote may not have been sent.`] : []),
  ].join(" ");
