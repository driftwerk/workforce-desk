import type { FeedFrame } from "@workforce/rich";
import { useEffect, useMemo } from "react";
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { useChat } from "../chat/store";
import type { HubAccount } from "../chat/types";
import { changedOf, type Changed } from "../hubs/link";
import { libraryOf, type FeedRead } from "./api";
import { besideOf, composed, streamOf } from "./builtins";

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
 *  has the feed; `movedBy`, what its hub says after which it's read again. */
export interface FeedState {
  frame: FeedFrame | null;
  rows: number;
  fingerprint: string | null;
  error: string | null;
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

const GONE: FeedState = { frame: null, rows: 0, fingerprint: null, error: null, fetched_at: null, refreshing: false, sealed: false, missing: true, movedBy: [] };

/** `got` over what Desk had: the same data keeps the frame it had. */
const settled = (had: FeedState | undefined, { id: _id, same, frame, signals, ...got }: FeedRead): FeedState => ({
  ...got,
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
  return [...new Set([...watchedOn(hubId), ...showing.flatMap((h) => watchedOn(h.id).filter((id) => streamOf(id)))])];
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
  const builtin = ids.filter((id) => streamOf(id));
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

/** The data of feeds `feedIds` of hub `hubId`, watched while the caller is
 *  on screen, a built-in one with every hub's shown beside it, and whether
 *  the hub can be reached. */
export function useWatchedFeeds(hubId: string, feedIds: readonly string[]): { feeds: Record<string, FeedState | undefined>; unreachable: boolean } {
  const ids = feedIds.join("\n");
  const list = useMemo(() => (ids ? ids.split("\n") : []), [ids]);
  useEffect(() => (list.length ? watchFeeds(hubId, list) : undefined), [hubId, list]);
  const beside = useChat(useShallow((s) => besideOf(s, hubId)));
  const had = useFeeds(
    useShallow((s) => Object.fromEntries([hubId, ...beside.map((h) => h.id)].flatMap((h) => list.map((id) => [feedKey(h, id), s.frames[feedKey(h, id)]])))),
  );
  const feeds = useMemo(
    () =>
      Object.fromEntries(
        list.map((id) => {
          const own = had[feedKey(hubId, id)];
          const stream = streamOf(id);
          const parts = [{ state: own, hub: null }, ...beside.map((h) => ({ state: had[feedKey(h.id, id)], hub: h.label }))];
          return [id, stream && beside.length ? composed(stream, parts) : own];
        }),
      ),
    [had, beside, hubId, list],
  );
  const unreachable = useFeeds((s) => !!s.unreachable[hubId]);
  return { feeds, unreachable };
}

/** For a test: forget every watch and what was read. */
export function resetFeeds(): void {
  clearInterval(timer);
  timer = undefined;
  watching.clear();
  useFeeds.setState({ frames: {}, unreachable: {} });
}
