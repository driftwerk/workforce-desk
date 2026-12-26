import type { HubAccount } from "../chat/types";
import type { Counts, FloorSummary, Lane, Need, Span, WentAhead, Work } from "../hub/types";
import type { HubFloor } from "./store";
import type { MachineId } from "../hub/machines";

/** Which hub an item came from (and whether it's this computer's), its key
 *  across hubs, and whether that hub could be reached the last time it was
 *  read. */
export interface Tagged {
  hubId: string;
  local: boolean;
  /** The machine whose engine this hub is (see hub/machines.ts): its
   *  sessions are Desk's, by key, as this computer's are. */
  machine?: MachineId;
  key: string;
  stale: boolean;
}

/** `askedAt` is its `since` as its hub has it: with its id, that names it,
 *  while the time in this computer's changes with each reading of the clocks. */
export type FloorNeed = Need & Tagged & { askedAt: string };
export type FloorWentAhead = WentAhead & Tagged;
type FloorWork = Work & Tagged;
type FloorLane = Lane & Tagged;
export type FloorParagraph = FloorSummary & Pick<Tagged, "hubId" | "local" | "machine">;

export interface Merged {
  /** Oldest first. */
  needs: FloorNeed[];
  /** What the person set aside as not needed lately, to list again. */
  setAside: FloorNeed[];
  /** Questions their sessions went ahead without, oldest first. */
  wentAhead: FloorWentAhead[];
  /** Latest started first. */
  working: FloorWork[];
  /** Latest ended first. */
  done: FloorWork[];
  lanes: FloorLane[];
  /** The hubs' own, but for what needs you: how many `needs` there are. */
  counts: Counts;
  more: { done: number; lanes: number };
  /** Each hub's paragraph, this computer's first. */
  summaries: FloorParagraph[];
}

/** A hub's time in this computer's, as `toISOString` writes it (so times from
 *  every hub compare as text): `offset` is the hub's clock less this computer's. */
export const shift = (iso: string, offset: number): string => new Date(Date.parse(iso) - offset).toISOString();
const shiftOrNull = (iso: string | null, offset: number): string | null => (iso === null ? null : shift(iso, offset));

const work = (w: Work, offset: number): Work => ({
  ...w,
  since: shift(w.since, offset),
  heardAt: shift(w.heardAt, offset),
  endedAt: shiftOrNull(w.endedAt, offset),
  background: w.background ? { ...w.background, since: shift(w.background.since, offset) } : null,
  gist: w.gist ? { ...w.gist, at: shift(w.gist.at, offset) } : null,
});

const span = (s: Span, offset: number): Span => ({ ...s, from: shift(s.from, offset), to: shiftOrNull(s.to, offset) });

const whoKey = (hubId: string, w: Work | Lane): string => `${hubId}/${w.who.kind}:${w.who.id}`;

const ZERO: Merged = {
  needs: [],
  setAside: [],
  wentAhead: [],
  working: [],
  done: [],
  lanes: [],
  counts: { working: 0, needsYou: 0, doneToday: 0 },
  more: { done: 0, lanes: 0 },
  summaries: [],
};

/** The `needs` a hub's floor holds, as they are listed across hubs: in this
 *  computer's time, and each `tag`ged with its hub. */
export const needsOn = (needs: readonly Need[], offset: number, tag: Omit<Tagged, "key">): FloorNeed[] =>
  needs.map((n) => ({ ...n, askedAt: n.since, since: shift(n.since, offset), ...tag, key: `${tag.hubId}/${n.id}` }));

/** Every hub's floor as one, in this computer's time; hubs that have none (yet,
 *  or at all) add nothing, and one that couldn't be reached last time adds
 *  what it said before. */
export const merged = (hubs: Readonly<Record<string, HubFloor>>, hubList: readonly HubAccount[]): Merged => {
  const all = hubList.reduce<Merged>((m, hub) => {
    const f = hubs[hub.id];
    const view = f?.state === "ready" ? f.floor : null;
    if (!f || !view) return m;
    const tag = { hubId: hub.id, local: hub.local, ...(hub.machine ? { machine: hub.machine } : {}), stale: f.stale };
    return {
      needs: [...m.needs, ...needsOn(view.needs, f.offset, tag)],
      setAside: [...m.setAside, ...needsOn(view.setAside ?? [], f.offset, tag)],
      wentAhead: [
        ...m.wentAhead,
        ...(view.wentAhead ?? []).map((w) => ({
          ...w,
          askedAt: shift(w.askedAt, f.offset),
          wentAheadAt: shift(w.wentAheadAt, f.offset),
          ...tag,
          key: `${hub.id}/${w.id}`,
        })),
      ],
      working: [...m.working, ...view.working.map((w) => ({ ...work(w, f.offset), ...tag, key: `${whoKey(hub.id, w)}@${w.since}` }))],
      done: [...m.done, ...view.done.map((w) => ({ ...work(w, f.offset), ...tag, key: `${whoKey(hub.id, w)}@${w.since}` }))],
      lanes: [...m.lanes, ...view.lanes.map((l) => ({ ...l, spans: l.spans.map((s) => span(s, f.offset)), ...tag, key: whoKey(hub.id, l) }))],
      counts: { ...m.counts, working: m.counts.working + view.counts.working, doneToday: m.counts.doneToday + view.counts.doneToday },
      more: { done: m.more.done + view.more.done, lanes: m.more.lanes + view.more.lanes },
      summaries: view.summary
        ? [...m.summaries, { text: view.summary.text, at: shift(view.summary.at, f.offset), hubId: hub.id, local: hub.local }]
        : m.summaries,
    };
  }, ZERO);
  return {
    ...all,
    counts: { ...all.counts, needsYou: all.needs.length },
    needs: all.needs.sort((a, b) => a.since.localeCompare(b.since)),
    wentAhead: all.wentAhead.sort((a, b) => a.askedAt.localeCompare(b.askedAt)),
    working: all.working.sort((a, b) => b.since.localeCompare(a.since)),
    done: all.done.sort((a, b) => (b.endedAt ?? "").localeCompare(a.endedAt ?? "")),
    summaries: all.summaries.sort((a, b) => Number(b.local) - Number(a.local)),
  };
};
