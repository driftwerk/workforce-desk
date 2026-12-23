import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { Occurrence, When } from "./api";
import { shifted, snapped, type Edge } from "./layout";

// Dragging events on the grids: an event moved, or its end pulled, snaps
// to whole days and quarter hours as it goes, shows where it would land,
// and is handed on once it is let go somewhere else. A press that barely
// moves stays a click.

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

const STILL_PX = 4;
const steps = (px: number, per: number | undefined): number => (per ? Math.round(px / per) : 0);

/** The event being dragged, `grab` to start dragging one, and whether a
 *  click is a click (not the end of a drag). */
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
      if (landed && (delta.days || delta.minutes)) onDrop(o, shifted(o.when, delta.days, delta.minutes, zone, edge), from);
    };
    const up = end(true);
    const cancel = end(false);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
  };
  const isClick = (): boolean => {
    const was = dropped.current;
    dropped.current = false;
    return !was;
  };
  return { dragged, grab, isClick };
}

/** `occurrences` with each moved one where it shows now. */
export const placed = (occurrences: readonly Occurrence[], moved: Readonly<Record<string, When>>, dragged: Dragged | null): Occurrence[] =>
  occurrences.map((o) => {
    const when = dragged?.key === o.key ? dragged.when : moved[o.key];
    return when ? { ...o, when } : o;
  });
