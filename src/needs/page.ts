import type { FloorNeed } from "../floor/merge";
import type { Need } from "./api";
import { needOf, type Shown } from "./list";
import { needTitle } from "./title";
import { decidedBy, toDecide } from "./waiting";

// Needs you's page as it lists what waits on you, from none to hundreds:
// what came in the last day grouped by what kind of thing it is, what work
// waits on first and newest first in each; what is older folded under one
// group, what you snoozed under another, and what you set aside lately under
// a last one, to list again.

/** How old something is before it folds under Older. */
export const DAY_MS = 24 * 60 * 60_000;

/** What a group is: one kind of thing, or the folded older, snoozed
 *  or set aside. */
export type GroupId = `kind:${string}` | "older" | "snoozed" | "aside";

export interface Group {
  id: GroupId;
  label: string;
  rows: Shown[];
  /** Folded until opened. */
  folded: boolean;
}

/** One line of the page: a group's head, or a row in it. */
export type Entry = { kind: "head"; group: Group; open: boolean } | { kind: "row"; shown: Shown; group: GroupId };

/** Which group each kind of thing is in, and what that group is called. */
const KIND_GROUP: Record<string, { id: string; label: string }> = {
  approval: { id: "approvals", label: "Approvals" },
  question: { id: "questions", label: "Questions and decisions" },
  decision: { id: "questions", label: "Questions and decisions" },
  email: { id: "messages", label: "Messages and invitations" },
  message: { id: "messages", label: "Messages and invitations" },
  invite: { id: "messages", label: "Messages and invitations" },
  followup: { id: "followups", label: "Follow-ups" },
  promise: { id: "followups", label: "Follow-ups" },
  stalled: { id: "followups", label: "Follow-ups" },
  ticket: { id: "followups", label: "Follow-ups" },
};

const groupOfKind = (kind: string): { id: string; label: string } => KIND_GROUP[kind] ?? { id: kind, label: kind };

/** What kind of thing `s` is: a floor need's kind, else its item's. */
export const kindOf = (s: Shown): string => s.need?.kind ?? s.item!.kind;

/** A floor need's own words: a routed approval says what it wants to do. */
const askOf = (need: FloorNeed): string =>
  need.answer.kind === "decide" && (need.answer.at.kind === "routed" || need.answer.at.kind === "batch") ? `Wants to ${need.ask}` : need.ask;

/** What `s` says in full, as it came. */
export const rawTitleOf = (s: Shown): string => (s.need ? askOf(s.need) : s.item!.title);

/** What `s`'s row is titled: one plain line. */
export const titleOf = (s: Shown): string => needTitle(rawTitleOf(s), kindOf(s) === "approval");

const newestFirst = (a: Shown, b: Shown): number => Date.parse(b.since) - Date.parse(a.since);

/** Work held up first, then newest first. */
const byUrgency = (a: Shown, b: Shown): number => Number(b.blocking) - Number(a.blocking) || newestFirst(a, b);

/** `shown` grouped as of `now`: each kind of what came in the last day, the
 *  group with the most urgent first; then what is older, newest first; then
 *  what is snoozed; then what was set `aside`. Empty groups are left out. */
export const groupsOf = (shown: readonly Shown[], now: number, aside: readonly Shown[] = []): Group[] => {
  const waiting = shown.filter((s) => !s.snoozed);
  const isFresh = (s: Shown) => now - Date.parse(s.since) < DAY_MS;
  const fresh = waiting.filter(isFresh);
  const kinds = [...new Map(fresh.map((s) => [groupOfKind(kindOf(s)).id, groupOfKind(kindOf(s))])).values()].map(
    ({ id, label }): Group => ({ id: `kind:${id}`, label, rows: fresh.filter((s) => groupOfKind(kindOf(s)).id === id).sort(byUrgency), folded: false }),
  );
  const tail: Group[] = [
    { id: "older", label: "Older than a day", rows: waiting.filter((s) => !isFresh(s)).sort(newestFirst), folded: true },
    { id: "snoozed", label: "Snoozed", rows: shown.filter((s) => s.snoozed).sort(newestFirst), folded: true },
    { id: "aside", label: "Not needed", rows: [...aside].sort(newestFirst), folded: true },
  ];
  return [...kinds.sort((a, b) => byUrgency(a.rows[0]!, b.rows[0]!)), ...tail].filter((g) => g.rows.length > 0);
};

/** The page's lines: each group's head, and its rows while it is open
 *  (`open` says, by group, where it was opened or folded here). */
export const entriesOf = (groups: readonly Group[], open: Readonly<Partial<Record<GroupId, boolean>>>): Entry[] =>
  groups.flatMap((group): Entry[] => {
    const shown = open[group.id] ?? !group.folded;
    return [{ kind: "head", group, open: shown }, ...(shown ? group.rows.map((s): Entry => ({ kind: "row", shown: s, group: group.id })) : [])];
  });

/** Whether an item is settled only by deciding it on its own card. */
const decidedOnly = (item: Need): boolean => !!(item.approval || item.plan || item.talk || item.draft);

/** Whether `s` may be set aside as not needed with others: never what has
 *  to be decided (an approval, a plan, a request to talk, a draft), which
 *  setting aside would leave waiting, or decide without the person. */
export const canSetAside = (s: Shown): boolean => {
  const need = needOf(s);
  return (!need || !toDecide(need)) && (!s.item || !decidedOnly(s.item));
};

/** Whether `s` may be snoozed with others: an open item of the list, one
 *  that puts off its need too when it has one (see `snoozed`). */
export const canSnooze = (s: Shown): boolean => s.item?.state === "open" && (!s.need || decidedBy(s.item, s.need));
