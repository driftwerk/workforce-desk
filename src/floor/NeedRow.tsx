import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useDesk } from "../hub/store";
import type { Choice } from "../hub/floor";
import type { Session } from "../hub/types";
import { allowLabel } from "../session/Approval";
import { openTarget, type Target } from "../shell/navigate";
import { OptionChips } from "../ui/OptionChips";
import { dismissQuestions } from "../line/LinePanel";
import { useLinePanel } from "../line/panel";
import { plainError } from "../ui/plainError";
import { unticked } from "../ui/plain";
import type { FloorNeed } from "./merge";
import { FloorRow, useStaleNote, useWhoName } from "./Row";
import { useFloor } from "./store";
import { placeLabel, targetOf } from "./target";
import { dayClock, durationOf } from "./time";
import { hubFor } from "../hub/store";
import { sessionKeyOfItem } from "./needs";
import { isLineNeed, toDecide } from "../needs/waiting";
import { usePlans } from "../crew/planStore";
import { budgetText } from "../crew/plan";
import type { PlanBudget } from "../hub/types";
import { knowsOf, type KnowsRequest } from "../hub/knows";
import { localAccount } from "../groups/move";
import { useChat } from "../chat/store";
import { FEATURES } from "../chat/types";

/** Focus in a row that goes moves to the list it was in. */
const useFocusKept = () => {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const row = ref.current;
    return () => {
      if (row?.contains(document.activeElement)) row.closest<HTMLElement>('[role="list"]')?.focus();
    };
  }, []);
  return ref;
};

const DECIDING: Record<Choice, { word: string; busy: string; done: string }> = {
  allow: { word: "Allow", busy: "Allowed…", done: "Allowed" },
  allow_for_session: { word: "Allow for this session", busy: "Allowed…", done: "Allowed for this session" },
  deny: { word: "Deny", busy: "Denied…", done: "Denied" },
  cancel: { word: "Deny and stop", busy: "Stopped…", done: "Denied and stopped" },
};

/** What Desk's breaker holds is answered Continue or Keep paused (the
 *  hub's allow and deny). */
const BREAKER: Record<"allow" | "deny", { word: string; busy: string; done: string }> = {
  allow: { word: "Continue", busy: "Going on…", done: "Going on" },
  deny: { word: "Keep paused", busy: "Keeping it paused…", done: "Kept paused" },
};

const isBreaker = (need: FloorNeed): boolean => need.answer.kind === "decide" && need.answer.at.kind === "breaker";

/** Whether an agent elsewhere may hand the person's boss requests is
 *  answered Yes or No. */
const HAND: Record<"allow" | "deny", { word: string; busy: string; done: string }> = {
  allow: { word: "Yes", busy: "Letting it…", done: "Let it hand your boss requests" },
  deny: { word: "No", busy: "Keeping it off…", done: "Kept off" },
};

/** The agent elsewhere a need asks about handing the person's boss
 *  requests (`<hub>/<agent>`). */
const handOf = (need: Pick<FloorNeed, "answer">): string | null =>
  need.answer.kind === "decide" && need.answer.at.kind === "hand" ? need.answer.at.agent : null;

/** A boss's plan to approve, or a change of scope to one: the plan's id. */
const planOf = (need: Pick<FloorNeed, "answer">): string | null =>
  need.answer.kind === "decide" && need.answer.at.kind === "plan" ? need.answer.at.plan : null;

/** How many routed approvals a need answers together: a batch's requests,
 *  one for a routed request from a hub that asks them in batches, else
 *  null (an older hub's routed need reads as it always did). */
const approvalsOf = (need: Pick<FloorNeed, "answer">, batches: boolean): number | null => {
  if (need.answer.kind !== "decide") return null;
  const at = need.answer.at;
  if (at.kind === "batch") return at.requestIds.length;
  return at.kind === "routed" && batches ? 1 : null;
};

/** The unattended work a routed approval's need came from, in words. */
const fromOf = (need: Pick<FloorNeed, "answer">): string | null => {
  const at = need.answer.kind === "decide" ? need.answer.at : null;
  return (at?.kind === "routed" || at?.kind === "batch") && at.from ? at.from : null;
};

/** A need's answers in the order its buttons show them: routed approvals
 *  deny before they approve, as their cards in chat do. */
const inOrder = (choices: Choice[], approvals: number | null): Choice[] => (approvals === null ? choices : [...choices].reverse());

/** Routed approvals are approved or denied, all of a batch at once. */
const approvalWords = (n: number) => ({
  allow: { word: n === 1 ? "Approve" : `Approve all ${n}`, busy: "Approving…", done: "Approved" },
  deny: { word: n === 1 ? "Deny" : "Deny all", busy: "Denying…", done: "Denied" },
});

/** A plan is approved (and runs) from Needs you; looking at it, editing or
 *  dropping it is in its boss's DM. */
const PLAN = {
  proposed: { word: "Approve and start", busy: "Approving…", done: "Approved: it starts", open: "Open in chat" },
  change: { word: "Approve", busy: "Approving…", done: "Approved", open: "Look" },
  failing: { word: "Continue", busy: "Going on…", done: "Going on", open: "Look" },
} as const;
const TURN_DOWN = { word: "Turn down", busy: "Turning it down…", done: "Turned down" };

/** What a plan's need asks: to approve the plan, a change of scope to it,
 *  or whether it goes on after its sessions kept failing to start. */
type PlanAsk = keyof typeof PLAN;

/** How a choice reads on `need` (`ask`: what a plan's need asks;
 *  `approvals`: how many routed approvals it answers together). */
const wordsOf = (need: FloorNeed, choice: Choice, ask: PlanAsk = "proposed", approvals: number | null = null) =>
  approvals !== null && (choice === "allow" || choice === "deny")
    ? approvalWords(approvals)[choice]
    : planOf(need) && choice === "allow"
    ? PLAN[ask]
    : planOf(need) && choice === "deny"
      ? TURN_DOWN
      : isBreaker(need) && (choice === "allow" || choice === "deny")
      ? BREAKER[choice]
      : handOf(need) && (choice === "allow" || choice === "deny")
        ? HAND[choice]
        : DECIDING[choice];

/** The answers a need offers, in the order they read: Codex says its own
 *  (an escalated command offers only Allow and Cancel); the rest allow or
 *  deny. */
const choicesOf = (need: FloorNeed, ask: PlanAsk = "proposed"): Choice[] => {
  if (need.answer.kind !== "decide") return [];
  const at = need.answer.at;
  // A change of scope is approved or turned down; a plan's own Deny only
  // leaves it be (Open in chat is the other answer, to drop or edit it).
  if (at.kind === "plan") return ask === "change" ? ["allow", "deny"] : ["allow"];
  if (at.kind === "other") return [];
  if (at.kind !== "codex") return ["allow", "deny"];
  const order: Choice[] = ["allow", "allow_for_session", "deny", "cancel"];
  return order.filter((c) => at.choices.includes(c));
};

/** Opens a session as the side panel beside the main view (never in a grid,
 *  even when one shows it), with its questions shown under its terminal. */
export const goToQuestions = (sessionId: string): void => {
  // `sessionId` is the session's key (see `keyOf`).
  useLinePanel.getState().show(sessionId);
  openTarget({ kind: "session", sessionId }, { beside: true });
};

/** A session on this computer whose turn ended asking: what Desk read, and
 *  what answers it here. */
const useAsking = (need: FloorNeed): Session | null =>
  useDesk((s): Session | null => {
    const key = sessionKeyOfItem(need);
    const session = key ? s.sessions[key] : undefined;
    return session?.state === "asking" && session.asked ? session : null;
  });

/** What a plan's need asks: by the revision it asks about against the one
 *  approved (none approved, or the first, is the plan itself). */
const usePlanAsk = (need: FloorNeed): PlanAsk => {
  const plan = planOf(need);
  const revision = planRevisionOf(need);
  return usePlans((s): PlanAsk => {
    const p = plan ? s.plans[plan] : undefined;
    if (p && p.approvedRevision === revision && p.paused === "start_failing") return "failing";
    if (revision === 1 || p?.approvedRevision === null) return "proposed";
    return "change";
  });
};

const planRevisionOf = (need: Pick<FloorNeed, "answer">): number => (need.answer.kind === "decide" && need.answer.at.kind === "plan" ? need.answer.at.revision : 0);

const useApprovals = (need: FloorNeed): number | null => approvalsOf(need, useChat((s) => !!s.hubFeatures[need.hubId]?.has(FEATURES.approvalBatches)));

/** Opens where `need` is, beside the main view (even when a grid shows it):
 *  a plan on its card, scrolled to, to be looked at; a terminal's question
 *  at its prompt. */
export const openNeedAt = (need: FloorNeed, target: Target): void => {
  const plan = planOf(need);
  if (plan) usePlans.getState().look(plan);
  openTarget(target, { beside: true, reply: need.answer.kind === "terminal" });
};

/** What answers `need`, each button naming whose need it answers, or takes
 *  it off the lists (`onNotNeeded`). `compact`, in a list whose row opens
 *  it: without the buttons and words that only send you to it, and what its
 *  session asked is dismissed as `onNotNeeded` does, with an Undo there. */
export function NeedAnswers({ need, onNotNeeded, compact = false }: { need: FloorNeed; onNotNeeded: () => void; compact?: boolean }) {
  const rooms = useDesk((s) => s.rooms);
  const asking = useAsking(need);
  const [acting, setActing] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const ours = sessionKeyOfItem(need);
  const line = isLineNeed(need) && !!ours;
  const act = (what: "allowAsked" | "dismissAsked") => () => {
    const hub = asking ? hubFor(asking) : null;
    if (!asking || !hub || acting) return;
    setActing(true);
    setRefused(null);
    hub[what](asking.id)
      .catch((e: unknown) => setRefused(plainError(e)))
      .finally(() => setActing(false));
  };
  const denied = asking?.asked?.denied ?? null;
  const plan = planOf(need);
  const revision = planRevisionOf(need);
  const ask = usePlanAsk(need);
  // A plan, or a change to it, is approved here only once the person has
  // seen that revision whole on its card (Look first); going on after its
  // starts kept failing approves nothing new.
  const looked = usePlans((s) => (plan ? (s.seen[plan] ?? 0) >= revision : true));
  const decides = !plan || ask === "failing" || looked;
  const approvals = useApprovals(need);
  const deciding = useFloor((s) => s.deciding[need.key]);
  const problem = useFloor((s) => s.problems[need.key]) ?? refused;
  const stale = useStaleNote(need);
  const name = useWhoName(need);
  const target = targetOf(need, rooms);
  const btn = (look: string) => (compact ? `${look} btn-sm` : look);
  return (
    <span className="floor-need-buttons">
      {!compact && target && approvals !== null && (
        <button
          type="button"
          className={btn("btn")}
          aria-label={`Review ${name}’s requests in chat`}
          disabled={need.stale || !!deciding}
          title={stale}
          onClick={() => openTarget(target, { beside: true })}
        >
          Review in chat
        </button>
      )}
      {(decides ? inOrder(choicesOf(need, ask), approvals) : []).map((choice) => {
        const words = wordsOf(need, choice, ask, approvals);
        const word = deciding === choice ? words.busy : words.word;
        return (
          <button
            key={choice}
            type="button"
            className={btn(choice === "allow" ? (plan ? "btn btn-signal" : isBreaker(need) ? "btn btn-blocked" : "btn btn-approve") : "btn")}
            aria-label={`${word} “${need.ask}” for ${name}`}
            disabled={need.stale}
            aria-disabled={!!deciding}
            title={stale}
            onClick={() => !deciding && void useFloor.getState().decide(need.hubId, need, choice)}
          >
            {word}
          </button>
        );
      })}
      {denied?.allowable && (
        <button
          type="button"
          className={btn("btn btn-approve")}
          aria-label={`${allowLabel(denied)}: ${name}`}
          disabled={need.stale || acting}
          title={denied.detail ? `Only ${denied.detail}, until the session ends` : undefined}
          onClick={act("allowAsked")}
        >
          {allowLabel(denied)}
        </button>
      )}
      {line && (
        <>
          <button type="button" className={btn("btn btn-approve")} aria-label={`Go to ${name}`} disabled={need.stale || acting} onClick={() => goToQuestions(ours!)}>
            Go to session
          </button>
          <button
            type="button"
            className={btn("btn")}
            aria-label={`Dismiss “${need.ask}” from ${name}`}
            disabled={need.stale || acting}
            onClick={() => {
              if (compact) return onNotNeeded();
              setActing(true);
              setRefused(null);
              dismissQuestions([need.id.slice("line:".length)], need.machine)
                .catch((e: unknown) => setRefused(plainError(e)))
                .finally(() => setActing(false));
            }}
          >
            Dismiss
          </button>
        </>
      )}
      {!line && target && need.answer.kind === "reply" && (
        <button
          type="button"
          className={btn("btn btn-approve")}
          aria-label={`Reply to ${name}…`}
          disabled={need.stale || !!deciding}
          title={stale}
          onClick={() => openTarget(target, { beside: true, reply: true })}
        >
          Reply…
        </button>
      )}
      {!compact && plan && !decides && <span className="small faint">Look at it first</span>}
      {!compact && !line && target && approvals === null && (
        <button
          type="button"
          className={btn("btn")}
          aria-label={plan ? `${PLAN[ask].open}: ${name}'s plan` : need.answer.kind === "terminal" ? `Open ${name} to answer in the terminal` : `Open ${name}`}
          disabled={need.stale || !!deciding}
          title={need.answer.kind === "terminal" ? "Answer in the terminal" : stale}
          onClick={() => openNeedAt(need, target)}
        >
          {plan ? PLAN[ask].open : "Open"}
        </button>
      )}
      {asking && (
        <button type="button" className={btn("btn")} aria-label={`Dismiss what ${name} asked`} disabled={need.stale || acting} onClick={compact ? onNotNeeded : act("dismissAsked")}>
          Dismiss
        </button>
      )}
      {!line && !asking && !toDecide(need) && (
        <button
          type="button"
          className={btn("btn")}
          aria-label={`Dismiss “${need.ask}” from ${name}: not needed`}
          title="Take this off your lists, unanswered"
          onClick={onNotNeeded}
        >
          Not needed
        </button>
      )}
      <span className="sr-only" role="status">
        {deciding ? wordsOf(need, deciding, ask, approvals).done : ""}
      </span>
      {problem && (
        <span className="small state-blocked" role="alert">
          {problem}
        </span>
      )}
    </span>
  );
}

/** What still needs the person, as a row: it opens where it is (a session
 *  or a DM beside the main view), and is answered here too, each button
 *  naming whose need it answers. */
export function NeedRow({ need, now, onNotNeeded }: { need: FloorNeed; now: number; onNotNeeded: () => void }) {
  const rooms = useDesk((s) => s.rooms);
  const asking = useAsking(need);
  const line = isLineNeed(need) && !!sessionKeyOfItem(need);
  const plan = planOf(need);
  const revision = planRevisionOf(need);
  const ask = usePlanAsk(need);
  // What the plan may spend, said before it is approved.
  // A change's own: the revision it asks about (dropped until that is read).
  const planBudget = usePlans((s): PlanBudget | null => {
    if (!plan || ask === "failing") return null;
    if (ask === "proposed") return s.plans[plan]?.budget ?? null;
    const r = s.details[plan]?.revisions.find((x) => x.revision === revision);
    return r?.snapshot.budget ?? null;
  });
  const approvals = useApprovals(need);
  const ref = useFocusKept();
  const target = targetOf(need, rooms);
  const where = placeLabel(need.place, rooms);
  return (
    <div ref={ref} className="floor-need">
      <FloorRow
        item={need}
        look="blocked"
        time={
          line ? `waiting ${durationOf(need.since, now)} · it’s paused until you answer` : `waiting ${durationOf(need.since, now)} · since ${dayClock(need.since, now)}`
        }
        onOpen={target ? () => openTarget(target, { beside: true }) : undefined}
      >
        {approvals === null ? need.ask : `wants to ${need.ask}`}
        {need.chose && <span className="faint"> It chose: {need.chose}</span>}
        {where && <span className="faint"> · {where}</span>}
        {asking?.asked && <span className="faint"> · {asking.asked.why}</span>}
        {fromOf(need) && <span className="floor-need-why faint small">From {fromOf(need)}</span>}
        {need.why && <span className="floor-need-why faint small">{unticked(need.why)}</span>}
        {planBudget && <span className="floor-need-why faint small">Capped at {budgetText(planBudget)}.</span>}
      </FloorRow>
      {handOf(need) && <HeldWords agent={handOf(need)!} asked={`${need.since}·${need.ask}`} />}
      <OptionChips options={need.options} className="floor-need-options" />
      <NeedAnswers need={need} onNotNeeded={onNotNeeded} />
    </div>
  );
}

/** What an agent elsewhere holds for the person's word, in their own words:
 *  read for them here, never given to a boss. Read again whenever the need
 *  changes (another request held, one dropped). */
function HeldWords({ agent, asked }: { agent: string; asked: string }) {
  const [held, setHeld] = useState<KnowsRequest[] | "unread" | null>(null);
  useEffect(() => {
    const h = localAccount();
    if (!h) return;
    let shown = true;
    knowsOf(h)
      .requests(agent)
      .then((r) => shown && setHeld(r))
      .catch(() => shown && setHeld("unread"));
    return () => {
      shown = false;
    };
  }, [agent, asked]);
  if (held === "unread") return <p className="floor-need-held faint small">Desk couldn’t read what you asked just now.</p>;
  if (!held?.length) return null;
  return (
    <ul className="floor-need-held faint small" aria-label="What you asked">
      {held.map((r) => (
        <li key={r.askedAt + r.words}>
          “{r.words}” · in {r.place}
        </li>
      ))}
    </ul>
  );
}
