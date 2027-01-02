import { useCallback, useEffect, useMemo, useRef } from "react";
import { useUi, type Anchor } from "../shell/ui";
import { SETTLE_MS, useFollowLatest, type Place } from "./follow";

/** How long a saved position waits for content tall enough to reach it. */
const WAIT_MS = 4000;

/** A ref for a scrolling pane whose position is kept as `pane` and put back
 *  when it mounts — once its content (read from the hub, often after it
 *  mounts) is tall enough, and unless it has been scrolled meanwhile. With
 *  `pane` null, nothing is kept; while `paused` says so, what was kept stays
 *  (the pane shows something else for a while). */
export function useSavedScroll<T extends HTMLElement>(pane: string | null, paused?: () => boolean): (el: T | null) => void {
  const el = useRef<T | null>(null);
  const cleanup = useRef<(() => void) | null>(null);
  useEffect(() => () => cleanup.current?.(), []);
  return useCallback(
    (node: T | null) => {
      cleanup.current?.();
      cleanup.current = null;
      el.current = node;
      if (!node || pane === null) return;
      const target = useUi.getState().scroll[pane] ?? 0;
      let restoring = target > 0;
      let frame = 0;
      const started = Date.now();
      const tryRestore = () => {
        if (paused?.()) restoring = false;
        if (!restoring) return;
        if (node.scrollHeight - node.clientHeight >= target) {
          node.scrollTop = target;
          restoring = false;
        } else if (Date.now() - started > WAIT_MS) restoring = false;
        else frame = requestAnimationFrame(tryRestore);
      };
      tryRestore();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const onScroll = () => {
        // A scroll Desk didn't make ends the wait.
        if (restoring && Math.abs(node.scrollTop - target) > 1) restoring = false;
        clearTimeout(timer);
        timer = setTimeout(() => !paused?.() && useUi.getState().setScroll(pane, Math.round(node.scrollTop)), SETTLE_MS);
      };
      node.addEventListener("scroll", onScroll, { passive: true });
      cleanup.current = () => {
        cancelAnimationFrame(frame);
        clearTimeout(timer);
        node.removeEventListener("scroll", onScroll);
      };
    },
    [pane, paused],
  );
}

/** A conversation's pane that follows its newest message (see
 *  useFollowLatest), where it was read to kept as `place`. */
export function useStayPut(place: string | null, settled: boolean, live = true) {
  const kept = useMemo<Place | null>(
    () => (place ? { anchor: useUi.getState().anchors[place] ?? null, save: (a: Anchor | null) => useUi.getState().setAnchor(place, a) } : null),
    [place],
  );
  return useFollowLatest({ place: kept, settled, live });
}
