import { clock } from "../floor/time";
import type { Item, ItemKind, Refresh, StreamKey, UsedBy, Wire } from "./api";
import type { FeedState } from "./feeds";

// The Library in words: an item's status, what it's wired to, where it's
// used and how its data stands. Never an id.

export type StatusTone = "done" | "working";

/** An item's status as its pill says it, and the pill's tone. */
export const statusOf = (item: Pick<Item, "status" | "version" | "published" | "builtin">): { text: string; tone: StatusTone } =>
  item.builtin
    ? { text: "Built in", tone: "done" }
    : item.status === "draft" || item.published === null
      ? { text: "Draft", tone: "working" }
      : { text: item.version > item.published ? "Published, with draft changes" : "Published", tone: "done" };

/** Whether Publish has something to publish: a draft, or changes newer
 *  than what's published. */
export const canPublish = (item: Pick<Item, "status" | "version" | "published">): boolean =>
  item.status === "draft" || item.published === null || item.version > item.published;

const UNITS: readonly [number, string][] = [
  [86_400, "day"],
  [3_600, "hour"],
  [60, "minute"],
  [1, "second"],
];

/** A span of seconds in its largest whole unit: "an hour" is "hour" alone,
 *  so it reads "every hour"; "15 minutes" else. */
export const span = (secs: number): string => {
  const [size, unit] = UNITS.find(([s]) => secs >= s && secs % s === 0) ?? UNITS[UNITS.length - 1]!;
  const n = Math.max(1, Math.round(secs / size));
  return n === 1 ? unit : `${n} ${unit}s`;
};

/** How often a feed's data is fetched again. */
export const refreshText = (r: Refresh): string =>
  r.mode === "live" ? `live, every ${span(r.every_secs)}` : r.mode === "every" ? `every ${span(r.every_secs)}` : `when opened, if older than ${span(r.max_age_secs)}`;

/** One row of Wired to: what it is, and how. */
export interface WireRow {
  name: string;
  how: string;
}

const STREAMS: Record<StreamKey, string> = {
  sessions: "the sessions at work for you",
  needs: "what waits on you",
  plans: "your plans’ usage",
  pipelines: "the pipelines you can see",
  agenda: "your calendars",
  timeline: "your day’s work",
  activity: "what happened on your Desk",
};

/** How a feed the hub serves itself is read. */
const LIVE = "live, as whoever looks";

/** `w` as a row of Wired to, a hub named as `hubName` names it. */
export const wireRow = (w: Wire, hubName: (hubId: string) => string): WireRow => {
  if (w.kind === "tool") return { name: `Reads with ${w.tool}`, how: refreshText(w.refresh) };
  if (w.kind === "stream") return { name: `This workspace’s own: ${STREAMS[w.stream]}`, how: LIVE };
  if (w.kind === "linked") return { name: `Shows a feed on ${hubName(w.hub)}`, how: "read there by Desk, as you" };
  if (w.kind === "action") return { name: `Action: ${w.label}`, how: [w.tool, w.undo ? `undone with ${w.undo}` : "can’t be undone"].join(" · ") };
  if (w.name === null) return { name: "A feed that was removed from the Library", how: "" };
  const feed = `Feed: ${w.name}`;
  return {
    name: w.input ? `Input “${w.input}”: ${feed}` : feed,
    how: w.stream
      ? `this workspace · ${LIVE}`
      : [w.tool, w.refresh && refreshText(w.refresh), w.linked && `linked from ${hubName(w.linked.hub)}`].filter(Boolean).join(" · "),
  };
};

export const NOUN: Record<UsedBy["kind"], [string, string]> = { feed: ["feed", "feeds"], widget: ["widget", "widgets"], app: ["app", "apps"], dashboard: ["dashboard", "dashboards"] };

const count = (n: number, kind: UsedBy["kind"]): string => `${n} ${NOUN[kind][n === 1 ? 0 : 1]}`;

/** "2 widgets and 1 app": how many of each kind, widgets first. */
const counted = (used: readonly UsedBy[]): string =>
  (["widget", "app", "feed", "dashboard"] as const)
    .map((k) => [k, used.filter((u) => u.kind === k).length] as const)
    .filter(([, n]) => n > 0)
    .map(([k, n]) => count(n, k))
    .join(" and ");

/** Where `item` is used, said in full for its details. */
export const usedByText = (item: Pick<Item, "kind" | "used_by">): string => {
  const names = item.used_by.map((u) => u.name).join(", ");
  if (item.kind === "feed") return item.used_by.length ? `Shown by ${counted(item.used_by)}: ${names}` : "No widget shows it yet";
  return item.used_by.length ? `On ${counted(item.used_by)}: ${names}` : "Not on a dashboard yet";
};

/** Where `item` is used, said short for its card. */
export const usedShort = (item: Pick<Item, "kind" | "used_by">): string =>
  item.kind === "feed"
    ? item.used_by.length
      ? `shown by ${counted(item.used_by)}`
      : "not shown yet"
    : item.used_by.length
      ? `on ${counted(item.used_by)}`
      : "not on a dashboard yet";

/** What else deleting `item` does, said after "It leaves your Library". */
export const deleteEffect = (item: Pick<Item, "kind" | "used_by">): string => {
  if (!item.used_by.length) return "";
  return item.kind === "feed" ? ", and the widgets that show it lose their data" : `, and ${counted(item.used_by)} will say it was removed`;
};

const sourceName = (w: Wire): string | null =>
  w.kind === "stream" || (w.kind === "feed" && w.stream) ? "this workspace" : w.kind !== "action" && "tool" in w ? w.tool : null;

/** Where an item's data comes from, each once: its tools ("datadog.metrics_query
 *  + github.runs"), or this workspace for what it serves itself. */
export const sourceOf = (wired: readonly Wire[]): string =>
  [...new Set(wired.map(sourceName).filter((t): t is string => !!t))].join(" + ");

const sentence = (s: string): string => (/[.!?…]$/.test(s.trim()) ? s.trim() : `${s.trim()}.`);

/** How a feed's data stands, when there's something to say: fetching, its
 *  last fetch failed, its hub (called `unreachable`) can't be reached, or
 *  it's yours alone. */
export const feedLine = (feed: FeedState | undefined, unreachable: string | null): string | null => {
  const had = feed?.frame && feed.fetched_at ? ` Showing what it had at ${clock(feed.fetched_at)}.` : "";
  if (unreachable !== null) return `${unreachableText(unreachable)}${had}`;
  if (!feed) return null;
  if (feed.missing) return "This feed was removed from the Library.";
  if (feed.error) return `${sentence(feed.error)}${had}`;
  if (feed.refreshing) return "Fetching…";
  if (feed.sealed) return "Only you can see this; it reads your own data.";
  return null;
};

/** That hub `hub` (its name) can't be reached. */
export const unreachableText = (hub: string): string => `Can’t reach ${hub} right now.`;

/** What a hub is called that Desk no longer has. */
export const UNLINKED_HUB = "a hub Desk isn’t linked to any more";

/** That a feed's data is on a hub Desk no longer has. */
export const UNLINKED_LINE = `Its data is on ${UNLINKED_HUB}.`;

/** What a new item is asked of Desk with, in words. */
export const makeAsk = (kind: ItemKind): string =>
  `I’d like a new ${NOUN[kind][0]} for my Library. Ask me what it should show and where its data comes from, then make it.`;

/** What a widget of your own, made from `item` that the hub called `hub`
 *  comes with, is asked of Desk with. */
export const ownAsk = (item: Pick<Item, "kind" | "name">, hub: string): string =>
  `I’d like a ${NOUN[item.kind][0]} of my own in my Library on ${hub}, made from “${item.name}”, which comes with that workspace. Ask me what mine should show differently, then make it.`;

/** What a change to `item`, kept on the hub called `hub`, is asked of
 *  Desk with. */
export const changeAsk = (item: Pick<Item, "kind" | "name">, hub: string): string =>
  `I’d like to change the ${NOUN[item.kind][0]} “${item.name}” in my Library on ${hub}. Ask me what to change, then change it.`;
