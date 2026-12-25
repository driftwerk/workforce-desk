import type { Choice, DecideRef, Need, ShownRequest } from "../../src/hub/types";
import type { Need as Item } from "../../src/needs/api";
import type { Desk } from "./live";

/** Something waiting on the person: what a session or agent stopped on, or
 *  an item of their boss's list. */
export type Waiting =
  | { from: "floor"; key: string; computer: string; since: string; need: Need; command: string | null }
  | { from: "list"; key: string; computer: string; since: string; item: Item };

const sessionOf = (need: Need): string | null => (need.who.kind === "session" ? need.who.id : null);

/** Whether `item` is the list's copy of `need`, which is answered there. */
export const sameThing = (item: Item, need: Need): boolean => {
  const at = need.answer.kind === "decide" ? need.answer.at : null;
  return (
    (!!item.approval && at?.kind === "batch" && at.batch === item.approval.batch) ||
    (!!item.plan && at?.kind === "plan" && at.plan === item.plan.id) ||
    (!!item.session && sessionOf(need) === item.session)
  );
};

/** The command a session asks to run: in full where its computer sends
 *  that, else as much as its session shows. */
const commandOf = (need: Need, sessions: Desk["sessions"]): string | null => {
  if (need.request) return need.request.fields.find((f) => f.name === "command")?.value ?? null;
  const at = need.answer.kind === "decide" ? need.answer.at : null;
  if (at?.kind !== "session" && at?.kind !== "codex") return null;
  const pending = sessions?.[at.sessionId]?.pending;
  return pending?.id === at.approvalId && pending.tool === "Bash" && pending.detail ? pending.detail : null;
};

/** Everything waiting on the person on `computer`, newest first. */
export const waitingOn = (computer: string, desk: Pick<Desk, "floor" | "items" | "sessions"> | undefined): Waiting[] => {
  const needs = desk?.floor?.needs ?? [];
  const own = (desk?.items ?? []).filter((i) => i.state === "open" && !needs.some((n) => sameThing(i, n)));
  return [
    ...needs.map((need): Waiting => ({ from: "floor", key: `floor/${need.id}`, computer, since: need.since, need, command: commandOf(need, desk?.sessions) })),
    ...own.map((item): Waiting => ({ from: "list", key: `list/${item.id}`, computer, since: item.since, item })),
  ].sort((a, b) => Date.parse(b.since) - Date.parse(a.since));
};

const requestsOf = (w: Waiting): string[] => {
  if (w.from === "list" || w.need.answer.kind !== "decide") return [];
  const { at } = w.need.answer;
  return at.kind === "batch" ? at.requestIds : at.kind === "routed" ? [at.requestId] : [];
};

/** What the page opened at `key` is about now: that, or once part of it
 *  was answered elsewhere, what is left of what the person `saw`. */
export const nowAt = (key: string, saw: Waiting | undefined, waiting: readonly Waiting[]): Waiting | undefined => {
  const asked = new Set(saw ? requestsOf(saw) : []);
  return waiting.find((w) => w.key === key) ?? waiting.find((w) => requestsOf(w).some((id) => asked.has(id)));
};

/** What a computer lets a phone allow only with Face ID, whatever is asked. */
const COMPUTER_ONLY: ReadonlySet<DecideRef["kind"]> = new Set(["prompt", "config", "breaker", "plan", "hand", "other"]);

/** Whether it's a question, whose answer is one of its own or in words:
 *  allowing it would answer nothing. */
const isQuestion = (need: Need): boolean => need.kind === "question" || !!need.options?.length;

const isSessions = (at: DecideRef): at is Extract<DecideRef, { kind: "session" | "codex" }> => at.kind === "session" || at.kind === "codex";

/** Whether a session asks for more than the phone knows it can show. */
export const mayAskMore = (need: Need, at: DecideRef): boolean => isSessions(at) && !isQuestion(need) && !need.request?.whole;

/** Whether its computer sent none of a request, for being too long. */
export const tooLongHere = ({ request }: Need): boolean => !!request && !request.whole && !request.revision;

export const phoneMayAllow = (need: Need, at: DecideRef): boolean =>
  !need.needsFaceId && !isQuestion(need) && !COMPUTER_ONLY.has(at.kind) && !mayAskMore(need, at);

/** What `choice` answers: allowing a session's request says which one the
 *  person was shown. */
export const answerTo = ({ request }: Need, at: DecideRef, choice: Choice): DecideRef =>
  choice === "allow" && request && isSessions(at) ? { ...at, revision: request.revision } : at;

const FIRST = ["command", "url", "file_path", "path"];

/** A request's values, what it's about first. */
export const fieldsOf = ({ fields }: ShownRequest): ShownRequest["fields"] => [
  ...FIRST.flatMap((name) => fields.filter((f) => f.name === name)),
  ...fields.filter((f) => !FIRST.includes(f.name)),
];

/** Whether a plan's need is a change to one that runs: an older hub says it
 *  in the ask alone. */
const isPlanChange = ({ plan, ask }: Need): boolean => (plan ? plan === "change" : ask.startsWith("Plan change:"));

/** How many requests one answer settles. */
const manyOf = (at: DecideRef): number => (at.kind === "batch" ? at.requestIds.length : 1);

const REFUSE: Partial<Record<DecideRef["kind"], string>> = {
  breaker: "Keep paused",
  config: "Keep saved",
  hand: "Keep it off",
  plan: "Turn down the change",
};

const refusal = (need: Need, at: DecideRef): string =>
  isQuestion(need) ? "Don’t answer" : manyOf(at) > 1 ? "Deny all" : (REFUSE[at.kind] ?? "Don’t allow");

/** An answer the person can give from the phone. */
export interface Offer {
  choice: Choice;
  label: string;
}

/** What `need` can be answered with here: what turns it down first, and
 *  allowing it, once, last. */
export const offersOf = (need: Need): Offer[] => {
  if (need.answer.kind !== "decide") return [];
  const { at } = need.answer;
  if (at.kind === "other" || (at.kind === "plan" && !isPlanChange(need))) return [];
  const offered: readonly Choice[] = at.kind === "codex" && at.choices.length ? at.choices : ["allow", "deny"];
  const many = manyOf(at);
  const all: Offer[] = [
    { choice: "cancel", label: "Deny and stop" },
    { choice: "deny", label: refusal(need, at) },
    ...(phoneMayAllow(need, at) ? [{ choice: "allow" as const, label: many > 1 ? `Approve all ${many}` : "Allow once" }] : []),
  ];
  return all.filter((o) => offered.includes(o.choice));
};

/** Whether `a` and `b` ask the same thing, so an answer meant for one is
 *  meant for the other. */
export const sameAsk = (a: Waiting, b: Waiting): boolean => JSON.stringify(askedOf(a)) === JSON.stringify(askedOf(b));

const askedOf = (w: Waiting): unknown[] =>
  w.from === "floor"
    ? [w.need.ask, w.need.why ?? null, w.need.options ?? null, w.need.answer, w.need.request?.revision ?? null]
    : [w.item.revision ?? null, w.item.title, w.item.what, w.item.why ?? null, w.item.holdingUp ?? null, w.item.choices, w.item.forYou];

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

/** How its tag is coloured: what holds work up, what is to be decided, and
 *  what is only news of someone. */
export const toneOf = (w: Waiting): "blocked" | "signal" =>
  w.from === "floor" || w.item.kind === "approval" || w.item.kind === "stalled" ? "blocked" : "signal";

const isRouted = ({ answer }: Need): boolean => answer.kind === "decide" && (answer.at.kind === "routed" || answer.at.kind === "batch");

export const titleOf = (w: Waiting): string => {
  if (w.from === "list") return w.item.title;
  if (w.command) return "Run this command?";
  return isRouted(w.need) ? `Wants to ${w.need.ask}` : w.need.ask;
};

/** The unattended work it came from, in words. */
export const cameFrom = ({ answer }: Need): string | null => {
  const at = answer.kind === "decide" ? answer.at : null;
  return ((at?.kind === "routed" || at?.kind === "batch") && at.from) || null;
};

export const askedBy = (w: Waiting): string => (w.from === "list" ? (w.item.source ?? "Your boss") : w.need.who.name);
