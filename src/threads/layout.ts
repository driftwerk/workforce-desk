import { useSyncExternalStore } from "react";

// Where the Threads view sits between Desk's sidebar and main: folded to a
// slim bar, or open as a list with the thread picked beside it, main
// narrowed beside both while there's room for it, else covered.

/** The slim bar the closed view folds to. */
export const BAR_PX = 64;
export const LIST_MAX = 440;
export const LIST_MIN = 340;
/** The open thread's width while main shows beside it. */
export const PANE_PX = 400;
/** The least main is narrowed to before the open thread takes its place. */
export const MAIN_MIN = 360;
/** Below this window width, the view takes main's place while open. */
export const NARROW_PX = 1100;

export type ThreadsLayout =
  | { kind: "closed" }
  /** The list (and the open thread) beside main. */
  | { kind: "beside"; list: number; pane: boolean }
  /** The list, and the open thread in main's place. */
  | { kind: "over"; list: number }
  /** One column in main's place: the open thread, else the list. */
  | { kind: "alone"; pane: boolean };

const clamp = (px: number): number => Math.max(LIST_MIN, Math.min(LIST_MAX, px));

/** The view's layout in a `window` px wide window whose sidebar takes `side`. */
export const layoutOf = ({ open, picked, window, side }: { open: boolean; picked: boolean; window: number; side: number }): ThreadsLayout => {
  if (!open) return { kind: "closed" };
  if (window < NARROW_PX) return { kind: "alone", pane: picked };
  const space = window - side;
  if (!picked) return { kind: "beside", list: clamp(space - MAIN_MIN), pane: false };
  if (space >= LIST_MIN + PANE_PX + MAIN_MIN) return { kind: "beside", list: clamp(space - PANE_PX - MAIN_MIN), pane: true };
  return { kind: "over", list: clamp(space - MAIN_MIN) };
};

/** Whether main is out of sight behind the view. */
export const coversMain = (l: ThreadsLayout): boolean => l.kind === "over" || l.kind === "alone";

const follow = (changed: () => void): (() => void) => {
  window.addEventListener("resize", changed);
  return () => window.removeEventListener("resize", changed);
};

/** The window's width, as it resizes. */
export const useWindowWidth = (): number => useSyncExternalStore(follow, () => window.innerWidth);
