import type { WorkChannel } from "../chat/channels";
import type { HubMessage } from "../chat/history";
import { useChat } from "../chat/store";
import { splitKey, threadKey } from "../chat/thread";
import type { DeliveryKind } from "../chat/types";
import { openDmThread } from "../rooms/openThread";
import { isWorkChannel, titleOf, workChannelOn } from "../threads/channels";
import { knownChannels } from "../threads/oldChannels";
import { bare } from "../threads/summary";
import { chatAgent, knownThreadNow, parentOpenIn, selectThread, threadSummary, useThreads } from "../threads/store";
import { newsOf } from "./updates";

// A boss's old work channels, by voice: what's said to it goes to the one
// open in the Threads view, a switch command opens another there, and what
// another tells you is announced by its name.

/** The conversation of boss `base` what's said to it aloud goes to: its
 *  old work channel open beside its chat, else main. */
export const spokenIn = (base: string): string => {
  const anchor = chatAgent() === base ? parentOpenIn(base)(useThreads.getState()) : undefined;
  const channel = anchor ? workChannelOn(knownChannels(base), anchor) : undefined;
  return channel ? threadKey(base, channel.anchor) : base;
};

/** Shows boss `base`'s old work channel on `anchor` in the Threads view;
 *  null goes back to main, closing the one open. */
export const showSpoken = (base: string, anchor: string | null): void => {
  if (anchor !== null) return openDmThread(base, anchor);
  if (parentOpenIn(base)(useThreads.getState())) selectThread(null);
};

/** `text` in plain lower-case words, as it's matched. */
const wordsOf = (text: string): string =>
  text
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

const SWITCH = /^(?:(?:ok|okay|please|now)\s+)*(?:(?:switch|go|move|jump|change|take me)(?:\s+back)?|back)\s+to\s+(?:the\s+)?(.+?)(?:\s+(?:channel|please))*$/;
const MAIN = new Set(["main", "main chat", "main conversation"]);

/** A place a switch command can go: main (null) or a work channel. */
export interface Place {
  anchor: string | null;
  title: string;
}

/** Main, then boss's work channels among `channels`, as its Work list
 *  ordered them: what needs you, what's at work, then what's done. */
const placesOf = (channels: readonly WorkChannel[]): Place[] => {
  const listed = channels.filter((c) => isWorkChannel(c) && c.state !== "archived");
  const open = listed.filter((c) => c.state === "open");
  return [
    { anchor: null, title: "Main" },
    ...[...open.filter((c) => c.needs > 0), ...open.filter((c) => c.needs === 0), ...listed.filter((c) => c.state === "done")].map((c) => ({ anchor: c.anchor, title: titleOf(c) })),
  ];
};

/** What a switch command asks for: the one place it names, or the places
 *  it could be. */
export type SwitchAsked = { to: Place } | { among: Place[] };

/** The place among `channels`, boss's Work list, that `text` asks to
 *  switch to ("switch to billing export", "back to main"): by its whole
 *  title, else the titles it starts, else those with all its words, in the
 *  order the list shows them. None when `text` asks for no switch, or for
 *  a place the list hasn't: it's for the boss. */
export const switchAsked = (text: string, channels: readonly WorkChannel[]): SwitchAsked | null => {
  const asked = SWITCH.exec(wordsOf(text))?.[1];
  if (!asked) return null;
  const [main, ...places] = placesOf(channels);
  if (MAIN.has(asked)) return { to: main! };
  const titled = places.map((place) => ({ place, words: wordsOf(place.title) }));
  const wanted = asked.split(" ");
  const tiers = [
    titled.filter((t) => t.words === asked),
    titled.filter((t) => t.words.startsWith(asked)),
    titled.filter((t) => wanted.every((w) => t.words.split(" ").includes(w))),
  ];
  const found = tiers.find((tier) => tier.length)?.map((t) => t.place) ?? [];
  return found.length === 1 ? { to: found[0]! } : found.length ? { among: found } : null;
};

/** What's said of a switch to `asked`. */
export const switchSaid = (asked: SwitchAsked): string =>
  "to" in asked
    ? asked.to.anchor === null
      ? "Back in main."
      : `Now in ${asked.to.title}.`
    : `Which one: ${asked.among
        .map((p) => p.title)
        .join(", ")
        .replace(/, ([^,]*)$/, " or $1")}?`;

/** The ids of boss `base`'s rows in main that are your words moved to a
 *  work channel. */
export const movedRows = (base: string): ReadonlySet<string> =>
  new Set((useChat.getState().histories[base]?.messages ?? []).filter((m) => m.moved).map((m) => m.id));

/** The work channel of boss `base` your words `text` in main were moved
 *  to, by a row of main not among `kept`, where they were and it's listed. */
export const movedTo = (base: string, text: string, kept: ReadonlySet<string>): WorkChannel | undefined => {
  const { histories, channels } = useChat.getState();
  const row = histories[base]?.messages.find((m) => m.moved && !kept.has(m.id) && m.content.trim() === text.trim());
  return row && channels[base]?.find((c) => c.conversation === row.moved);
};

/** What boss `base`'s thread on `anchor`, conversation `key`, is called: as
 *  its row in the list names it, else from the words loaded of it. */
const threadName = (base: string, key: string, anchor: string): string | null => {
  const { histories } = useChat.getState();
  const named = threadSummary(knownThreadNow(base, anchor), histories[base]?.messages.find((m) => m.id === anchor), histories[key]?.messages);
  return (named && bare(named.short)) || null;
};

/** What's announced of `said`, delivered as `kind` in boss `base`'s
 *  conversation `key` while you're talking with it in another: what needs
 *  you, by the conversation's name with its question, and a word of its
 *  own to you that notifies, by name alone. None for the rest. */
export const announcement = (base: string, key: string, kind: DeliveryKind, said: HubMessage, text: string): string | null => {
  const anchor = splitKey(key).parent ?? null;
  const name = anchor === null ? "Main" : (threadName(base, key, anchor) ?? "One of your threads");
  if (newsOf(kind, said)?.includes("needs_you")) return `${name} needs you. ${text}`;
  return said.mark?.told && said.mark.notify ? `${name} has an update.` : null;
};
