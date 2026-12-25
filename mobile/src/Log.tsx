import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { dayName } from "../../src/floor/time";

/** How near its end a conversation still counts as read to the end. */
const NEAR_PX = 80;

/** The field in `log` the person is filling in, if any. */
const fieldIn = (log: HTMLElement): Element | null => {
  const at = document.activeElement;
  return at && log.contains(at) && at.matches(":is(input, select, textarea):enabled") ? at : null;
};

/** A conversation that opens at its end and stays there as more is said,
 *  unless the person has scrolled back or fills in a form: then what they
 *  read stays put, also as earlier messages come in above it. */
export function Log({
  label,
  first,
  own,
  onEnd,
  children,
}: {
  label: string;
  first: string | undefined;
  /** The last thing the person wrote that isn't in it yet: a new one is
   *  followed. */
  own?: string;
  /** Whether its end is in view, each time that changes. */
  onEnd?: (inView: boolean) => void;
  children: ReactNode;
}) {
  const log = useRef<HTMLDivElement>(null);
  const seen = useRef({ atEnd: true, height: 0, first, owns: new Set([own]) });
  useLayoutEffect(() => {
    const el = log.current!;
    const was = seen.current;
    const written = own !== undefined && !was.owns.has(own);
    const atEnd = was.atEnd || written;
    if (atEnd && (written || !fieldIn(el))) el.scrollTop = el.scrollHeight;
    else if (first !== was.first) el.scrollTop += el.scrollHeight - was.height;
    if (atEnd !== was.atEnd) onEnd?.(atEnd);
    seen.current = { atEnd, height: el.scrollHeight, first, owns: was.owns.add(own) };
  });
  useEffect(() => {
    const el = log.current!;
    const follow = () => {
      if (seen.current.atEnd && !fieldIn(el)) el.scrollTop = el.scrollHeight;
    };
    const resized = new ResizeObserver(() => {
      follow();
      fieldIn(el)?.scrollIntoView({ block: "nearest" });
    });
    resized.observe(el);
    // What a message holds may change without the conversation doing so.
    const changed = new MutationObserver(() => {
      follow();
      seen.current.height = el.scrollHeight;
    });
    changed.observe(el, { childList: true, characterData: true, subtree: true });
    return () => {
      resized.disconnect();
      changed.disconnect();
    };
  }, []);
  return (
    <div
      ref={log}
      className="talk"
      role="log"
      aria-label={label}
      tabIndex={0}
      onScroll={({ currentTarget: el }) => {
        const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_PX;
        if (atEnd !== seen.current.atEnd) onEnd?.(atEnd);
        seen.current.atEnd = atEnd;
      }}
    >
      {children}
    </div>
  );
}

/** The day to show over each message: over the first one of it, going by
 *  those whose time is known. */
export const daysOver = (messages: readonly { at: string | null }[]): (string | null)[] => {
  let last: string | null = null;
  return messages.map(({ at }) => {
    const day = (at && dayName(at)) || null;
    if (day === null || day === last) return null;
    last = day;
    return day;
  });
};

export const Day = ({ day }: { day: string | null }) => (day ? <p className="day">{day}</p> : null);
