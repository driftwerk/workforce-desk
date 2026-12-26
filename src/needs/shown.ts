import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { useChat } from "../chat/store";
import type { HubAccount } from "../chat/types";
import { useFloor, useMerged, type HubFloor } from "../floor/store";
import { asideShown, shownOf, type Shown } from "./list";
import { needsHubs, useNeedsYou } from "./store";

// Needs you as the sidebar and its page list it, across every hub.

/** Everything that waits on you, kept current. */
export const useShown = (): Shown[] => {
  const needs = useMerged(false).needs;
  const floors = useFloor((s) => s.hubs);
  const deciding = useFloor((s) => s.deciding);
  const hubs = useChat(useShallow(needsHubs));
  const items = useNeedsYou((s) => s.items);
  const settling = useNeedsYou((s) => s.settling);
  return useMemo(() => {
    const listed = Object.fromEntries(hubs.map((h) => [h.id, items[h.id] ?? []]));
    return shownOf(needs, listed, (id) => floors[id]?.floor?.asOf ?? null, (key) => !!deciding[key] || !!settling[key]);
  }, [needs, floors, deciding, hubs, items, settling]);
};

/** What was set aside lately as not needed, to list again. */
export const useSetAside = (): Shown[] => {
  const { setAside } = useMerged(false);
  return useMemo(() => setAside.map(asideShown), [setAside]);
};

/** A hub whose list or floor couldn't be read, and why. */
export interface Unread {
  hub: HubAccount;
  why: string;
}

/** How the reads behind Needs you stand: those that failed, and whether
 *  every hub has been read, so that nothing listed means nothing waits. */
export const readsOf = (
  hubs: readonly HubAccount[],
  listed: ReadonlySet<string>,
  reads: Readonly<Record<string, string | null>>,
  floors: Readonly<Record<string, HubFloor>>,
): { failed: Unread[]; known: boolean } => ({
  failed: hubs.flatMap((hub) => {
    const why = (listed.has(hub.id) ? reads[hub.id] : null) ?? (floors[hub.id]?.state === "failed" ? `${hub.label} couldn’t be reached.` : null);
    return why ? [{ hub, why }] : [];
  }),
  known: hubs.every((h) => (!listed.has(h.id) || reads[h.id] !== undefined) && floors[h.id]?.state !== undefined && floors[h.id]?.state !== "loading"),
});

/** How the reads behind Needs you stand, kept current. */
export const useNeedsRead = (): { failed: Unread[]; known: boolean } => {
  const hubs = useChat((s) => s.hubs);
  const listed = useChat(useShallow((s) => needsHubs(s).map((h) => h.id)));
  const reads = useNeedsYou((s) => s.reads);
  const floors = useFloor((s) => s.hubs);
  return useMemo(() => readsOf(hubs, new Set(listed), reads, floors), [hubs, listed, reads, floors]);
};
