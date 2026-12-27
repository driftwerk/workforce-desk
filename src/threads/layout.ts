import { useSyncExternalStore } from "react";
import { GUTTER, HANDLE, MAIN_MIN as COLUMNS_MAIN_MIN, MIN_WIDTH } from "../panels/layout";
import { refKey, type ThreadRef } from "./list";

// Where the Threads view sits between Desk's sidebar and main: folded to a
// slim bar, or open as a list beside main and the columns on its right
// while there's room for them, else in their place. The thread open is one
// of those columns, on the far right.

export const LIST_MAX = 440;
export const LIST_MIN = 340;
/** The least main is narrowed to beside the list. */
export const MAIN_MIN = 360;
/** Below this window width, the view takes main's place while open. */
export const NARROW_PX = 1100;

export type ThreadsLayout =
  | { kind: "closed" }
  /** The list beside main and its columns. */
  | { kind: "beside"; list: number }
  /** The list in the place of main and its columns. */
  | { kind: "alone" };

const clamp = (px: number): number => Math.max(LIST_MIN, Math.min(LIST_MAX, px));

/** The least the stage takes beside the view: main alone, or main with
 *  `columns` open on the right, each at its least width. */
export const stageMin = (columns: number): number => (columns ? COLUMNS_MAIN_MIN + columns * (MIN_WIDTH + HANDLE) + GUTTER : MAIN_MIN);

/** Whether one column open on the stage would leave main less than its
 *  least, in a `window` px wide window whose sidebar takes `side`: a thread
 *  opening there fills the stage instead. */
export const crowded = (window: number, side: number): boolean => window - side < stageMin(1);

/** The view's layout in a `window` px wide window whose sidebar takes
 *  `side`, with `columns` open on the stage's right: the list at its
 *  narrowest beside them, so they keep what room there is. */
export const layoutOf = ({ open, window, side, columns = 0 }: { open: boolean; window: number; side: number; columns?: number }): ThreadsLayout => {
  if (!open) return { kind: "closed" };
  const room = window - side - stageMin(columns);
  return window >= NARROW_PX && room >= LIST_MIN ? { kind: "beside", list: columns ? LIST_MIN : clamp(room) } : { kind: "alone" };
};

/** What's open in the columns on the stage's right, a name each, from the
 *  ids of what the person opened, whether or not it shows yet: one whose
 *  agent or room is still loading, or a side thread the view stands in for,
 *  keeps its name. */
export const columnsOpen = (open: {
  thread: ThreadRef | null;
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
    open.thread && `thread:${refKey(open.thread)}`,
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
export const coversMain = (l: ThreadsLayout): boolean => l.kind === "alone";

const follow = (changed: () => void): (() => void) => {
  window.addEventListener("resize", changed);
  return () => window.removeEventListener("resize", changed);
};

/** The window's width, as it resizes. */
export const useWindowWidth = (): number => useSyncExternalStore(follow, () => window.innerWidth);
