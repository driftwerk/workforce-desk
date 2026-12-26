import type { FloorNeed } from "../floor/merge";
import type { Need } from "./api";
import { settles, snoozed, together, waits } from "./waiting";

// What Needs you lists, on a computer and the phone alike: every hub's floor
// (what its sessions and agents stopped on) and its list (the boss's items),
// each thing once.

/** An item's key across hubs. */
export const heldKeyOf = (hubId: string, id: string): string => `${hubId}/${id}`;

/** One thing that waits on you: a floor's need, with its copy on the list
 *  when it has one, or an item of the list alone. */
export interface Shown {
  key: string;
  hubId: string;
  need: FloorNeed | null;
  item: Need | null;
  /** The floor's need that `item`, listed in its place, answers. */
  standsFor?: FloorNeed;
  /** Work waits on it. */
  blocking: boolean;
  snoozed: boolean;
  since: string;
}

/** The floor's need `s` settles, shown or stood for. */
export const needOf = (s: Shown): FloorNeed | null => s.need ?? s.standsFor ?? null;

/** A floor's need that was set aside: nothing waits on it. */
export const asideShown = (need: FloorNeed): Shown => ({ key: `aside:${need.key}`, hubId: need.hubId, need, item: null, blocking: false, snoozed: false, since: need.since });

const rank = (s: Shown): number => (s.snoozed ? 2 : s.blocking ? 0 : 1);

/** What waits on you across hubs, given each hub's floor `needs` and list
 *  `items`, as of when each hub's floor says it was read (`floorAt`, by its
 *  clock, as the list's are), and what is being
 *  answered now (`busy`, by need key or `hub/item`): work held up first,
 *  then the rest, snoozed last, oldest first in each. A need an item of the
 *  list settled since its floor was read is gone with it, and what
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
      const settledSince = (n: FloorNeed) => list.some((i) => !waits(i) && settles(i, n) && Date.parse(i.settledAt ?? "") > read);
      return together(
        needs.filter((n) => n.hubId === hubId && !settledSince(n)),
        list,
      ).map((t): Shown => ({
        key: t.need ? t.need.key : `list:${heldKeyOf(hubId, t.item.id)}`,
        hubId,
        need: t.need,
        item: t.item,
        ...(t.standsFor ? { standsFor: t.standsFor } : {}),
        blocking: t.need ? true : t.item.blocking,
        snoozed: snoozed(t),
        since: t.need?.since ?? t.item!.since,
      }));
    })
    .filter((s) => !(s.need && busy(s.need.key)) && !(s.item && busy(heldKeyOf(s.hubId, s.item.id))))
    .sort((a, b) => rank(a) - rank(b) || Date.parse(a.since) - Date.parse(b.since));
};
