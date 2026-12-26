import { needsOn, type FloorNeed } from "../../src/floor/merge";
import type { Choice, DecideRef, Need, PendingApproval, ShownRequest } from "../../src/hub/types";
import type { Need as Item, NeedKind } from "../../src/needs/api";
import { asideShown, shownOf, type Shown } from "../../src/needs/list";
import { kindOf as shownKind, rawTitleOf, titleOf as shownTitle } from "../../src/needs/page";
import { commandIn, plainLine } from "../../src/needs/title";
import { isLineNeed, isTurnsQuestion } from "../../src/needs/waiting";
import { KIND_LABEL } from "../../src/needs/words";
import type { Answered, Desk } from "./live";

type Asks = { from: "floor"; need: Need } | { from: "list"; item: Item };

/** Something waiting on the person, as Desk lists it (`shown`): what a
 *  session or agent stopped on, or an item of their boss's list. */
export type Waiting = { key: string; computer: string; since: string; shown: Shown } & (
  | { from: "floor"; need: FloorNeed; command: string | null }
  | { from: "list"; item: Item }
);

/** What a place said that waits on the person. */
type Known = Pick<Desk, "floor" | "offset" | "items" | "sessions">;

/** The command a session asks to run: in full where its computer sends
 *  that, else as much as its session shows. */
const commandOf = (need: Need, sessions: Desk["sessions"]): string | null => {
  if (need.request) return need.request.fields.find((f) => f.name === "command")?.value ?? null;
  const at = need.answer.kind === "decide" ? need.answer.at : null;
  if (at?.kind !== "session" && at?.kind !== "codex") return null;
  const pending = sessions?.[at.sessionId]?.pending;
  return pending?.id === at.approvalId && pending.tool === "Bash" && pending.detail ? pending.detail : null;
};

/** `now`, with `id` of it as and where it `was`. */
const kept = <T extends { id: string }>(now: readonly T[], was: readonly T[], id: string | undefined): T[] => {
  const at = was.findIndex((t) => t.id === id);
  if (at < 0) return [...now];
  const rest = now.filter((t) => t.id !== id);
  return [...rest.slice(0, at), was[at]!, ...rest.slice(at)];
};

/** What place `id` said, with what the person answered there, and `was`
 *  known by `key` then, as they saw it. */
const withAnswered = (id: string, now: Known, key: string, was: Known): Known => {
  const seen = shownIn({ [id]: was }).find((s) => waitingFor(s, undefined).key === key);
  if (!seen || !now.floor) return now;
  const session = seen.need?.who.id ?? "";
  return {
    ...now,
    floor: { ...now.floor, needs: kept(now.floor.needs, was.floor?.needs ?? [], seen.need?.id) },
    items: kept(now.items ?? [], was.items ?? [], seen.item?.id),
    sessions: was.sessions?.[session] ? { ...now.sessions, [session]: was.sessions[session] } : now.sessions,
  };
};

/** `desks` as the person sees them: what they answered stays as it was until
 *  the answer is settled and what still waits was read, so that nothing
 *  takes its place under their finger. */
export const asSeen = (desks: Readonly<Record<string, Known | undefined>>, answers: Readonly<Record<string, Answered>>): Record<string, Known | undefined> =>
  Object.fromEntries(
    Object.entries(desks).map(([id, desk]) => [
      id,
      desk &&
        Object.entries(answers).reduce<Known>(
          (now, [at, how]) => (how.state === "sending" && at.startsWith(`${id}/`) ? withAnswered(id, now, at.slice(id.length + 1), how.was) : now),
          desk,
        ),
    ]),
  );

/** What waits on the person across `desks`, by place, as Desk on their
 *  computer lists it. */
export const shownIn = (desks: Readonly<Record<string, Known | undefined>>): Shown[] => {
  const known = Object.entries(desks).flatMap(([id, desk]) => (desk ? [{ id, desk }] : []));
  return shownOf(
    known.flatMap(({ id, desk }) => needsOn(desk.floor?.needs ?? [], desk.offset ?? 0, { hubId: id, local: false, stale: false })),
    Object.fromEntries(known.map(({ id, desk }) => [id, desk.items ?? []])),
    (id) => desks[id]?.floor?.asOf ?? null,
    () => false,
  );
};

/** What the person set aside lately across `desks`, to list again. */
export const asideIn = (desks: Readonly<Record<string, Known | undefined>>): Shown[] =>
  Object.entries(desks).flatMap(([id, desk]) => needsOn(desk?.floor?.setAside ?? [], desk?.offset ?? 0, { hubId: id, local: false, stale: false }).map(asideShown));

/** `shown` as its card and its page have it. */
export const waitingFor = (shown: Shown, sessions: Desk["sessions"]): Waiting => {
  const { need, item, hubId: computer, since } = shown;
  return need
    ? { from: "floor", key: `floor/${need.id}`, computer, since, shown, need, command: commandOf(need, sessions) }
    : { from: "list", key: `list/${item!.id}`, computer, since, shown, item: item! };
};

/** Everything of the person's on `computer`, what they put off too, newest
 *  first. */
export const allOn = (computer: string, desk: Known | undefined): Waiting[] =>
  shownIn({ [computer]: desk })
    .map((s) => waitingFor(s, desk?.sessions))
    .sort((a, b) => Date.parse(b.since) - Date.parse(a.since));

/** Everything waiting on the person on `computer` now, newest first. */
export const waitingOn = (computer: string, desk: Known | undefined): Waiting[] => allOn(computer, desk).filter((w) => !w.shown.snoozed);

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

const isQuestion = (need: Need): boolean => need.kind === "question";

/** Whether its answer is one of its own or in words, as an approval's may be
 *  too: allowing it would answer nothing. */
const takesItsOwn = (need: Need): boolean => isQuestion(need) || !!need.options?.length;

/** Whether `need` is the question that a session shows in its terminal
 *  (`pending`): one to answer in words or by a choice of its own, unlike a
 *  request to allow, a plan, or a form of another program's. */
export const asksInTerminal = (need: Need, pending: PendingApproval | null | undefined): boolean =>
  pending?.tool === "Question" && need.who.kind === "session" && need.answer.kind !== "reply" && need.id.endsWith(`:${pending.id}`);

const LINE = "line:";
const STALLED = "stalled:";

/** Where words answer `need`: a question on a session's line, by its id, or
 *  the session itself, as it ended its turn on one. What its terminal still
 *  waits on takes none, whatever it is. */
export const repliesTo = (need: Need): { ask: string } | { session: string } | null => {
  const { id, who, answer } = need;
  if (answer.kind !== "reply" || who.kind !== "session") return null;
  if (id.startsWith(LINE)) return { ask: id.slice(LINE.length) };
  return isTurnsQuestion(need) || id.startsWith(STALLED) ? { session: who.id } : null;
};

/** Whether `need` is a session's question, to be answered or dismissed as one:
 *  a session that came to a stop may ask something else meanwhile. */
export const isAsked = (need: Need): boolean => isLineNeed(need) || isTurnsQuestion(need);

const named = (id: string, at: string): string => `${id}@${Date.parse(at)}`;

/** One thing a session asked, by when it did on its computer's clock: it may
 *  ask by one id again. */
export const askId = ({ id, askedAt }: FloorNeed): string => named(id, askedAt);

/** Whether what a session asked as `asked` is still open among what its
 *  computer said waits. */
export const isStillAsked = (desk: Known | undefined, asked: string): boolean => !!desk?.floor?.needs.some((n) => named(n.id, n.since) === asked);

const isSessions = (at: DecideRef): at is Extract<DecideRef, { kind: "session" | "codex" }> => at.kind === "session" || at.kind === "codex";

/** Whether a session asks for more than the phone knows it can show. */
export const mayAskMore = (need: Need, at: DecideRef): boolean => isSessions(at) && !takesItsOwn(need) && !need.request?.whole;

/** Whether its computer sent none of a request, for being too long. */
export const tooLongHere = ({ request }: Need): boolean => !!request && !request.whole && !request.revision;

export const phoneMayAllow = (need: Need, at: DecideRef): boolean =>
  !need.needsFaceId && !takesItsOwn(need) && !COMPUTER_ONLY.has(at.kind) && !mayAskMore(need, at);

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
export const sameAsk = (a: Asks, b: Asks): boolean => askedOf(a) === askedOf(b);

/** All that `w` asks. */
export const askedOf = (w: Asks): string =>
  JSON.stringify(
    w.from === "floor"
      ? [w.need.ask, w.need.why ?? null, w.need.options ?? null, w.need.answer, w.need.request?.revision ?? null]
      : [w.item.revision ?? null, w.item.title, w.item.what, w.item.why ?? null, w.item.holdingUp ?? null, w.item.choices, w.item.forYou],
  );

export const kindOf = ({ shown }: Waiting): string => {
  const kind = shownKind(shown);
  return kind === "question" ? "Question" : (KIND_LABEL[kind as NeedKind] ?? "Waiting");
};

/** How its tag is coloured: what holds work up, what is to be decided, and
 *  what is only news of someone. */
export const toneOf = (w: Waiting): "blocked" | "signal" =>
  w.from === "floor" || w.item.kind === "approval" || w.item.kind === "stalled" ? "blocked" : "signal";

export const titleOf = (w: Waiting): string => shownTitle(w.shown);

/** Whether one of `values` has all that `said` asks for; one that was cut
 *  short, as far as it goes. */
const isIn = (values: readonly string[], said: string): boolean => {
  const asked = plainLine(commandIn(said) ?? said);
  const [head, isCut] = [asked.replace(/…$/, ""), asked.endsWith("…")];
  return values.map((v) => v.replace(/\s+/g, " ").trim()).some((v) => (isCut ? v.startsWith(head) : v.includes(head)));
};

/** Its own words, where its title says them in others and none of the
 *  `values` on the screen with it has them. */
export const wordsOf = (w: Waiting, values: readonly string[]): string | null => {
  const said = rawTitleOf(w.shown);
  const isAllSaid = plainLine(said) === titleOf(w) && !said.includes("](");
  return isAllSaid || isIn(values, said) ? null : said;
};

/** What put it off, while it is. */
export const putOffBy = ({ shown }: Waiting): Item | null => (shown.snoozed ? shown.item : null);

/** The unattended work it came from, in words. */
export const cameFrom = ({ answer }: Need): string | null => {
  const at = answer.kind === "decide" ? answer.at : null;
  return ((at?.kind === "routed" || at?.kind === "batch") && at.from) || null;
};

export const askedBy = (w: Waiting): string => (w.from === "list" ? (w.item.source ?? "Your boss") : w.need.who.name);
