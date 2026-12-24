import type { Cell, FeedFrame } from "@workforce/rich";
import type { HubAccount } from "../chat/types";
import { LIBRARY_FEATURE, type StreamKey } from "./api";
import { linkFrom } from "../shell/hubLinks";
import type { FeedState } from "./feeds";

// The feeds every hub comes with, which it serves live as you. This
// computer's hub's show what every hub Desk is linked to says, as the floor
// store does: each hub is read as you, and their rows are put together here.
// The agenda is this computer's hub's alone, since your calendars are kept
// there.

/** Each built-in feed by the stream it shows: the same id on every hub. */
export const BUILTIN_FEEDS: Readonly<Record<StreamKey, string>> = {
  sessions: "d980b11e-0000-4000-8000-000000000001",
  needs: "d980b11e-0000-4000-8000-000000000002",
  plans: "d980b11e-0000-4000-8000-000000000003",
  pipelines: "d980b11e-0000-4000-8000-000000000004",
  agenda: "d980b11e-0000-4000-8000-000000000005",
  timeline: "d980b11e-0000-4000-8000-000000000006",
  activity: "d980b11e-0000-4000-8000-000000000007",
};

const STREAMS = Object.entries(BUILTIN_FEEDS) as [StreamKey, string][];

/** The stream feed `id` shows, if it is a built-in one. */
export const streamOf = (id: string): StreamKey | undefined => STREAMS.find(([, feed]) => feed === id)?.[0];


/** The hubs whose built-in feeds Desk shows beside hub `hubId`'s: every
 *  other hub with a Library, when `hubId` is this computer's. */
export const besideOf = (s: { hubs: readonly HubAccount[]; hubFeatures: Record<string, ReadonlySet<string>> }, hubId: string): HubAccount[] =>
  s.hubs.some((h) => h.id === hubId && h.local) ? s.hubs.filter((h) => h.id !== hubId && s.hubFeatures[h.id]?.has(LIBRARY_FEATURE)) : [];

interface Together {
  since?: "newest" | "oldest";
  /** The columns whose text is told apart by its hub's name. */
  tagged?: readonly string[];
  /** The column of links, which another hub's rows give as that hub does. */
  link?: string;
}

/** How a stream's rows from every hub are put together: in the order of
 *  their `since`, as the floor store orders them (a timeline and a log order
 *  their own), with the columns that name a row told apart by its hub's
 *  name, and another hub's links made ones this computer opens. The agenda
 *  isn't: it is shown alone. */
const TOGETHER = {
  sessions: { since: "newest" },
  needs: { since: "oldest" },
  plans: { tagged: ["label"] },
  pipelines: { tagged: ["pipeline"] },
  timeline: { tagged: ["lane", "who"], link: "link" },
  activity: { link: "link" },
} as const satisfies Readonly<Partial<Record<StreamKey, Together>>>;

/** A built-in stream every hub's rows show together. */
export type TogetherKey = keyof typeof TOGETHER;

/** The stream feed `id` shows, if it is a built-in one every hub's rows
 *  show together. */
export const togetherOf = (id: string): TogetherKey | undefined => {
  const stream = streamOf(id);
  return stream && stream in TOGETHER ? (stream as TogetherKey) : undefined;
};

/** One hub's part of a built-in feed: what Desk has of it there, and the
 *  hub, none for this computer's. */
export interface Part {
  state: FeedState | undefined;
  hub: { id: string; label: string } | null;
}

type Framed = { state: FeedState & { frame: FeedFrame }; hub: Part["hub"] };

const framed = (p: Part): p is Framed => !!p.state?.frame && !p.state.missing;

const time = (c: Cell | undefined): number => (typeof c === "string" ? Date.parse(c) : Number.NaN);

/** `row` of `frame` in `columns`' order, as `hub` gives it. */
const aligned = (row: readonly Cell[], frame: FeedFrame, columns: FeedFrame["columns"], hub: Part["hub"], { tagged, link }: Together): Cell[] =>
  columns.map(({ key }) => {
    const cell = row[frame.columns.findIndex((c) => c.key === key)] ?? null;
    if (!hub || typeof cell !== "string") return cell;
    if (key === link) return linkFrom(hub.id, cell);
    return tagged?.includes(key) ? `${cell} · ${hub.label}` : cell;
  });

/** Built-in feed `stream` as every hub's parts make it, this computer's
 *  first: that one says whether it's there at all, and the others add their
 *  rows. An error shows only when no hub has data. */
export function composed(stream: TogetherKey, parts: readonly Part[]): FeedState | undefined {
  const own = parts[0]?.state;
  const shown = parts.filter(framed);
  if (!own || own.missing || !shown.some((p) => p.hub !== null)) return own;
  const columns = own.frame?.columns ?? shown[0]!.state.frame.columns;
  const together: Together = TOGETHER[stream];
  const { since } = together;
  const at = columns.findIndex((c) => c.key === "since");
  const rows = shown.flatMap(({ state: { frame }, hub }) => frame.rows.map((row) => aligned(row, frame, columns, hub, together)));
  const order = since === "newest" ? -1 : 1;
  return {
    ...own,
    frame: {
      columns,
      rows: since && at >= 0 ? rows.sort((a, b) => order * ((time(a[at]) || 0) - (time(b[at]) || 0))) : rows,
      ...(shown.some((p) => p.state.frame.cut) ? { cut: true } : {}),
    },
    rows: shown.reduce((n, p) => n + p.state.rows, 0),
    error: null,
    refreshing: shown.some((p) => p.state.refreshing),
  };
}
