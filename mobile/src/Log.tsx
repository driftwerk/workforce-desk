import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { dayName } from "../../src/floor/time";
import { useFollowLatest } from "../../src/restore/follow";

/** A conversation that opens at its end and follows it as more is said
 *  while the person is there (see useFollowLatest), and goes back to it
 *  whenever they write. */
export function Log({
  label,
  quiet = false,
  own,
  onEnd,
  children,
}: {
  label: string;
  /** Whether VoiceOver isn't to read out what comes by itself. */
  quiet?: boolean;
  /** The last thing the person wrote that isn't in it yet: a new one is
   *  followed. */
  own?: string;
  /** Whether its end is in view, each time that changes. */
  onEnd?: (inView: boolean) => void;
  children: ReactNode;
}) {
  const { pane, list, keep, toLatest, away } = useFollowLatest({ fields: true });
  const owns = useRef(new Set([own]));
  useLayoutEffect(() => {
    if (own === undefined || owns.current.has(own)) return keep();
    owns.current.add(own);
    toLatest();
  });
  const told = useRef(!away);
  useEffect(() => {
    if (told.current === !away) return;
    told.current = !away;
    onEnd?.(!away);
  }, [away, onEnd]);
  return (
    <div ref={pane} className="talk" role="log" aria-live={quiet ? "off" : undefined} aria-label={label} tabIndex={0}>
      <div ref={list} className="talk-list">
        {children}
      </div>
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
