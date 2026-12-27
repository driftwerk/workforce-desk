import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type FocusEvent, type MouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";

const MARGIN = 8;
const GAP = 4;
/** How long a pointer rests on something before its tip shows. */
export const TIP_DELAY_MS = 350;

/** What the element a tip is about takes: its description, and the hover
 *  and focus that show the tip. */
export interface TipAnchor {
  "aria-describedby": string | undefined;
  onMouseEnter: (e: MouseEvent<HTMLElement>) => void;
  onMouseLeave: () => void;
  onFocus: (e: FocusEvent<HTMLElement>) => void;
  onBlur: () => void;
}

/** A tip for one element: `text` in a small popup by it, over everything
 *  and kept on screen, shown a moment after the pointer rests on it and at
 *  once on keyboard focus, gone as either leaves, on Escape, or as the page
 *  scrolls; while hidden, still its description to assistive tech where it
 *  says more than the element `shows`. Spread `anchor` on the element and
 *  render `tip` inside it. */
export function useTip(text: string, shows = ""): { anchor: TipAnchor; tip: ReactNode } {
  const id = useId();
  const [at, setAt] = useState<DOMRect | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hide = useCallback(() => {
    clearTimeout(timer.current);
    setAt(null);
  }, []);
  const show = useCallback((el: HTMLElement, delay: number) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setAt(el.getBoundingClientRect()), delay);
  }, []);
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (!at) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      hide();
    };
    window.addEventListener("keydown", key, true);
    window.addEventListener("scroll", hide, true);
    return () => {
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("scroll", hide, true);
    };
  }, [at, hide]);
  const describes = !!at || text !== shows;
  const anchor: TipAnchor = {
    "aria-describedby": describes ? id : undefined,
    onMouseEnter: (e) => show(e.currentTarget, TIP_DELAY_MS),
    onMouseLeave: hide,
    onFocus: (e) => {
      if (e.currentTarget.matches(":focus-visible")) show(e.currentTarget, 0);
    },
    onBlur: hide,
  };
  return {
    anchor,
    tip: at ? (
      <TipBox id={id} at={at} text={text} />
    ) : (
      describes && (
        <span id={id} className="sr-only">
          {text}
        </span>
      )
    ),
  };
}

function TipBox({ id, at, text }: { id: string; at: DOMRect; text: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const box = ref.current?.getBoundingClientRect();
    if (!box) return;
    const left = Math.max(MARGIN, Math.min(at.left, window.innerWidth - box.width - MARGIN));
    const below = at.bottom + GAP;
    const top = below + box.height + MARGIN <= window.innerHeight ? below : Math.max(MARGIN, at.top - GAP - box.height);
    setPos({ left, top });
  }, [at, text]);
  return createPortal(
    <div ref={ref} id={id} role="tooltip" className="tip" style={pos ?? { left: at.left, top: at.bottom + GAP, visibility: "hidden" }}>
      {text}
    </div>,
    document.body,
  );
}
