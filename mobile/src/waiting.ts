import type { Choice, DecideRef, FloorView, Need } from "../../src/hub/types";
import type { Need as Item } from "../../src/needs/api";

/** Something waiting on the person: what a session or agent stopped on, or
 *  an item of their boss's list. */
export type Waiting =
  | { from: "floor"; key: string; computer: string; since: string; need: Need }
  | { from: "list"; key: string; computer: string; since: string; item: Item };

const sessionOf = (need: Need): string | null => (need.who.kind === "session" ? need.who.id : null);

/** Whether `item` is the list's copy of `need`, which is answered there. */
const sameThing = (item: Item, need: Need): boolean => {
  const at = need.answer.kind === "decide" ? need.answer.at : null;
  return (
    (!!item.approval && at?.kind === "batch" && at.batch === item.approval.batch) ||
    (!!item.plan && at?.kind === "plan" && at.plan === item.plan.id) ||
    (!!item.session && sessionOf(need) === item.session)
  );
};

/** Everything waiting on the person on `computer`, oldest first. */
export const waitingOn = (computer: string, floor: FloorView | undefined, items: readonly Item[] | undefined): Waiting[] => {
  const needs = floor?.needs ?? [];
  const own = (items ?? []).filter((i) => i.state === "open" && !needs.some((n) => sameThing(i, n)));
  return [
    ...needs.map((need): Waiting => ({ from: "floor", key: `floor/${need.id}`, computer, since: need.since, need })),
    ...own.map((item): Waiting => ({ from: "list", key: `list/${item.id}`, computer, since: item.since, item })),
  ].sort((a, b) => a.since.localeCompare(b.since));
};

/** What a computer lets a phone allow only with Face ID, whatever is asked. */
const COMPUTER_ONLY: ReadonlySet<DecideRef["kind"]> = new Set(["prompt", "config", "breaker", "plan", "hand", "other"]);

export const phoneMayAllow = (at: DecideRef): boolean => !COMPUTER_ONLY.has(at.kind);

const REFUSE: Partial<Record<DecideRef["kind"], string>> = {
  breaker: "Keep paused",
  config: "Keep saved",
  hand: "Keep it off",
  plan: "Don’t approve",
};

const LABELS: Record<Choice, string> = {
  allow: "Allow",
  allow_for_session: "Allow for this session",
  deny: "Deny",
  cancel: "Cancel the request",
};

const ALLOWING: readonly Choice[] = ["allow", "allow_for_session"];

export const allows = (choice: Choice): boolean => ALLOWING.includes(choice);

/** The answers `at` takes, and what each is called. */
export const choicesOf = (at: DecideRef): { choice: Choice; label: string }[] => {
  if (at.kind === "other") return [];
  const offered: readonly Choice[] = at.kind === "codex" && at.choices.length ? at.choices : ["allow", "deny"];
  return offered.map((choice) => ({ choice, label: choice === "deny" ? (REFUSE[at.kind] ?? LABELS.deny) : LABELS[choice] }));
};

const KINDS: Record<Item["kind"], string> = {
  decision: "Decision",
  approval: "Approval",
  followup: "Follow-up",
  promise: "Promise",
  stalled: "Stalled",
  email: "Email",
  message: "Message",
  invite: "Invitation",
  ticket: "Ticket",
};

export const kindOf = (w: Waiting): string => {
  if (w.from === "list") return KINDS[w.item.kind] ?? "Waiting";
  return w.need.kind === "approval" ? "Approval" : "Question";
};

export const titleOf = (w: Waiting): string => (w.from === "list" ? w.item.title : w.need.ask);

export const askedBy = (w: Waiting): string => (w.from === "list" ? (w.item.source ?? "Your boss") : w.need.who.name);
