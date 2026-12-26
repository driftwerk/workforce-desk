import { useLayoutEffect, useRef, type MouseEvent, type ReactNode } from "react";
import { isMeant, stands, watch, type Stood } from "./finger";

/** What scrolls `el`. */
const scrollerOf = (el: Element): Element => {
  const over = el.parentElement;
  if (!over) return document.documentElement;
  return /auto|scroll/.test(getComputedStyle(over).overflowY) ? over : scrollerOf(over);
};

/** Answers given in one tap, to what `asks` says. One that just came, moved
 *  or was uncovered takes none until it has stood still a moment: the tap was
 *  meant for what was there before. Scrolling moves nothing. */
export function Still({ asks, className, children }: { asks: string; className: string; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const stood = useRef(new WeakMap<Element, Stood>());
  const latest = useRef(asks);
  latest.current = asks;

  const look = useRef((): void => {
    const answers = box.current!;
    const page = scrollerOf(answers);
    const end = page.scrollHeight - page.clientHeight;
    const isCovered = !!answers.closest("[inert]");
    answers.querySelectorAll("button").forEach((button) => {
      const { left, top, width, height } = button.getBoundingClientRect();
      const from = page.getBoundingClientRect().top;
      const down = button.closest(".foot") ? top : top - from + page.scrollTop;
      const at = JSON.stringify([latest.current, isCovered, ...[left, from, down, width, height].map(Math.round)]);
      const was = stood.current.get(button);
      // What grows or shrinks around a page at its end moves all of it.
      const isAtEnd = !!was && was.end !== end && page.scrollTop >= Math.min(was.end, end) - 1;
      if (was?.at === at && !isAtEnd) was.end = end;
      else stood.current.set(button, stands(at, end));
    });
  }).current;

  useLayoutEffect(look);
  useLayoutEffect(() => {
    const answers = box.current!;
    const page = scrollerOf(answers);
    const unwatch = watch(answers, (button) => {
      look();
      return stood.current.get(button);
    });
    const sizes = new ResizeObserver(look);
    const measure = () => [page, ...page.children].forEach((el) => sizes.observe(el));
    const parts = new MutationObserver(() => {
      measure();
      look();
    });
    measure();
    parts.observe(page, { childList: true });
    return () => {
      sizes.disconnect();
      parts.disconnect();
      unwatch();
    };
  }, [look]);

  const take = (e: MouseEvent): void => {
    const button = (e.target as Element).closest("button");
    if (!button) return;
    look();
    if (isMeant(e.nativeEvent, stood.current.get(button)!)) return;
    e.stopPropagation();
    e.preventDefault();
  };
  return (
    <div ref={box} className={className} onClickCapture={take}>
      {children}
    </div>
  );
}
