import { useSyncExternalStore } from "react";
import { GUTTER, HANDLE, MAIN_MIN as COLUMNS_MAIN_MIN, MIN_WIDTH } from "../panels/layout";

// Where the Threads view sits between Desk's sidebar and main: folded to a
// slim bar, or open as a list with the thread picked beside it, main
// narrowed beside both while there's room for it, else covered.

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

/** The least the stage takes beside the view: main alone, or main with
 *  `columns` open on the right, each at its least width. */
export const stageMin = (columns: number): number => (columns ? COLUMNS_MAIN_MIN + columns * (MIN_WIDTH + HANDLE) + GUTTER : MAIN_MIN);

/** The view's layout in a `window` px wide window whose sidebar takes
 *  `side`, with `columns` open on the stage's right. */
export const layoutOf = ({ open, picked, window, side, columns = 0 }: { open: boolean; picked: boolean; window: number; side: number; columns?: number }): ThreadsLayout => {
  if (!open) return { kind: "closed" };
  if (window < NARROW_PX) return { kind: "alone", pane: picked };
  const space = window - side;
  const stage = stageMin(columns);
  if (!picked) return space - stage >= LIST_MIN ? { kind: "beside", list: clamp(space - stage), pane: false } : { kind: "alone", pane: false };
  if (space >= LIST_MIN + PANE_PX + stage) return { kind: "beside", list: clamp(space - PANE_PX - stage), pane: true };
  return space - MAIN_MIN >= LIST_MIN ? { kind: "over", list: clamp(space - MAIN_MIN) } : { kind: "alone", pane: true };
};

/** What's open in the columns on the stage's right, a name each, from the
 *  ids of what the person opened, whether or not it shows yet: one whose
 *  agent or room is still loading, or a side thread the view stands in for,
 *  keeps its name. */
export const columnsOpen = (open: {
  roomThread: { room: string; thread: string } | null;
  dmThread: { agent: string; parent: string } | null;
  agent: string | null;
  search: boolean;
  ledger: boolean;
  ticket: string | null;
  talk: { hubId: string; id: string } | null;
  session: string | null;
}): string[] =>
  [
    open.roomThread && `thread:room:${open.roomThread.room}/${open.roomThread.thread}`,
    open.dmThread && `thread:dm:${open.dmThread.agent}#${open.dmThread.parent}`,
    open.agent && `agent:${open.agent}`,
    open.search && "search",
    open.ledger && "ledger",
    open.ticket && `ticket:${open.ticket}`,
    open.talk && `talk:${open.talk.hubId}/${open.talk.id}`,
    open.session && `session:${open.session}`,
  ].filter((c): c is string => !!c);

/** Whether main is out of sight behind the view. */
export const coversMain = (l: ThreadsLayout): boolean => l.kind === "over" || l.kind === "alone";

const follow = (changed: () => void): (() => void) => {
  window.addEventListener("resize", changed);
  return () => window.removeEventListener("resize", changed);
};

/** The window's width, as it resizes. */
export const useWindowWidth = (): number => useSyncExternalStore(follow, () => window.innerWidth);
