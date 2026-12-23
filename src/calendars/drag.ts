import { useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import type { Occurrence, When } from "./api";
import { sameWhen, shifted, snapped, SNAP, type Edge } from "./layout";

// Dragging events on the grids: an event moved, or its end pulled, snaps
// to whole days and quarter hours as it goes, shows where it would land,
// and is handed on once it is let go somewhere else. A press that barely
// moves stays a click. From the keyboard, Alt and the arrows move a
// focused event the same steps, and Alt+Shift and the arrows pull its end.

/** How far the pointer goes for a day across, a week down, and a minute
 *  down, where the grid has them. */
export interface Scale {
  dayPx: number;
  weekPx?: number;
  minutePx?: number;
}

export interface Dragged {
  key: string;
  when: When;
}

export type Grab = (o: Occurrence, edge: Edge, scale: Scale, e: ReactPointerEvent<HTMLElement>) => void;

/** What a step down the grid is: a quarter hour (day and week), a week
 *  (month), or nothing (the all-day row). */
export type Rows = "minutes" | "weeks" | "none";

/** A move or pull by the keyboard. */
export interface Step {
  edge: Edge;
  days: number;
  minutes: number;
}

export type Nudge = (o: Occurrence, step: Step, from: HTMLElement) => void;

const ACROSS: Readonly<Record<string, number>> = { ArrowLeft: -1, ArrowRight: 1 };
const DOWN: Readonly<Record<string, number>> = { ArrowUp: -1, ArrowDown: 1 };
const ACROSS_KEYS = "Alt+ArrowLeft Alt+ArrowRight Alt+Shift+ArrowLeft Alt+Shift+ArrowRight";
const SHORTCUTS: Readonly<Record<Rows, string>> = {
  minutes: `${ACROSS_KEYS} Alt+ArrowUp Alt+ArrowDown Alt+Shift+ArrowUp Alt+Shift+ArrowDown`,
  weeks: `${ACROSS_KEYS} Alt+ArrowUp Alt+ArrowDown`,
  none: ACROSS_KEYS,
};

/** The step a key pressed on an event takes it, on a grid whose rows are
 *  `rows`: none unless Alt is held. */
export const keyStep = (e: Pick<KeyboardEvent, "key" | "altKey" | "shiftKey">, rows: Rows): Step | null => {
  const [across, down] = [ACROSS[e.key], DOWN[e.key]];
  if (!e.altKey) return null;
  if (e.shiftKey) {
    if (across) return { edge: "end", days: across, minutes: 0 };
    return rows === "minutes" && down ? { edge: "end", days: 0, minutes: down * SNAP } : null;
  }
  if (across) return { edge: "move", days: across, minutes: 0 };
  if (!down || rows === "none") return null;
  return rows === "minutes" ? { edge: "move", days: 0, minutes: down * SNAP } : { edge: "move", days: 7 * down, minutes: 0 };
};

/** What an event is given to be stepped by the keyboard. */
export const keyedBy = (nudge: Nudge, o: Occurrence, rows: Rows) => ({
  "aria-keyshortcuts": SHORTCUTS[rows],
  onKeyDown: (e: ReactKeyboardEvent<HTMLElement>) => {
    const step = keyStep(e, rows);
    if (!step) return;
    e.preventDefault();
    e.stopPropagation();
    nudge(o, step, e.currentTarget);
  },
});

const STILL_PX = 4;
const steps = (px: number, per: number | undefined): number => (per ? Math.round(px / per) : 0);

/** The event being dragged, `grab` to start dragging one, `nudge` to step
 *  one from the keyboard, and whether a click is a click (not the end of a
 *  drag). */
export function useDrag(zone: string, onDrop: (o: Occurrence, when: When, from: HTMLElement) => void) {
  const [dragged, setDragged] = useState<Dragged | null>(null);
  const dropped = useRef(false);
  const grab: Grab = (o, edge, scale, e) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    dropped.current = false;
    const from = e.currentTarget.closest("button") ?? e.currentTarget;
    const [x0, y0] = [e.clientX, e.clientY];
    let delta: { days: number; minutes: number } | null = null;
    const move = (m: PointerEvent) => {
      const [dx, dy] = [m.clientX - x0, m.clientY - y0];
      if (!delta && Math.hypot(dx, dy) < STILL_PX) return;
      delta = { days: steps(dx, scale.dayPx) + 7 * steps(dy, scale.weekPx), minutes: scale.minutePx ? snapped(dy / scale.minutePx) : 0 };
      setDragged({ key: o.key, when: shifted(o.when, delta.days, delta.minutes, zone, edge) });
    };
    const end = (landed: boolean) => () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      setDragged(null);
      if (!delta) return;
      dropped.current = true;
      setTimeout(() => (dropped.current = false));
      if (landed && (delta.days || delta.minutes)) onDrop(o, shifted(o.when, delta.days, delta.minutes, zone, edge), from);
    };
    const up = end(true);
    const cancel = end(false);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
  };
  const nudge: Nudge = (o, { edge, days, minutes }, from) => {
    const when = shifted(o.when, days, minutes, zone, edge);
    if (!sameWhen(when, o.when)) onDrop(o, when, from);
  };
  const isClick = (): boolean => !dropped.current;
  return { dragged, grab, nudge, isClick };
}

/** `occurrences` with each moved one where it shows now. */
export const placed = (occurrences: readonly Occurrence[], moved: Readonly<Record<string, When>>, dragged: Dragged | null): Occurrence[] =>
  occurrences.map((o) => {
    const when = dragged?.key === o.key ? dragged.when : moved[o.key];
    return when ? { ...o, when } : o;
  });
