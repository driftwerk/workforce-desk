import type { WorkChannel } from "../chat/channels";
import type { ReadPoint } from "../hub/types";
import { readBy } from "../unread/badges";

// A boss's Work list, as its column shows it: main, then what needs you,
// what's at work, and what's done, each row saying in plain words where its
// work stands.

/** What a row's dot says. */
export type Tone = "working" | "blocked" | "done" | "idle";

/** A channel as its row shows it. */
export interface ChannelRow {
  anchor: string;
  title: string;
  line: string;
  tone: Tone;
  needs: number;
  /** It has something you haven't read: bold. */
  unread: boolean;
  /** How many messages of it you haven't read, where its hub counts them. */
  unreadCount: number;
  /** Its line is its turn's: thinking, or waiting for a slot. */
  live: "thinking" | "queued" | null;
}

/** The channels a Work list shows, in its groups: archived ones aside, and
 *  threads with no work of their own, which stay threads of the DM. */
export interface WorkGroups {
  needs: WorkChannel[];
  working: WorkChannel[];
  done: WorkChannel[];
}

/** A thread is a channel once it holds work. */
const isChannel = (c: WorkChannel): boolean => c.item !== null;

export const groupsOf = (channels: readonly WorkChannel[]): WorkGroups => {
  const listed = channels.filter((c) => isChannel(c) && c.state !== "archived");
  const open = listed.filter((c) => c.state === "open");
  return {
    needs: open.filter((c) => c.needs > 0),
    working: open.filter((c) => c.needs === 0),
    done: listed.filter((c) => c.state === "done"),
  };
};

/** Whether `g` lists anything: a boss's Work list shows once it does. */
export const hasWork = (g: WorkGroups): boolean => g.needs.length + g.working.length + g.done.length > 0;

/** The channel on `anchor` among `channels`, if it is one. */
export const listedIn = (channels: readonly WorkChannel[], anchor: string): WorkChannel | undefined =>
  channels.find((c) => c.anchor === anchor && isChannel(c));

/** How many of `channels` have a turn running. */
export const workingIn = (channels: readonly WorkChannel[]): number => channels.filter((c) => c.running).length;

/** The places ⌥↑ and ⌥↓ step through, in the order shown: main (null),
 *  then each channel, the done ones only while their group is open. */
export const stepsOf = (g: WorkGroups, doneOpen: boolean): (string | null)[] => [
  null,
  ...[...g.needs, ...g.working, ...(doneOpen ? g.done : [])].map((c) => c.anchor),
];

/** The place `by` steps from `at` among `steps`, staying at either end. */
export const stepped = (steps: readonly (string | null)[], at: string | null, by: 1 | -1): string | null => {
  const i = steps.indexOf(at);
  return steps[Math.min(steps.length - 1, Math.max(0, (i < 0 ? 0 : i) + by))] ?? null;
};

/** Channel `c`'s name, wherever it is shown. */
export const titleOf = (c: WorkChannel): string => c.title || "Untitled work";

const lowerFirst = (s: string): string => s.charAt(0).toLowerCase() + s.slice(1);

/** "thinking", with what its turn is doing when that says more. */
export const thinkingLine = (step: string | undefined): string =>
  step && step.toLowerCase() !== "thinking" ? `thinking · ${lowerFirst(step)}` : "thinking";

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** Why a paused channel waits, in plain words. */
const PAUSED_LINES: Record<string, string> = {
  stop: "stopped",
  global_stop: "stopped",
  failing: "paused · its turns kept failing",
  channels: "paused while channels are off",
  plan: "paused at your plan's limit",
  limit: "paused at your limit",
  budget: "paused · its budget is spent",
  runaway: "paused · it ran far more turns than usual",
};

const pausedLine = (why: string): string => PAUSED_LINES[why] ?? "paused";

/** The later of two read points, either of which may be missing. */
const laterOf = (a: ReadPoint | null | undefined, b: ReadPoint | null | undefined): ReadPoint | null =>
  a && b ? (readBy(a.at, b) ? b : a) : (a ?? b ?? null);

/** How many of `c`'s messages are unread, read through `seen`: none once
 *  that has passed the newest its hub counted. */
const unreadIn = (c: WorkChannel, seen: ReadPoint | null): number => (c.unread && !readBy(c.unread.last?.at, seen) ? c.unread.count : 0);

/** Channel `c`'s row: `step` is what its own turn is doing while it runs
 *  here, `read` how far you've read it here (its hub's point counts too,
 *  whichever is later), and `working` how many channels' turns run. */
export const rowOf = (c: WorkChannel, { step, read, working }: { step: string | undefined; read: ReadPoint | undefined; working: number }): ChannelRow => {
  const seen = laterOf(read, c.read);
  const unreadCount = unreadIn(c, seen);
  const thinking = step !== undefined || c.running;
  const queued = !thinking && c.queued;
  const busy = c.sessions.filter((x) => x.state === "working").length;
  const line = thinking
    ? thinkingLine(step)
    : queued
      ? `queued · ${plural(working, "channel is", "channels are")} working`
      : c.paused
        ? pausedLine(c.paused)
        : c.state === "done"
          ? (c.doneEvidence ?? "done")
          : c.needs > 0
            ? `${plural(c.needs, "question", "questions")} for you`
            : busy
              ? `${plural(busy, "session", "sessions")} at work`
              : "nothing running";
  return {
    anchor: c.anchor,
    title: titleOf(c),
    line,
    tone: c.needs > 0 ? "blocked" : thinking || busy ? "working" : c.state === "done" ? "done" : "idle",
    needs: c.needs,
    unread: c.unread ? unreadCount > 0 : !!c.lastAt && !readBy(c.lastAt, seen),
    unreadCount,
    live: thinking ? "thinking" : queued ? "queued" : null,
  };
};

/** A place ⌘K can jump to in a Work list: main (null) or a channel. */
export interface Jump {
  anchor: string | null;
  title: string;
  group: string;
}

/** The places in Work list `g` whose title has `q` in it, any case, in
 *  the order the list shows them: all of them for nothing typed. */
export const jumpsOf = (g: WorkGroups, q: string): Jump[] => {
  const want = q.trim().toLowerCase();
  const of = (group: string) => (c: WorkChannel): Jump => ({ anchor: c.anchor, title: titleOf(c), group });
  return [
    { anchor: null, title: "Main", group: "Main" },
    ...g.needs.map(of("Needs you")),
    ...g.working.map(of("Working")),
    ...g.done.map(of("Done")),
  ].filter((j) => j.title.toLowerCase().includes(want));
};

/** Where a channel stands, as the chip in its header says it. */
export interface StateChip {
  label: string;
  tone: "working" | "blocked" | "done" | "idle";
  live: boolean;
}

/** Channel `c`'s chip: `thinking` while its turn runs. */
export const chipOf = (c: WorkChannel, thinking: boolean): StateChip =>
  c.state === "archived"
    ? { label: "Archived", tone: "idle", live: false }
    : c.state === "done"
      ? { label: "Done", tone: "done", live: false }
      : c.paused
        ? { label: c.paused === "stop" || c.paused === "global_stop" ? "Stopped" : "Paused", tone: "idle", live: false }
        : c.needs > 0
          ? { label: "Needs you", tone: "blocked", live: false }
          : thinking
            ? { label: "Thinking", tone: "working", live: true }
            : c.queued
              ? { label: "Queued", tone: "idle", live: false }
              : { label: "Open", tone: "idle", live: false };

/** A PR as a fact says it: "PR #612" for `owner/repo#612` or a pull's
 *  address, else as the hub has it. */
export const prLabel = (pr: string): string => {
  const n = /(?:#|\/pull\/)(\d+)\/?$/.exec(pr.trim())?.[1];
  return n ? `PR #${n}` : pr.trim();
};

/** What a channel asks you, as main's line says it: first, or after the
 *  updates folded before it. */
const NEEDS = /^(\d+ updates · last: )?needs you: /;

/** Main's line pointing to a channel, as the hub writes it ("#Title ·
 *  what it said", "#Title · needs you: …"): the channel's name, and what it
 *  says of it, `title` its name where the list has it. */
export const pointerOf = (text: string, title: string | undefined): { name: string; what: string; needs: boolean } => {
  const said = text.trim();
  const named = title !== undefined && said.startsWith(`#${title} · `) ? `#${title}`.length : said.startsWith("#") ? said.indexOf(" · ") : -1;
  const name = named > 0 ? said.slice(1, named) : (title ?? "");
  const rest = named > 0 ? said.slice(named + 3) : said;
  return { name, what: rest.replace(NEEDS, "$1"), needs: NEEDS.test(rest) };
};

/** The hub's two answers on its card offering to move your words to a
 *  channel. */
export const MOVE = "Move it there";
export const KEEP = "Keep here";

/** Whether `item` offers to move your words to a work channel: as the hub
 *  says, else, from a hub that doesn't, by its two answers. */
export const offersMove = (item: { kind?: string; options?: readonly (string | { label: string })[] }): boolean =>
  item.kind !== undefined
    ? item.kind === "move"
    : item.options?.length === 2 && item.options.map((o) => (typeof o === "string" ? o : o.label)).join("\n") === `${MOVE}\n${KEEP}`;
