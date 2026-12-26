import { useLayoutEffect, useRef, type MouseEvent, type PointerEvent, type ReactNode } from "react";

/** How long a button has to have stood still to take a tap, longer than the
 *  second tap of two comes after the first: counted in beats of the page, as
 *  none passes while it's frozen and the taps made meanwhile wait. */
const STILL_BEATS = 12;
const BEAT_MS = 50;

interface Stood {
  /** What it asked, and where it was. */
  at: string;
  /** How far its page could scroll. */
  end: number;
  /** The beat it was first there at. */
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
  /** The button a finger came down on, and what it was then: nothing it
   *  takes, when it hadn't stood still. */
  const pressed = useRef<{ button: Element; at: string | null } | null>(null);
  const beats = useRef({ now: 0, timer: 0 });
  const latest = useRef(asks);
  latest.current = asks;

  const look = useRef((): void => {
    const [answers, beat] = [box.current!, beats.current];
    const page = scrollerOf(answers);
    const end = page.scrollHeight - page.clientHeight;
    const isCovered = !!answers.closest("[inert]");
    const moved = [...answers.querySelectorAll("button")].filter((button) => {
      const { left, top, width, height } = button.getBoundingClientRect();
      const from = page.getBoundingClientRect().top;
      const down = button.closest(".foot") ? top : top - from + page.scrollTop;
      const at = JSON.stringify([latest.current, isCovered, ...[left, from, down, width, height].map(Math.round)]);
      const was = stood.current.get(button);
      // What grows or shrinks around a page at its end moves all of it.
      const isAtEnd = !!was && was.end !== end && page.scrollTop >= Math.min(was.end, end) - 1;
      const isStill = !!was && was.at === at && !isAtEnd;
      stood.current.set(button, { at, end, since: isStill ? was.since : beat.now });
      return !isStill;
    });
    if (moved.length === 0) return;
    const until = beat.now + STILL_BEATS;
    clearInterval(beat.timer);
    beat.timer = window.setInterval(() => ++beat.now >= until && clearInterval(beat.timer), BEAT_MS);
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
      clearInterval(beats.current.timer);
      stood.current = new WeakMap();
    };
  }, [look]);

  /** What `button` is; null while it hasn't stood still. */
  const stillAt = (button: Element): string | null => {
    look();
    const { at, since } = stood.current.get(button)!;
    return beats.current.now - since >= STILL_BEATS ? at : null;
  };
  const press = (e: PointerEvent): void => {
    const button = (e.target as Element).closest("button");
    pressed.current = button && { button, at: stillAt(button) };
  };
  const take = (e: MouseEvent): void => {
    const button = (e.target as Element).closest("button");
    if (!button) return;
    const at = stillAt(button);
    // VoiceOver and a keyboard press with no finger.
    const down = pressed.current?.button === button ? pressed.current.at : at;
    pressed.current = null;
    if (at !== null && at === down) return;
    e.stopPropagation();
    e.preventDefault();
  };
  return (
    <div ref={box} className={className} onPointerDownCapture={press} onPointerCancelCapture={() => (pressed.current = null)} onClickCapture={take}>
      {children}
    </div>
  );
}
