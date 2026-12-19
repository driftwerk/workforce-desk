import { useSyncExternalStore } from "react";

/** The window width below which a boss's Work list folds into the app
 *  sidebar (DW-927, §9.5). */
export const NARROW_WINDOW_PX = 980;

const QUERY = `(max-width: ${NARROW_WINDOW_PX - 0.02}px)`;
let asked: { of: typeof matchMedia; list: MediaQueryList } | null = null;

/** The one list for QUERY, asked of the window's matchMedia once. */
const media = (): MediaQueryList | null => {
  if (typeof matchMedia !== "function") return null;
  if (asked?.of !== matchMedia) asked = { of: matchMedia, list: matchMedia(QUERY) };
  return asked.list;
};

const follow = (changed: () => void): (() => void) => {
  const m = media();
  m?.addEventListener?.("change", changed);
  return () => m?.removeEventListener?.("change", changed);
};

/** Whether the window is under NARROW_WINDOW_PX wide, as it resizes; where
 *  it can't be asked, it is taken as wide. */
export const useNarrowWindow = (): boolean => useSyncExternalStore(follow, () => !!media()?.matches);
