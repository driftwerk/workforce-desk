import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { useChat } from "../chat/store";
import type { HubAccount } from "../chat/types";
import type { FloorNeed } from "../floor/merge";
import { useFloor, useMerged, type HubFloor } from "../floor/store";
import type { Need } from "./api";
import { heldKeyOf, needsHubs, useNeedsYou } from "./store";
import { sameThing, snoozed, together, waits } from "./waiting";

// Needs you as the sidebar and its page list it: every hub's floor (what
// its sessions and agents stopped on) and its list (the boss's items), each
// thing once, as the phone shows them.

/** One thing that waits on you: a floor's need, with its copy on the list
 *  when it has one, or an item of the list alone. */
export interface Shown {
  key: string;
  hubId: string;
  need: FloorNeed | null;
  item: Need | null;
  /** Work waits on it. */
  blocking: boolean;
  snoozed: boolean;
  since: string;
}

const rank = (s: Shown): number => (s.snoozed ? 2 : s.blocking ? 0 : 1);

/** What waits on you across hubs, given each hub's floor `needs` and list
 *  `items`, as of when each hub's floor says it was read (`floorAt`, by its
 *  clock, as the list's are), and what is being
 *  answered now (`busy`, by need key or `hub/item`): work held up first,
 *  then the rest, snoozed last, oldest first in each. A need whose copy on
 *  the list was settled since its floor was read is gone with it, and what
 *  is being answered is out until its hub says how it went. */
export const shownOf = (
  needs: readonly FloorNeed[],
  items: Readonly<Record<string, readonly Need[]>>,
  floorAt: (hubId: string) => string | null,
  busy: (key: string) => boolean,
): Shown[] => {
  const hubIds = [...new Set([...needs.map((n) => n.hubId), ...Object.keys(items)])];
  return hubIds
    .flatMap((hubId) => {
      const list = items[hubId] ?? [];
      const read = Date.parse(floorAt(hubId) ?? "");
      const settledSince = (n: FloorNeed) => list.some((i) => !waits(i) && sameThing(i, n) && Date.parse(i.settledAt ?? "") > read);
      return together(
        needs.filter((n) => n.hubId === hubId && !settledSince(n)),
        list,
      ).map((t): Shown => ({
        key: t.need ? t.need.key : `list:${heldKeyOf(hubId, t.item.id)}`,
        hubId,
        need: t.need,
        item: t.item,
        blocking: t.need ? true : t.item.blocking,
        snoozed: snoozed(t),
        since: t.need?.since ?? t.item!.since,
      }));
    })
    .filter((s) => !(s.need && busy(s.need.key)) && !(s.item && busy(heldKeyOf(s.hubId, s.item.id))))
    .sort((a, b) => rank(a) - rank(b) || Date.parse(a.since) - Date.parse(b.since));
};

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
