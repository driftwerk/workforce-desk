import { useEffect, useId, useMemo, useState } from "react";
import { useBoard } from "../board/store";
import { MoreIcon, below } from "../groups/rows";
import { useDesk } from "../hub/store";
import type { BossPlan, BossPlanProgress } from "../hub/types";
import { Confirm } from "../ui/Confirm";
import { Menu, type MenuEntry } from "../ui/Menu";
import { plainError } from "../ui/plainError";
import { countsLine, liveTickets, over, pausedLabel, progress, resumable, ruled, segments, standing } from "./plan";
import { usePlans } from "./planStore";

/** Opens plan `p` on its board, in Desk's main area: its tickets alone in
 *  the columns, and the plan in the board's Plans panel. (Never in a grid's
 *  pane, whose board has no Plans panel.) */
export const openPlanOnBoard = (p: Pick<BossPlan, "id" | "board">): void => {
  const board = useBoard.getState();
  board.show(p.board);
  board.showPlan(p.id);
  useDesk.getState().setView("board");
};

/** Where plan `p`'s tickets stand, as its card counts them: the board's
 *  tickets as they now are, else what the hub last said of it. */
export const usePlanProgress = (p: BossPlan): BossPlanProgress => {
  const detail = usePlans((s) => s.details[p.id]);
  const board = useBoard((s) => s.tickets);
  return useMemo(() => (detail ? progress(liveTickets(detail, board).map(ruled)) : p.progress), [detail, board, p.progress]);
};

/** A plan's progress as a bar: a segment per standing, sized by its count. */
export function PlanBar({ now, className, title }: { now: BossPlanProgress; className?: string; title?: string }) {
  const parts = segments(now);
  return (
    <span className={className ? `pc-segbar ${className}` : "pc-segbar"} role="img" title={title} aria-label={parts.map((s) => `${s.n} ${s.kind}`).join(", ") || "nothing yet"}>
      {parts.map((s) => (
        <i key={s.kind} className={`pc-s-${s.kind}`} style={{ flex: s.n }} />
      ))}
    </span>
  );
}

/** A plan in a line, on its boss's Settings: its goal, where it stands,
 *  how far it has got, Open on board (`onOpen`), Pause or Resume, and its
 *  menu (End plan, or Remove once over). */
export function PlanRow({ plan, onOpen }: { plan: BossPlan; onOpen: () => void }) {
  const refusal = usePlans((s) => s.refusals[plan.id]);
  const [asking, setAsking] = useState<"pause" | "resume" | "remove" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const said = useId();
  const now = usePlanProgress(plan);
  const stand = standing(plan);
  const paused = plan.state === "paused" && plan.paused ? pausedLabel(plan, "Paused", true) : null;
  const line = countsLine(now);

  const run = async (what: "pause" | "resume" | "remove") => {
    if (asking) return;
    setAsking(what);
    setProblem(null);
    const store = usePlans.getState();
    try {
      await (what === "pause" ? store.pause(plan.id) : what === "resume" ? store.resume(plan.id) : store.remove(plan.id));
    } catch (e) {
      // A refusal the store explains is shown from there.
      if (!usePlans.getState().refusals[plan.id]) setProblem(plainError(e));
    } finally {
      setAsking(null);
    }
  };
  const busy = asking !== null;
  const told = refusal?.text ?? problem;
  return (
    <div className="plan-row" role="group" aria-label={`Plan: ${plan.goal}`} aria-describedby={told ? said : undefined}>
      <span className="plan-row-goal">{plan.goal}</span>
      <span className={`chip pc-chip-${stand.look}`} title={paused ?? undefined}>
        {stand.text}
      </span>
      <PlanBar now={now} className="plan-row-bar" title={line} />
      <span className="muted small plan-row-line">{line}</span>
      <button type="button" className="link small plan-row-board" onClick={onOpen}>
        Open on board
      </button>
      {/* Kept as wide with no button, so each line's count lines up. */}
      <span className="plan-row-act">
        {plan.state === "running" && (
          <button type="button" className="btn btn-sm" aria-disabled={busy || undefined} onClick={() => void run("pause")}>
            {asking === "pause" ? "Pausing…" : "Pause"}
          </button>
        )}
        {plan.state === "paused" && resumable(plan.paused) && (
          <button type="button" className="btn btn-sm" aria-disabled={busy || undefined} onClick={() => void run("resume")}>
            {asking === "resume" ? "Resuming…" : "Resume"}
          </button>
        )}
      </span>
      <PlanMenu plan={plan} busy={busy} onRemove={() => void run("remove")} />
      {told && (
        <span id={said} className="small state-blocked plan-row-said" role="alert">
          {told}
        </span>
      )}
    </div>
  );
}

/** A plan's ⋯: End plan (asked first) while it runs or is paused, Remove
 *  once it is finished or ended, and, with `onDrop`, Drop while it isn't
 *  over. Nothing when it has none of them. */
export function PlanMenu({ plan, busy, onRemove, onDrop }: { plan: BossPlan; busy: boolean; onRemove: () => void; onDrop?: () => void }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const [ending, setEnding] = useState(false);
  const going = plan.state === "running" || plan.state === "paused";
  const ended = over(plan);
  const entries: (MenuEntry & { kind: "item" })[] = [
    ...(going ? [{ kind: "item" as const, label: "End plan…", detail: "Stops it here; its tickets stay as they are", onSelect: () => setEnding(true) }] : []),
    ...(onDrop && !ended ? [{ kind: "item" as const, label: "Drop…", detail: "Ends it and drops its tickets not done", onSelect: onDrop }] : []),
    ...(ended ? [{ kind: "item" as const, label: "Remove", detail: "Takes it off the board; its tickets stay", onSelect: onRemove }] : []),
  ];
  // Finished meanwhile: there is nothing to end.
  useEffect(() => {
    if (!going) setEnding(false);
  }, [going]);
  if (entries.length === 0) return null;
  return (
    <>
      <button
        type="button"
        className="icon-btn-sm"
        aria-label={`More for the plan: ${plan.goal}`}
        aria-haspopup="menu"
        aria-disabled={busy || undefined}
        title={entries.map((e) => e.label.replace(/…$/, "")).join(", ")}
        onClick={(e) => !busy && setAt(below(e.currentTarget))}
      >
        <MoreIcon />
      </button>
      {at && <Menu label="Plan" at={at} onClose={() => setAt(null)} entries={entries} />}
      {ending && going && (
        <Confirm title="End this plan?" action="End plan" onConfirm={() => usePlans.getState().end(plan.id)} onClose={() => setEnding(false)}>
          <p>
            “{plan.goal}” stops: its boss starts no more of its tickets and stops watching it. Its tickets stay where they are on the board, and any session on one is left to you. You can remove it from the board once it has ended.
          </p>
        </Confirm>
      )}
    </>
  );
}

/** A boss's plans on its Settings tab, a line each, newest first: those
 *  not done or dropped, each opening on its board. Nothing when it has
 *  none. */
export function BossPlans({ boss, name }: { boss: string; name: string }) {
  const all = usePlans((s) => s.plans);
  const plans = useMemo(
    () =>
      Object.values(all)
        .filter((p) => p.boss === boss && !over(p))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [all, boss],
  );
  if (plans.length === 0) return null;
  return (
    <section id="plans" className="agent-section" aria-labelledby="plans-head">
      <h2 id="plans-head">Plans</h2>
      <span className="small muted">What {name} is running on the board. Each plan's whole card is on its board.</span>
      <div className="plan-rows">
        {plans.map((p) => (
          <PlanRow key={p.id} plan={p} onOpen={() => openPlanOnBoard(p)} />
        ))}
      </div>
    </section>
  );
}
