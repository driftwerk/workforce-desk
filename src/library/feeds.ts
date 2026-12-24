import type { FeedFrame } from "@workforce/rich";
import { useEffect, useMemo } from "react";
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { useChat } from "../chat/store";
import type { HubAccount } from "../chat/types";
import { changedOf, type Changed } from "../hubs/link";
import { libraryOf, type FeedRead, type Link, type Wire } from "./api";
import { besideOf, composed, togetherOf } from "./builtins";

// The data of the feeds on screen, by hub and feed. A read is a watch: the
// hub keeps a watched feed fresh for two minutes, so each hub's watched
// feeds are read again every minute while any is on screen, and whenever
// the hub says your Library changed, sending the fingerprints Desk has so
// only what changed comes back. While a hub's link is down its feeds are
// marked unreachable, and read again once it's back. A built-in feed, which
// the hub serves live as you, is also read again whenever its hub says what
// it shows moved; this computer's hub's are also read on every other hub,
// and show them all.

/** What Desk has of one feed's data. `missing` once the hub no longer
 *  has the feed; `grant` the helper whose OK, yours, it waits for;
 *  `movedBy`, what its hub says after which it's read again. */
export interface FeedState {
  frame: FeedFrame | null;
  rows: number;
  fingerprint: string | null;
  error: string | null;
  grant: string | null;
  fetched_at: string | null;
  refreshing: boolean;
  sealed: boolean;
  missing: boolean;
  movedBy: Changed[];
}

interface Feeds {
  /** By `feedKey`. */
  frames: Record<string, FeedState>;
  /** Hubs whose link is down. */
  unreachable: Record<string, true>;
}

export const useFeeds = create<Feeds>(() => ({ frames: {}, unreachable: {} }));

/** How often watched feeds are read again: within the two minutes a read
 *  watches them for. */
export const WATCH_EVERY_MS = 60_000;

export const feedKey = (hubId: string, feedId: string): string => `${hubId}/${feedId}`;

/** How many on screen watch each feed, by hub. */
const watching = new Map<string, Map<string, number>>();
let timer: ReturnType<typeof setInterval> | undefined;

const GONE: FeedState = { frame: null, rows: 0, fingerprint: null, error: null, grant: null, fetched_at: null, refreshing: false, sealed: false, missing: true, movedBy: [] };

/** `got` over what Desk had: the same data keeps the frame it had. */
const settled = (had: FeedState | undefined, { id: _id, same, frame, grant, signals, ...got }: FeedRead): FeedState => ({
  ...got,
  grant: grant ?? null,
  frame: same ? (had?.frame ?? null) : frame,
  missing: false,
  movedBy: (signals ?? []).map(changedOf).filter((c): c is Changed => c !== undefined),
});

const hubOf = (hubId: string): HubAccount | undefined => useChat.getState().hubs.find((h) => h.id === hubId);

/** The most feeds one read asks after: the hub refuses more. */
export const READ_MAX = 100;

/** Reads feeds `ids` of hub `hubId`, `READ_MAX` at a time, sending the
 *  fingerprints Desk has; an answer from a hub since unpaired or paired
 *  again is dropped. */
async function read(hubId: string, ids: readonly string[]): Promise<void> {
  const hub = hubOf(hubId);
  if (!hub || !ids.length) return;
  const had = useFeeds.getState().frames;
  const asked = ids.map((id) => {
    const fingerprint = had[feedKey(hubId, id)]?.fingerprint;
    return fingerprint ? { id, fingerprint } : { id };
  });
  try {
    const reads = await Promise.all(
      Array.from({ length: Math.ceil(asked.length / READ_MAX) }, (_, i) => libraryOf(hub).readFeeds(asked.slice(i * READ_MAX, (i + 1) * READ_MAX))),
    );
    const feeds = reads.flatMap((r) => r.feeds);
    const missing = reads.flatMap((r) => r.missing);
    const now = hubOf(hubId);
    if (now?.url !== hub.url || now.revision !== hub.revision) return;
    useFeeds.setState((s) => ({
      frames: {
        ...s.frames,
        ...Object.fromEntries(feeds.map((f) => [feedKey(hubId, f.id), settled(s.frames[feedKey(hubId, f.id)], f)])),
        ...Object.fromEntries(missing.map((id) => [feedKey(hubId, id), GONE])),
      },
    }));
  } catch (e) {
    console.warn(`couldn’t read the feeds on ${hub.label}:`, e);
  }
}

const watchedOn = (hubId: string): string[] => [...(watching.get(hubId)?.keys() ?? [])];

/** What Desk reads of hub `hubId`: the feeds watched there, and the
 *  built-in ones watched on a hub that shows `hubId`'s beside its own. */
const wanted = (hubId: string): string[] => {
  const s = useChat.getState();
  const showing = s.hubs.filter((h) => besideOf(s, h.id).some((b) => b.id === hubId));
  return [...new Set([...watchedOn(hubId), ...showing.flatMap((h) => watchedOn(h.id).filter((id) => togetherOf(id)))])];
};

/** Reads every feed Desk watches on hub `hubId` again. */
export const readWatched = (hubId: string): Promise<void> => read(hubId, wanted(hubId));

/** Reads again the feeds Desk watches on hub `hubId` that `what` moves. */
export const readMoved = (hubId: string, what: Changed): Promise<void> => {
  const { frames } = useFeeds.getState();
  return read(
    hubId,
    wanted(hubId).filter((id) => frames[feedKey(hubId, id)]?.movedBy.includes(what)),
  );
};

/** Reads feeds `ids` of hub `hubId`, and the built-in ones on every hub
 *  shown beside it. */
function readAll(hubId: string, ids: readonly string[]): void {
  const builtin = ids.filter((id) => togetherOf(id));
  void read(hubId, ids);
  besideOf(useChat.getState(), hubId).forEach((h) => void read(h.id, builtin));
}

/** Watches feeds `ids` of hub `hubId` until the returned call: those no one
 *  watched yet are read at once, and everything watched every minute. */
export function watchFeeds(hubId: string, ids: readonly string[]): () => void {
  const counts = watching.get(hubId) ?? new Map<string, number>();
  watching.set(hubId, counts);
  const fresh = ids.filter((id) => !counts.has(id));
  ids.forEach((id) => counts.set(id, (counts.get(id) ?? 0) + 1));
  timer ??= setInterval(() => useChat.getState().hubs.forEach((h) => void readWatched(h.id)), WATCH_EVERY_MS);
  readAll(hubId, fresh);
  return () => {
    ids.forEach((id) => {
      const n = (counts.get(id) ?? 1) - 1;
      if (n > 0) counts.set(id, n);
      else counts.delete(id);
    });
    if (counts.size || watching.get(hubId) !== counts) return;
    watching.delete(hubId);
    if (watching.size) return;
    clearInterval(timer);
    timer = undefined;
  };
}

/** Hub `hubId`'s link dropped: its feeds show as unreachable. */
export const feedsUnreachable = (hubId: string): void => useFeeds.setState((s) => ({ unreachable: { ...s.unreachable, [hubId]: true } }));

/** Hub `hubId`'s link is back: its watched feeds are read again. */
export function feedsBack(hubId: string): Promise<void> {
  useFeeds.setState((s) => ({ unreachable: Object.fromEntries(Object.entries(s.unreachable).filter(([id]) => id !== hubId)) }));
  return readWatched(hubId);
}

/** Hub `hubId` is no longer followed: what Desk had of its feeds goes. */
export const feedsGone = (hubId: string): void =>
  useFeeds.setState((s) => ({
    frames: Object.fromEntries(Object.entries(s.frames).filter(([k]) => !k.startsWith(`${hubId}/`))),
    unreachable: Object.fromEntries(Object.entries(s.unreachable).filter(([id]) => id !== hubId)),
  }));

/** One feed, and the hub it's read on. */
export interface FeedRef {
  hubId: string;
  feedId: string;
}

/** Where each of feeds `ids` of hub `hubId` is read: on that hub, or for a
 *  linked feed (one of `links`) on your own hub, on the hub it links to.
 *  Only your own hub's links are followed, so a widget on any other hub
 *  shows that hub's feeds alone. */
export const feedRefs = (hubId: string, own: boolean, ids: readonly string[], links: Readonly<Record<string, Link>>): Record<string, FeedRef> =>
  Object.fromEntries(ids.map((id) => [id, own && links[id] ? { hubId: links[id].hub, feedId: links[id].feed } : { hubId, feedId: id }]));

/** The feeds of another hub's that the linked feeds among `wired` show,
 *  by the linked feed's id: a widget's feeds', or a linked feed's own. */
export const linksOf = (item: { id: string; wired: readonly Wire[] }): Record<string, Link> =>
  Object.fromEntries(
    item.wired.flatMap((w): [string, Link][] =>
      w.kind === "linked" ? [[item.id, { hub: w.hub, feed: w.feed }]] : w.kind === "feed" && w.linked ? [[w.id, w.linked]] : [],
    ),
  );

const refsKey = (refs: Readonly<Record<string, FeedRef>>): string =>
  Object.values(refs)
    .map((r) => `${r.hubId}\t${r.feedId}`)
    .sort()
    .join("\n");

const NONE: readonly HubAccount[] = [];

/** The data of feeds `refs`, by the names they're given, each watched on
 *  its own hub while the caller is on screen, a built-in one of this
 *  computer's hub with every hub's shown beside it; the hubs among them
 *  whose link is down, and those Desk isn't linked to any more. */
export function useFeedRefs(refs: Readonly<Record<string, FeedRef>>): {
  feeds: Record<string, FeedState | undefined>;
  unreachable: string[];
  unlinked: string[];
} {
  const key = refsKey(refs);
  useEffect(() => {
    if (!key) return undefined;
    const byHub = key.split("\n").reduce<Record<string, string[]>>((acc, line) => {
      const [hubId, feedId] = line.split("\t") as [string, string];
      return { ...acc, [hubId]: [...(acc[hubId] ?? []), feedId] };
    }, {});
    const stops = Object.entries(byHub).map(([hubId, ids]) => watchFeeds(hubId, ids));
    return () => stops.forEach((stop) => stop());
  }, [key]);
  const hubIds = [...new Set(Object.values(refs).map((r) => r.hubId))].sort();
  const localId = useChat((s) => s.hubs.find((h) => h.local)?.id);
  const beside = useChat(useShallow((s) => (localId && hubIds.includes(localId) ? besideOf(s, localId) : NONE)));
  const keys = (r: FeedRef): string[] => [
    feedKey(r.hubId, r.feedId),
    ...(r.hubId === localId && togetherOf(r.feedId) ? beside.map((h) => feedKey(h.id, r.feedId)) : []),
  ];
  const had = useFeeds(useShallow((s) => Object.fromEntries(Object.values(refs).flatMap(keys).map((k) => [k, s.frames[k]]))));
  const feeds = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(refs).map(([name, r]) => {
          const own = had[feedKey(r.hubId, r.feedId)];
          const stream = r.hubId === localId ? togetherOf(r.feedId) : undefined;
          const parts = [{ state: own, hub: null }, ...beside.map((h) => ({ state: had[feedKey(h.id, r.feedId)], hub: { id: h.id, label: h.label } }))];
          return [name, stream && beside.length ? composed(stream, parts) : own];
        }),
      ),
    [had, beside, localId, refs],
  );
  const unreachable = useFeeds(useShallow((s) => hubIds.filter((h) => s.unreachable[h])));
  const unlinked = useChat(useShallow((s) => hubIds.filter((h) => !s.hubs.some((x) => x.id === h))));
  return { feeds, unreachable, unlinked };
}

/** For a test: forget every watch and what was read. */
export function resetFeeds(): void {
  clearInterval(timer);
  timer = undefined;
  watching.clear();
  useFeeds.setState({ frames: {}, unreachable: {} });
}
