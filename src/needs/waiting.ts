import type { Need } from "../hub/types";
import type { Need as Item } from "./api";

// What waits on the person on one hub, as Desk and the phone both show it:
// what its sessions and agents stopped on (the floor's needs), and the items
// of the boss's list (Needs you), each thing once.

const sessionOf = (need: Need): string | null => (need.who.kind === "session" ? need.who.id : null);

/** Whether `item` decides exactly what `need` asks: the same card of
 *  requests, or the same plan. */
export const decidedBy = (item: Item, need: Need): boolean => {
  const at = need.answer.kind === "decide" ? need.answer.at : null;
  return (!!item.approval && at?.kind === "batch" && at.batch === item.approval.batch) || (!!item.plan && at?.kind === "plan" && at.plan === item.plan.id);
};

/** Whether `item` is the list's copy of `need`, which is answered there:
 *  what decides it, or an item about the session it came from. */
export const sameThing = (item: Item, need: Need): boolean => decidedBy(item, need) || (!!item.session && sessionOf(need) === item.session);

/** Whether an item still waits on the person, now or once its snooze is up. */
export const waits = (item: Item): boolean => item.state === "open" || item.state === "snoozed";

/** One thing waiting on the person: a need, with its copy on the list when
 *  it has one, or an item of the list alone. */
export type Together<N extends Need> = { need: N; item: Item | null } | { need: null; item: Item };

/** What one hub's `needs` and list `items` wait on the person for, each
 *  once: every need, with its copy on the list, then the items no need is,
 *  each in its own order. Settled items are left out. */
export const together = <N extends Need>(needs: readonly N[], items: readonly Item[]): Together<N>[] => {
  const live = items.filter(waits);
  const paired = needs.map((need): Together<N> => ({ need, item: live.find((i) => sameThing(i, need)) ?? null }));
  return [...paired, ...live.filter((i) => !paired.some((p) => p.item === i)).map((item): Together<N> => ({ need: null, item }))];
};

/** Whether it is put off: its item is snoozed, and its need too where that
 *  item decides it. An item only about the same session never puts off
 *  what the session asks. */
export const snoozed = (t: Together<Need>): boolean => t.item?.state === "snoozed" && (!t.need || decidedBy(t.item, t.need));
