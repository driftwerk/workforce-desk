import { useCallback, useSyncExternalStore, type RefObject } from "react";

const DIALOG = '[aria-modal="true"], .sheet-backdrop';
const FIELD = 'input:not([type="checkbox"]):not([type="radio"]), textarea, select, [contenteditable]:not([contenteditable="false"])';

/** Whether the person is in another dialog, or a field, outside `mine`: what
 *  would come up by itself waits until they aren't. Watched only while
 *  `asking`. */
export function useBusyElsewhere(mine: RefObject<HTMLElement | null>, asking: boolean): boolean {
  const follow = useCallback(
    (changed: () => void) => {
      if (!asking) return () => undefined;
      const watch = new MutationObserver(changed);
      watch.observe(document.body, { childList: true, subtree: true });
      // Between two fields, neither has the keyboard for a moment.
      let moved: ReturnType<typeof setTimeout>;
      const left = () => {
        clearTimeout(moved);
        moved = setTimeout(changed);
      };
      document.addEventListener("focusin", changed);
      document.addEventListener("focusout", left);
      return () => {
        watch.disconnect();
        clearTimeout(moved);
        document.removeEventListener("focusin", changed);
        document.removeEventListener("focusout", left);
      };
    },
    [asking],
  );
  const busy = () => {
    if (!asking) return false;
    const elsewhere = (el: Element) => !mine.current?.contains(el);
    const at = document.activeElement;
    return [...document.querySelectorAll(DIALOG)].some(elsewhere) || (!!at?.matches(FIELD) && elsewhere(at));
  };
  return useSyncExternalStore(follow, busy);
}
