import { useEffect, useRef, type RefObject } from "react";

/** Gives `ref` the keyboard once `open` ends, when what had it went with
 *  what was open. */
export function useFocusAfter(open: boolean, ref: RefObject<HTMLElement | null>): void {
  const was = useRef(open);
  useEffect(() => {
    if (was.current && !open && document.activeElement === document.body) ref.current?.focus();
    was.current = open;
  }, [open, ref]);
}
