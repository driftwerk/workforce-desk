import { toolNameOf } from "./toolLine";
import type { ChatMessage } from "./types";

type Called = { name?: string; tool?: string };

const calledName = (t: Called): string => toolNameOf(t.name ?? t.tool ?? "");

/** The tool that sets a connection up. */
const SETUP_TOOL = "connections.setup";

/** The tools that make a theme proposal. */
const PROPOSES: ReadonlySet<string> = new Set(["theme.propose", "theme.revise"]);

export const isSetupCall = (t: Called): boolean => calledName(t) === SETUP_TOOL;

const isProposal = (t: Called): boolean => PROPOSES.has(calledName(t));

/** Whether call `t` leaves a card: a setup, or a theme proposal. */
const leavesCard = (t: Called): boolean => isSetupCall(t) || isProposal(t);

/** How many setups a turn's tools started. */
export const setupsStarted = (tools: readonly Called[] | undefined): number => (tools ?? []).filter(isSetupCall).length;

/** How many proposals a turn's tools made. */
export const proposalsMade = (tools: readonly Called[] | undefined): number => (tools ?? []).filter(isProposal).length;

/** Whether `m` started setups or made theme proposals, live or as kept:
 *  the cards a turn's tools leave, shown on the message that made them. */
export const leavesCards = (m: ChatMessage): boolean => m.role === "assistant" && [m.steps, m.tools].some((ran) => (ran ?? []).some(leavesCard));

/** A form or exercise in what an answer says. */
const ASKS = /```wf-(form|learn)\b/;

/** Whether `m` carries a card for you to act on: one its turn's tools
 *  left, one it mentions (a plan, an approval, a suggestion, a question),
 *  an approval it routes, or a form or exercise it sets. */
export const carriesCard = (m: ChatMessage): boolean =>
  leavesCards(m) ||
  (m.role === "assistant" &&
    (!!m.requestId ||
      !!m.desk?.plan ||
      [m.desk?.approvals, m.desk?.suggestions, m.desk?.questions].some((cards) => !!cards?.length) ||
      ASKS.test(m.content)));

/** The tools `m` ran, by name: live, or as kept steps. */
export const ranBy = (m: ChatMessage): string[] => [...(m.steps ?? []), ...m.tools].map(calledName);

/** How long before a row made its cards its turn may have made the first
 *  of them, where nothing nearer says when the turn began. */
export const TURN_MOST_MS = 15 * 60_000;

/** When `m` made its cards, at the latest: live, its last call that left
 *  one (this computer's clock); kept, its own time, its turn's end. */
const madeAt = (m: ChatMessage): number => {
  const calls = m.tools.filter((t) => leavesCard(t) && t.startedAt !== undefined).map((t) => t.startedAt!);
  return calls.length ? Math.max(...calls) : Date.parse(m.at);
};

/** When the turn of `m`, at `i` in `shown`, began at the latest: your
 *  message it names as the one it answers; else no later than a turn
 *  before it made its cards (`made`), nor than your last message before it
 *  (a boss answers no message of yours by name, and you may write while
 *  its turn runs). */
const begunBy = (shown: readonly ChatMessage[], m: ChatMessage, i: number, made: number): number => {
  const named = m.replyTo ? shown.find((x) => x.role === "user" && x.clientId === m.replyTo) : undefined;
  if (named) return Date.parse(named.at);
  const yours = shown.slice(0, i).findLast((x) => x.role === "user");
  return Math.min(yours ? Date.parse(yours.at) : Infinity, made - TURN_MOST_MS);
};

/** Where the cards a row shows were made, after `cardsSince` and by
 *  `cardsUntil` (ISO). */
export interface CardSpan {
  cardsSince: string;
  cardsUntil: string;
}

/** The span of each row of `shown` that leaves cards: from when its turn
 *  began, or the row before it (in the order they made them) made its own,
 *  whichever is later, to when it made its own. The spans never overlap,
 *  so each card shows once, on the row that made it, however the rows are
 *  ordered and wherever your messages fall among them. */
export const cardSpans = (shown: readonly ChatMessage[]): ReadonlyMap<string, CardSpan> => {
  const rows = shown
    .flatMap((m, i) => {
      const made = madeAt(m);
      return leavesCards(m) && !Number.isNaN(made) ? [{ id: m.id, made, begun: begunBy(shown, m, i, made) }] : [];
    })
    .sort((a, b) => a.made - b.made);
  const iso = (t: number) => new Date(t).toISOString();
  return new Map(
    rows.map((r, i) => [r.id, { cardsSince: iso(Math.max(r.begun, rows[i - 1]?.made ?? -Infinity)), cardsUntil: iso(r.made) }]),
  );
};
