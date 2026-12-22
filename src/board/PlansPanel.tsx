import { useEffect, useId, useRef, type KeyboardEvent } from "react";
import { PlanCard } from "../crew/PlanCard";
import { countsLine, over, planNote, standing } from "../crew/plan";
import { PlanBar, usePlanProgress } from "../crew/PlanRow";
import { usePlans } from "../crew/planStore";
import type { BossPlan } from "../hub/types";
import { useBoard } from "./store";
import { hidesDone, setBoardView, useBoardView } from "./views";

/** A key pressed in a field that takes text is the field's. */
const inField = (target: EventTarget | null): boolean =>
  target instanceof Element && !!target.closest('input:not([type="checkbox"]):not([type="radio"]), textarea, select');

/** A finished plan's date, as its line in the list says it. */
const finishedOn = (at: string): string => new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });

/** A board's Plans panel, on the right of its columns. With plan `shown`,
 *  that plan whole (`PlanCard`), its tickets grouped by where they stand;
 *  else the board's plans, a card each that shows it, the finished ones
 *  folded behind Show n finished plans (`finished`, the board's, which reads
 *  them in full only once asked), and New plan (`onNew`; refused with
 *  `newWhy` when none can be made). `overlay`: it lies over the columns, and
 *  Escape closes it (`onClose`). Focus lost with what it showed comes back to
 *  it. */
export function PlansPanel({
  id,
  board,
  plans,
  shown,
  finished,
  onFinished,
  onNew,
  newWhy,
  overlay,
  onClose,
}: {
  id: string;
  board: string;
  plans: readonly BossPlan[];
  shown: string | null;
  finished: boolean;
  onFinished: (on: boolean) => void;
  onNew: () => void;
  newWhy: string | null;
  overlay: boolean;
  onClose: () => void;
}) {
  const ref = useRef<HTMLElement>(null);
  const view = useBoardView(board);
  const show = useBoard((s) => s.showPlan);
  const ended = plans.filter(over);
  const going = plans.filter((p) => !over(p));
  const open = plans.find((p) => p.id === shown);
  // None left to show: Show finished is off again, for the next one.
  useEffect(() => {
    if (ended.length === 0) onFinished(false);
  }, [ended.length, onFinished]);
  const openId = open?.id ?? null;
  const was = useRef(openId);
  useEffect(() => {
    if (was.current === openId) return;
    was.current = openId;
    if (document.activeElement === document.body) ref.current?.focus();
  }, [openId]);
  const onKeyDown = (e: KeyboardEvent) => {
    if (!overlay || e.key !== "Escape" || e.defaultPrevented || inField(e.target)) return;
    e.preventDefault();
    onClose();
  };
  return (
    <aside id={id} ref={ref} tabIndex={-1} className="plans-panel" aria-label="Plans" onKeyDown={onKeyDown}>
      {open ? (
        <PlanCard
          key={open.id}
          mentioned={{ id: open.id, revision: open.revision }}
          panel={{ onBack: () => show(null), hideDone: hidesDone(view), onHideDone: (on) => setBoardView(board, { hideDone: on }) }}
        />
      ) : (
        <>
          <div className="pp-list-head">
            <h2 className="pp-list-title">Plans on this board</h2>
            <span className="small muted">
              {going.length} active · {ended.length} finished
            </span>
            <span className="pp-gap" />
            <button type="button" className="btn btn-sm" aria-disabled={!!newWhy || undefined} title={newWhy ?? "Pick tickets for a plan"} onClick={() => !newWhy && onNew()}>
              New plan
            </button>
          </div>
          <div className="pp-scroll pp-list">
            {plans.length === 0 && <p className="small muted pp-none">No plans on this board yet. New plan picks tickets for its boss to plan.</p>}
            {going.map((p) => (
              <PlanListCard key={p.id} plan={p} onPick={() => show(p.id)} />
            ))}
            {ended.length > 0 && (
              <button type="button" className="link small pp-show-finished" aria-expanded={finished} onClick={() => onFinished(!finished)}>
                {finished ? "Hide finished plans" : `Show ${ended.length} finished ${ended.length === 1 ? "plan" : "plans"}`}
              </button>
            )}
            {finished && (
              <ul className="pp-finished">
                {ended.map((p) => (
                  <li key={p.id}>
                    <button type="button" className="pp-finished-line" aria-label={`${p.goal}: ${standing(p).text}, ${finishedOn(p.updatedAt)}`} onClick={() => show(p.id)}>
                      <span className={p.state === "done" ? "pp-finished-mark state-done" : "pp-finished-mark faint"} aria-hidden="true">
                        {p.state === "done" ? "✓" : "×"}
                      </span>
                      <span className="pp-finished-goal">{p.goal}</span>
                      <span className="small muted">
                        {standing(p).text} · {finishedOn(p.updatedAt)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </aside>
  );
}

/** A plan going, as a card in the list: where it stands, its goal, how far
 *  it has got, and what it needs, why it is paused, or the hub's refusal.
 *  Choosing it shows it. */
function PlanListCard({ plan, onPick }: { plan: BossPlan; onPick: () => void }) {
  const refusal = usePlans((s) => s.refusals[plan.id]);
  const said = useId();
  const now = usePlanProgress(plan);
  const stand = standing(plan);
  const note = planNote(plan, now);
  const described = [`${said}-stand`, `${said}-counts`, note && `${said}-note`, refusal && `${said}-refusal`].filter(Boolean).join(" ");
  return (
    <button type="button" className="pp-card" aria-label={`Plan: ${plan.goal}`} aria-describedby={described} onClick={onPick}>
      <span className="pp-card-top">
        <span id={`${said}-stand`} className={`chip pc-chip-${stand.look}`}>
          {stand.text}
        </span>
        <span className="pp-gap" />
        <span id={`${said}-counts`} className="small muted">
          {countsLine(now)}
        </span>
      </span>
      <span className="pp-card-goal">{plan.goal}</span>
      <PlanBar now={now} className="pp-card-bar" />
      {note && (
        <span id={`${said}-note`} className="small muted">
          {note}
        </span>
      )}
      {refusal && (
        <span id={`${said}-refusal`} className="small state-blocked">
          {refusal.text}
        </span>
      )}
    </button>
  );
}
