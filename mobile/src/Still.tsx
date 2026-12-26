import { useLayoutEffect, useRef, type MouseEvent, type ReactNode } from "react";

/** How long a button has to have stood still to take a tap: longer than the
 *  second tap of two comes after the first. */
const STILL_MS = 600;

interface Stood {
  /** What it asked, and where it was. */
  at: string;
  /** How far its page could scroll. */
  end: number;
  since: number;
}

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
    const [answers, now] = [box.current!, performance.now()];
    const page = scrollerOf(answers);
    const end = page.scrollHeight - page.clientHeight;
    const isCovered = !!answers.closest("[inert]");
    answers.querySelectorAll("button").forEach((button) => {
      const { left, top, width, height } = button.getBoundingClientRect();
      const down = button.closest(".foot") ? top : top - page.getBoundingClientRect().top + page.scrollTop;
      const at = JSON.stringify([latest.current, isCovered, ...[left, down, width, height].map(Math.round)]);
      const was = stood.current.get(button);
      // What grows or shrinks around a page at its end moves all of it.
      const isAtEnd = !!was && was.end !== end && page.scrollTop >= Math.min(was.end, end) - 1;
      const isStill = !!was && was.at === at && !isAtEnd;
      stood.current.set(button, { at, end, since: isStill ? was.since : now });
    });
  }).current;

  useLayoutEffect(look);
  useLayoutEffect(() => {
    const page = scrollerOf(box.current!);
    const sizes = new ResizeObserver(look);
    const watch = () => [page, ...page.children].forEach((el) => sizes.observe(el));
    const parts = new MutationObserver(() => {
      watch();
      look();
    });
    watch();
    parts.observe(page, { childList: true });
    return () => {
      sizes.disconnect();
      parts.disconnect();
    };
  }, [look]);

  const take = (e: MouseEvent): void => {
    const button = (e.target as Element).closest("button");
    if (!button) return;
    look();
    // A tap that waited for a busy page was made when the finger was there.
    if (Math.min(e.timeStamp, performance.now()) - stood.current.get(button)!.since >= STILL_MS) return;
    e.stopPropagation();
    e.preventDefault();
  };
  return (
    <div ref={box} className={className} onClickCapture={take}>
      {children}
    </div>
  );
}
