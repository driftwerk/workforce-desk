import type { Need, Session } from "../hub/types";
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

const ofSession = (item: Item, need: Need): boolean => !!item.session && sessionOf(need) === item.session;

/** Whether `item` gives the person what session `need` waits on them for,
 *  answered straight to the session: never a request it asks to allow,
 *  which only its own decision settles, nor an item that decides something
 *  else of its own. */
const asksFor = (item: Item, need: Need): boolean =>
  ofSession(item, need) && need.answer.kind !== "decide" && !(item.approval || item.plan || item.talk || item.draft);

/** Whether `item` is the list's word of the request session `need` asks to
 *  allow. */
const allowsFor = (item: Item, need: Need): boolean => ofSession(item, need) && need.answer.kind === "decide" && item.kind === "approval";

/** Whether `item` is the list's copy of `need`: what decides it, the list's
 *  word of the request it asks to allow, or what gives the person the
 *  session's ask. */
export const sameThing = (item: Item, need: Need): boolean => decidedBy(item, need) || allowsFor(item, need) || asksFor(item, need);

/** Whether `item`, the list's copy of `need`, is what answers it: the
 *  session's ask given with choices of its own, each one sent to it. */
export const answersFor = (item: Item, need: Need): boolean => asksFor(item, need) && item.choices.length > 0;

/** Whether `need` has to be decided, here or in its terminal, so is never
 *  set aside. */
export const toDecide = (need: Pick<Need, "kind" | "answer">): boolean => need.kind === "approval" || need.answer.kind === "decide";

const LINE = "line:";

/** Whether `need` is a question a session asked on its line, which is taken
 *  up in its terminal. */
export const isLineNeed = (need: Pick<Need, "id">): boolean => need.id.startsWith(LINE);

/** Where what a need asks is dismissed in its session, rather than only set
 *  aside: a question on its line, or what the session ended its turn
 *  asking. */
export type AskedIn = { line: string } | { asked: Session };

/** Whether `need` is the question a session's turn ended on: never what else
 *  it waits on, such as having stopped, while it asks. */
export const isTurnsQuestion = (need: Pick<Need, "id">): boolean => need.id.startsWith("question:");

/** `session`, while it asks `need`. */
export const askingOf = (need: Pick<Need, "id">, session: Session | undefined): Session | null =>
  session?.state === "asking" && isTurnsQuestion(need) ? session : null;

/** Where what `need`, of `session`, asks is dismissed, if it is. */
export const askedIn = (need: Need, session: Session | undefined): AskedIn | null => {
  if (need.who.kind !== "session") return null;
  if (isLineNeed(need)) return { line: need.id.slice(LINE.length) };
  const asked = askingOf(need, session);
  return asked && { asked };
};

/** Whether an item still waits on the person, now or once its snooze is up. */
export const waits = (item: Item): boolean => item.state === "open" || item.state === "snoozed";

/** One thing waiting on the person: a need, with its copy on the list when
 *  it has one, or an item of the list alone, with the need it answers when
 *  it stands for one. */
export type Together<N extends Need> = { need: N; item: Item | null; standsFor?: undefined } | { need: null; item: Item; standsFor?: N };

/** What one hub's `needs` and list `items` wait on the person for, each
 *  once: every need, with its copy on the list (as that copy alone where
 *  it is what answers it; a copy is one need's), then the items no need
 *  is, each in its own order. Settled items are left out. */
export const together = <N extends Need>(needs: readonly N[], items: readonly Item[]): Together<N>[] => {
  const live = items.filter(waits);
  const paired = needs.reduce<Together<N>[]>((all, need) => {
    const item = live.find((i) => sameThing(i, need) && !all.some((p) => p.item === i));
    return [...all, item && answersFor(item, need) ? { need: null, item, standsFor: need } : { need, item: item ?? null }];
  }, []);
  return [...paired, ...live.filter((i) => !paired.some((p) => p.item === i)).map((item): Together<N> => ({ need: null, item }))];
};

/** Whether `item`, settled, settled `need` too: it decided it, or gave
 *  the session its answer. */
export const settles = (item: Item, need: Need): boolean => decidedBy(item, need) || (answersFor(item, need) && item.state === "answered");

/** Whether it is put off: its item is snoozed, and its need too where that
 *  item decides it. */
export const snoozed = (t: Together<Need>): boolean => t.item?.state === "snoozed" && (!t.need || decidedBy(t.item, t.need));
