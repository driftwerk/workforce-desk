import { useSyncExternalStore } from "react";

/** The window width below which a boss's Work list folds into the app
 *  sidebar (DW-927, §9.5). */
export const NARROW_WINDOW_PX = 980;

const QUERY = `(max-width: ${NARROW_WINDOW_PX - 0.02}px)`;
const media = (): MediaQueryList | null => (typeof matchMedia === "function" ? matchMedia(QUERY) : null);

const follow = (changed: () => void): (() => void) => {
  const m = media();
  m?.addEventListener?.("change", changed);
  return () => m?.removeEventListener?.("change", changed);
};

/** Whether the window is under NARROW_WINDOW_PX wide, as it resizes; where
 *  it can't be asked, it is taken as wide. */
export const useNarrowWindow = (): boolean => useSyncExternalStore(follow, () => !!media()?.matches);
