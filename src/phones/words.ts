import { whenText } from "../machines/words";

/** What the switch over a phone lets it do, and what it doesn't promise off:
 *  an agent a phone writes to may still work on what it says. */
export const MAY_RUN = "Start work and type in terminals";
export const MAY_RUN_ON = "It can then do anything you can on this computer.";
export const MAY_RUN_OFF = "It can still read, answer and send messages, and an agent may act on what it’s sent.";
export const ALL_MAY_RUN = "Let phones start work and type in terminals";
export const ALL_MAY_RUN_ON = "On, each phone goes by its own switch above.";
export const ALL_MAY_RUN_OFF = "Off for every phone, whatever its own switch says. They can still read, answer and send messages, and an agent may act on what it’s sent.";

/** The hub keeps a connected phone's time every five minutes. */
const NOW_MS = 6 * 60_000;

/** When a phone was last here, and since when it is connected. */
export const seenText = (phone: { pairedAt: string; lastSeenAt: string | null }, now: number = Date.now()): string => {
  const since = `connected ${new Date(phone.pairedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}`;
  if (!phone.lastSeenAt) return `Not used yet · ${since}`;
  const at = Date.parse(phone.lastSeenAt);
  return `Last seen ${now - at < NOW_MS ? "just now" : whenText(at, now)} · ${since}`;
};

/** Time left, as a clock says it: "1:45". */
export const clock = (seconds: number): string => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
