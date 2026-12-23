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
export const leavesCards = (m: ChatMessage): boolean =>
  m.role === "assistant" && [m.steps, m.tools].some((ran) => (ran ?? []).some(leavesCard));

/** A form or exercise in what an answer says. */
const ASKS = /```wf-(form|learn)\b/;

/** Whether `m` carries a card for you to act on: one its turn's tools
 *  left, one it mentions (a plan, an approval, a suggestion, a question),
 *  an approval it routes, or a form or exercise it sets. */
export const carriesCard = (m: ChatMessage): boolean =>
  leavesCards(m) ||
  (m.role === "assistant" &&
    (!!m.requestId ||
      !!m.batch ||
      !!m.talk ||
      !!m.desk?.plan ||
      [m.desk?.approvals, m.desk?.suggestions, m.desk?.questions].some((cards) => !!cards?.length) ||
      ASKS.test(m.content)));

/** How long before a row made its cards its turn may have made the first
 *  of them, where nothing nearer says when the turn began. */
const TURN_MOST_MS = 15 * 60_000;

/** How far the hub's clock, which times what a card shows, may be from
 *  this computer's, which times a call heard live. */
export const SLACK_MS = 5000;

/** A row that left cards of one kind: when it made them, by its last call
 *  that left one (live, when that call ended, this computer's clock; kept,
 *  its own time, its turn's end), whether a call of its still runs (the
 *  hub yet to make what it shows), whether it was heard live, and how far
 *  back its turn may have begun. */
interface Maker {
  id: string;
  made: number;
  running: boolean;
  live: boolean;
  begun: number;
}

const makerOf = (shown: readonly ChatMessage[], m: ChatMessage, i: number, leaves: (t: Called) => boolean): Maker | undefined => {
  const calls = m.tools.filter(leaves);
  const live = calls.length > 0;
  if (m.role !== "assistant" || (!live && !(m.steps ?? []).some(leaves))) return undefined;
  const times = calls.flatMap((t) => (t.endedAt ?? t.startedAt) ?? []);
  const made = times.length ? Math.max(...times) : Date.parse(m.at);
  return Number.isNaN(made) ? undefined : { id: m.id, made, running: calls.some((t) => !t.done), live, begun: begunBy(shown, m, i, made) };
};

/** How far back the turn of `m`, at `i` in `shown`, may have begun: at
 *  your message it names as the one it answers; else at the earlier of
 *  your last message before it and `TURN_MOST_MS` before it made its cards
 *  (`made`), since a boss answers no message of yours by name, and you may
 *  write while its turn runs. */
const begunBy = (shown: readonly ChatMessage[], m: ChatMessage, i: number, made: number): number => {
  const named = m.replyTo ? shown.find((x) => x.role === "user" && x.clientId === m.replyTo) : undefined;
  if (named) return Date.parse(named.at);
  const yours = shown.slice(0, i).findLast((x) => x.role === "user");
  return Math.min(yours ? Date.parse(yours.at) : Infinity, made - TURN_MOST_MS);
};

/** Where the cards of one kind a row shows were made: after `since` and by
 *  `until` (ISO, as the hub's clock says), with no end where none is set. */
export interface CardSpan {
  since: string;
  until?: string;
}

/** The span of each row of `shown` that left cards by calls `leaves` takes:
 *  from when its turn began, or where the span of the row that made its
 *  own before it ends, whichever is later, to when it made its own. It has
 *  no end while a call of its runs, and the newest heard live runs on for
 *  as long as a turn may, the hub's clock being no match for this
 *  computer's. Once their calls are over the spans never overlap, so each
 *  card shows once, on the row that made it, however the rows are ordered
 *  and wherever your messages fall among them. */
const spansOf =
  (leaves: (t: Called) => boolean) =>
  (shown: readonly ChatMessage[]): ReadonlyMap<string, CardSpan> => {
    const makers = shown.flatMap((m, i) => makerOf(shown, m, i, leaves) ?? []).sort((a, b) => a.made - b.made);
    const iso = (t: number) => new Date(t).toISOString();
    return new Map(
      makers.map((r, i) => {
        const before = makers[i - 1];
        const since = Math.max(r.begun - SLACK_MS, before ? before.made + SLACK_MS : -Infinity);
        const after = r.live && i === makers.length - 1 ? TURN_MOST_MS : SLACK_MS;
        return [r.id, { since: iso(since), ...(r.running ? {} : { until: iso(r.made + after) }) }];
      }),
    );
  };

const setupSpans = spansOf(isSetupCall);
const proposalSpans = spansOf(isProposal);

/** Where a row's setups were started and its theme proposals made, as the
 *  plain props its message takes: the same from one render to the next
 *  while they are. */
export interface CardsAt {
  setupsAfter?: string;
  setupsBy?: string;
  proposalsAfter?: string;
  proposalsBy?: string;
  /** Its talk's card is on an earlier row: this one is a line about it. */
  talkAgain?: boolean;
}

/** The rows of `shown` whose talk's card an earlier row carries. */
export const talkRepeats = (shown: readonly ChatMessage[]): ReadonlySet<string> => {
  const first = new Map<string, ChatMessage>();
  for (const m of shown) {
    const was = m.talk && first.get(m.talk);
    if (m.talk && (!was || Date.parse(m.at) < Date.parse(was.at))) first.set(m.talk, m);
  }
  return new Set(shown.filter((m) => m.talk && first.get(m.talk) !== m).map((m) => m.id));
};

/** Where each row of `shown` made the cards it shows. */
export const cardsAt = (shown: readonly ChatMessage[]): ReadonlyMap<string, CardsAt> => {
  const setups = setupSpans(shown);
  const proposals = proposalSpans(shown);
  const again = talkRepeats(shown);
  return new Map(
    [...new Set([...setups.keys(), ...proposals.keys(), ...again])].map((id) => [
      id,
      {
        setupsAfter: setups.get(id)?.since,
        setupsBy: setups.get(id)?.until,
        proposalsAfter: proposals.get(id)?.since,
        proposalsBy: proposals.get(id)?.until,
        ...(again.has(id) ? { talkAgain: true } : {}),
      },
    ]),
  );
};

/** The span of a message no span was found for (a room's): from its own
 *  time, for as long as a turn may run. */
export const lonelySpan = (m: Pick<ChatMessage, "at">): CardSpan => {
  const at = Date.parse(m.at);
  return Number.isNaN(at) ? { since: m.at } : { since: new Date(at - SLACK_MS).toISOString(), until: new Date(at + TURN_MOST_MS).toISOString() };
};
