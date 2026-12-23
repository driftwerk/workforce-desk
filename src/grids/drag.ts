// Dragging onto a grid or a dashboard. A session or agent comes from the
// sidebar, whose drag and drop (dnd-kit, in groups/SidebarGroups) carries
// it; a pane is dragged by its header (or a parked one from the tray), and
// an item of a Library from a dashboard's drawer or its area's header, with
// the pointer followed here. While any is over a grid, this says where —
// which pane and which part of it, which place in a layout of the floating
// strip, or which grid's row in the sidebar — and while a Library item is
// over a dashboard, which area and which part, so the grid or dashboard can
// show the zones and take the drop.

import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from "react";
import { create } from "zustand";
import { dropOnArea, moveArea } from "../dashboards/store";
import { close, zoneAt, type Pane, type PaneContent, type PresetId, type Zone } from "./engine";
import { changePanes, createGrid, deliver, dropOnPane, layOut, movePane, movePaneWithin, useGrids } from "./store";
import { boardContent, floorContent, roomContent, sessionContent } from "./engine";
import { setSectionOpen } from "../shell/SideSection";

export type GridTarget =
  | { kind: "pane"; gridId: string; paneId: string; zone: Zone }
  | { kind: "preset"; gridId: string; preset: PresetId; slot: number }
  /** ⇧ held: anywhere on the grid, into the next free place. */
  | { kind: "free"; gridId: string }
  /** A grid's row in the sidebar: its next free place. */
  | { kind: "row"; gridId: string }
  /** The Grids view showing no grid: a new grid, holding it. */
  | { kind: "new" };

/** An area of a dashboard, while an item of a Library is dragged. */
export interface AreaTarget {
  kind: "area";
  dashboard: string;
  area: string;
  zone: Zone;
}

export type DragTarget = GridTarget | AreaTarget;

/** A pane being dragged, from where it is: a grid's, or a dashboard's
 *  area (`gridId` the dashboard's id, `paneId` the area's). */
export interface FromPane {
  gridId: string;
  paneId: string;
  /** Dragged from the parked tray: it swaps with the pane it's dropped on. */
  parked?: boolean;
}

interface GridDrag {
  /** What's being dragged, while it is; `from` when it's a pane. */
  item: { content: PaneContent; name: string; from?: FromPane } | null;
  over: DragTarget | null;
  /** ⇧ is held: drop without snapping. */
  free: boolean;
  /** Where the pointer is, while a pane is dragged (its chip follows). */
  at: { x: number; y: number } | null;
}

export const useGridDrag = create<GridDrag>(() => ({ item: null, over: null, free: false, at: null }));

const sameTarget = (a: DragTarget | null, b: DragTarget | null) => JSON.stringify(a) === JSON.stringify(b);

/** A sidebar item's key (`session:<id>`, `agent:<hub>/<agent>`, and
 *  `room:<id>`, `board:<id>` or `floor:<group>` as `itemOf` names them) as
 *  what a pane holds. */
export const contentOfItem = (key: string): PaneContent | null => {
  const at = key.indexOf(":");
  const [kind, rest] = at < 0 ? [key, ""] : [key.slice(0, at), key.slice(at + 1)];
  if (kind === "floor") return floorContent(rest || null);
  if (!rest) return null;
  switch (kind) {
    case "session":
      return sessionContent(rest);
    case "agent":
      return { kind: "agent", agent: rest };
    case "room":
      return roomContent(rest);
    case "board":
      return boardContent(rest);
    default:
      return null;
  }
};

/** Where the pointer was last, so pressing or letting go of ⇧ without
 *  moving shows the change at once. */
let last: { x: number; y: number } | null = null;

const onKey = (e: KeyboardEvent) => {
  if (e.key !== "Shift") return;
  useGridDrag.setState({ free: e.type === "keydown" });
  if (last) moveGridDrag(last.x, last.y);
};

export const startGridDrag = (content: PaneContent, name: string): void => {
  useGridDrag.setState({ item: { content, name }, over: null, free: false });
  window.addEventListener("keydown", onKey);
  window.addEventListener("keyup", onKey);
};

/** The area of a dashboard under the point, and which part of it; none
 *  over the area `from` is. */
const areaAt = (els: readonly Element[], x: number, y: number, from?: FromPane): AreaTarget | null => {
  const area = els.map((el) => el.closest<HTMLElement>("[data-drop-area]")).find((el) => el !== null);
  if (!area) return null;
  const dashboard = area.dataset.dashboard!;
  if (from && from.gridId === dashboard && from.paneId === area.dataset.dropArea) return null;
  return { kind: "area", dashboard, area: area.dataset.dropArea!, zone: zoneAt(area.getBoundingClientRect(), x, y) };
};

/** What's under the point: for an item of a Library, a dashboard's area;
 *  else the floating layouts first, then a pane's body (its header too).
 *  The dragged chip itself is skipped, being under the pointer always. */
export const targetAt = (x: number, y: number, free: boolean, from?: FromPane, content?: PaneContent): DragTarget | null => {
  const els = typeof document.elementsFromPoint === "function" ? document.elementsFromPoint(x, y) : [];
  if (content?.kind === "library") return areaAt(els, x, y, from);
  for (const el of els) {
    if (!(el instanceof HTMLElement)) continue;
    const row = el.closest<HTMLElement>("[data-drop-grid-row]");
    if (row) return { kind: "row", gridId: row.dataset.dropGridRow! };
    if (!from && el.closest("[data-drop-new-grid]")) return { kind: "new" };
    const slot = from ? null : el.closest<HTMLElement>("[data-drop-preset]");
    if (slot) {
      return { kind: "preset", gridId: slot.dataset.grid!, preset: slot.dataset.dropPreset as PresetId, slot: Number(slot.dataset.slot ?? 0) };
    }
    const pane = el.closest<HTMLElement>("[data-drop-pane]");
    if (pane) {
      const gridId = pane.dataset.grid!;
      // A pane over itself goes nowhere.
      if (from && from.gridId === gridId && from.paneId === pane.dataset.dropPane) return null;
      if (free) return { kind: "free", gridId };
      const r = pane.getBoundingClientRect();
      return { kind: "pane", gridId, paneId: pane.dataset.dropPane!, zone: zoneAt(r, x, y) };
    }
    const grid = el.closest<HTMLElement>("[data-drop-grid]");
    if (grid && free) return { kind: "free", gridId: grid.dataset.dropGrid! };
  }
  return null;
};

/** The pointer moved; true while it's over a grid (the sidebar then shows
 *  no drop of its own). */
export const moveGridDrag = (x: number, y: number): boolean => {
  const s = useGridDrag.getState();
  if (!s.item) return false;
  last = { x, y };
  const over = targetAt(x, y, s.free, s.item.from, s.item.content);
  if (!sameTarget(over, s.over)) useGridDrag.setState({ over });
  if (s.item.from) useGridDrag.setState({ at: { x, y } });
  return over !== null;
};

/** The drag ended: where it landed on a grid (none when it was cancelled or
 *  wasn't over one), with what was dragged. */
export const endGridDrag = (canceled: boolean): { target: GridTarget; content: PaneContent } | null => {
  const { item, over } = useGridDrag.getState();
  window.removeEventListener("keydown", onKey);
  window.removeEventListener("keyup", onKey);
  useGridDrag.setState({ item: null, over: null, free: false, at: null });
  last = null;
  return !canceled && item && over && over.kind !== "area" ? { target: over, content: item.content } : null;
};

/** Puts what was dropped where it landed. */
export const dropOnGrid = (target: DragTarget, content: PaneContent): void => {
  if (target.kind === "area") {
    if (content.kind === "library") void dropOnArea(target.dashboard, target.area, target.zone, content);
  } else if (target.kind === "new") {
    deliver(createGrid(), content);
    // Its row shows in the sidebar.
    setSectionOpen("grids", true);
  }
  else if (target.kind === "pane") dropOnPane(target.gridId, target.paneId, target.zone, content);
  else if (target.kind === "preset") layOut(target.gridId, target.preset, { slot: target.slot, content });
  else deliver(target.gridId, content);
};

// ── Dragging a pane ────────────────────────────────────────────────────────

/** How far the pointer goes before a press on a header becomes a drag. */
const DRAG_PX = 4;

let dragged = false;

/** Whether a pane drag just ended (the click that follows isn't a click). */
export const paneJustDragged = (): boolean => dragged;

const onEscape = (e: KeyboardEvent) => {
  if (e.key !== "Escape" || !useGridDrag.getState().item?.from) return;
  e.preventDefault();
  e.stopPropagation();
  endPaneDrag(true);
};

/** A drag the pointer is followed for begins: a pane's (`from` where it
 *  is), or a new item of a Library's. */
export const startPaneDrag = (from: FromPane | undefined, content: PaneContent, name: string, x: number, y: number): void => {
  useGridDrag.setState({ item: { content, name, from }, over: null, free: false, at: { x, y } });
  document.body.classList.add("gpane-moving");
  window.addEventListener("keydown", onEscape, true);
};

/** The pane drag ended: dropped where it was over (a pane of its own grid
 *  moves itself, keeping what it shows; another grid takes it in its next
 *  free place; a new item of a Library goes where it was dropped), or
 *  nowhere when it was cancelled. */
export const endPaneDrag = (canceled: boolean): void => {
  const { item, over } = useGridDrag.getState();
  useGridDrag.setState({ item: null, over: null, free: false, at: null });
  document.body.classList.remove("gpane-moving");
  window.removeEventListener("keydown", onEscape, true);
  last = null;
  dragged = true;
  setTimeout(() => (dragged = false), 0);
  if (canceled || !item || !over) return;
  if (item.from) dropPane(item.from, over);
  else dropOnGrid(over, item.content);
};

/** Puts pane `from` where it was dropped: an area moves within its
 *  dashboard. */
export const dropPane = (from: FromPane, over: DragTarget): void => {
  if (over.kind === "area") {
    if (over.dashboard === from.gridId) void moveArea(from.gridId, from.paneId, over.area, over.zone);
    return;
  }
  const p = useGrids.getState().grids[from.gridId]?.panes.find((x) => x.id === from.paneId);
  // A pane is in a grid already, so there's one to show (see `targetAt`).
  if (!p?.content || over.kind === "new") return;
  if (over.gridId === from.gridId) {
    // A parked pane swaps in, whatever part of the pane it's dropped on.
    if (over.kind === "pane") movePaneWithin(from.gridId, from.paneId, over.paneId, p.rect ? over.zone : "center");
    return;
  }
  if (over.kind === "pane") {
    const content = p.content;
    changePanes(from.gridId, (panes) => close(panes, from.paneId));
    dropOnPane(over.gridId, over.paneId, over.zone, content);
  } else movePane(from.gridId, from.paneId, over.gridId);
};

/** A press that becomes a drag once the pointer has moved a little:
 *  `begin` starts the drag there, the pointer is then followed, and the
 *  drop made where it's let go. Presses on buttons (but drag handles) and
 *  fields are left alone. */
export function useDragPress(): (e: ReactPointerEvent, begin: (x: number, y: number) => void) => void {
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);
  return (e, begin) => {
    if (e.button !== 0) return;
    const t = e.target as Element;
    if (t.closest("button:not([data-drag-handle]), input, select, a")) return;
    const x0 = e.clientX;
    const y0 = e.clientY;
    let mine: GridDrag["item"] = null;
    const move = (ev: PointerEvent) => {
      if (!mine) {
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < DRAG_PX) return;
        begin(ev.clientX, ev.clientY);
        mine = useGridDrag.getState().item;
      }
      moveGridDrag(ev.clientX, ev.clientY);
    };
    const ours = () => mine !== null && useGridDrag.getState().item === mine;
    const up = (ev: PointerEvent) => {
      done();
      if (!ours()) return;
      moveGridDrag(ev.clientX, ev.clientY);
      endPaneDrag(ev.type === "pointercancel");
    };
    const done = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      stop.current = null;
    };
    stop.current?.();
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    stop.current = () => {
      done();
      if (ours()) endPaneDrag(true);
    };
  };
}

/** A pane's handle (its header, or its chip in the parked tray): pressed
 *  and moved, the pane is dragged. Presses on its buttons are left alone. */
export function usePaneDrag(gridId: string, pane: Pane, name: string): { onPointerDown: (e: ReactPointerEvent) => void } {
  const press = useDragPress();
  const content = pane.content;
  return {
    onPointerDown: (e) => content && press(e, (x, y) => startPaneDrag({ gridId, paneId: pane.id, parked: !pane.rect }, content, name, x, y)),
  };
}
