import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FocusEvent, type RefObject } from "react";
import { dayClock, nextLocalMidnight } from "../floor/time";
import "../styles/alarms.css";
import { Popover } from "../ui/Popover";
import { titleOf } from "./alarm";
import { dismiss, ringNow, useAlarms, type Snoozed } from "./store";

/** What is snoozed, soonest back first: `agentKey`'s alone when given,
 *  never a trial. */
export const snoozedList = (all: readonly Snoozed[], agentKey?: string): Snoozed[] =>
  all.filter(({ alarm }) => !alarm.trial && (!agentKey || alarm.agentKey === agentKey)).sort((a, b) => a.due - b.due);

/** When a snoozed alarm due at `due` rings again, said at `now`. */
export const backAt = (due: number, now: number): string => `Back ${dayClock(due, now)}`;

const useSnoozed = (agentKey?: string): Snoozed[] => {
  const all = useAlarms((s) => s.snoozed);
  return useMemo(() => snoozedList(all, agentKey), [all, agentKey]);
};

/** Now, read again as each day starts. */
const useToday = (): number => {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setTimeout(() => setNow(Date.now()), nextLocalMidnight(now).getTime() - Date.now());
    return () => clearTimeout(timer);
  }, [now]);
  return now;
};

interface KeptFocus {
  rows: RefObject<HTMLUListElement | null>;
  onFocus: (e: FocusEvent<HTMLUListElement>) => void;
  onBlur: (e: FocusEvent<HTMLUListElement>) => void;
}

/** Keeps focus in rows of `list` as they go, answered or not: on the same
 *  button of the row after the gone one, or else before it, or else
 *  `onEmptied`. Focus that left the rows first is left alone. */
const useKeptFocus = (list: readonly Snoozed[], onEmptied: () => void): KeptFocus => {
  const rows = useRef<HTMLUListElement>(null);
  const last = useRef<{ on: Element; id: string; button: number } | null>(null);
  const shown = useRef(list);
  const emptied = useRef(onEmptied);
  emptied.current = onEmptied;
  const onFocus = (e: FocusEvent<HTMLUListElement>) => {
    const on: Element = e.target;
    const row = on.closest("li");
    const id = row && shown.current[[...e.currentTarget.children].indexOf(row)]?.alarm.id;
    if (row && id) last.current = { on, id, button: [...row.querySelectorAll("button")].findIndex((b) => b === on) };
  };
  const onBlur = (e: FocusEvent<HTMLUListElement>) => {
    const on: Element = e.target;
    const moved = e.relatedTarget !== null;
    queueMicrotask(() => {
      if (last.current?.on === on && (moved || (on.isConnected && document.hasFocus()))) last.current = null;
    });
  };
  useLayoutEffect(() => {
    const was = last.current;
    const before = shown.current;
    shown.current = list;
    if (!was || was.on.isConnected) return;
    last.current = null;
    if (document.activeElement && document.activeElement !== document.body) return;
    const at = before.findIndex((s) => s.alarm.id === was.id);
    const place = [...before.slice(at + 1), ...before.slice(0, Math.max(at, 0)).reverse()]
      .map((s) => list.findIndex((x) => x.alarm.id === s.alarm.id))
      .find((i) => i >= 0);
    const next = place === undefined ? undefined : rows.current?.children[place]?.querySelectorAll("button")[was.button];
    if (next) next.focus();
    else emptied.current();
  }, [list]);
  return { rows, onFocus, onBlur };
};

/** Each of `list` and when it is back, to ring now or dismiss; whose it is
 *  too, `withAgent`. */
function SnoozedRows({ list, withAgent = false, kept }: { list: readonly Snoozed[]; withAgent?: boolean; kept: KeptFocus }) {
  const now = useToday();
  return (
    <ul ref={kept.rows} className="reminder-rows snoozed-rows" onFocus={kept.onFocus} onBlur={kept.onBlur}>
      {list.map(({ alarm, due }) => {
        const title = titleOf(alarm);
        return (
          <li key={alarm.id} className="snoozed-row">
            <span className="snoozed-what">
              <b>{title}</b>
              <span className="small faint">
                {withAgent && `${alarm.agent} · `}
                {backAt(due, now)}
              </span>
            </span>
            <button type="button" className="btn btn-sm" aria-label={`Ring “${title}” now`} onClick={() => ringNow(alarm.id)}>
              Ring now
            </button>
            <button type="button" className="btn btn-sm btn-ghost" aria-label={`Dismiss “${title}”`} onClick={() => dismiss(alarm.id)}>
              Dismiss
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** "N snoozed" in the main window's title row while anything is: it opens
 *  every snoozed reminder and job. Once nothing is, it stays while open or
 *  focused, so focus is never dropped. */
export function SnoozedPill() {
  const list = useSnoozed();
  const [from, setFrom] = useState<HTMLElement | null>(null);
  const [held, setHeld] = useState(false);
  const kept = useKeptFocus(list, () => from?.focus());
  if (!list.length && !from && !held) return null;
  return (
    <>
      <button
        type="button"
        className="chip snoozed-pill-open"
        aria-haspopup="dialog"
        aria-expanded={!!from}
        title="See what is snoozed, to ring it now or dismiss it"
        onFocus={() => setHeld(true)}
        onBlur={() => document.hasFocus() && setHeld(false)}
        onClick={(e) => {
          const el = e.currentTarget;
          setFrom((open) => (open ? null : el));
        }}
      >
        {list.length ? `${list.length} snoozed` : "Snoozed"}
      </button>
      {from && (
        <Popover label="Snoozed" from={from} className="snoozed-pop" onClose={() => setFrom(null)}>
          {list.length ? <SnoozedRows list={list} withAgent kept={kept} /> : <p className="small faint snoozed-none">Nothing is snoozed now.</p>}
        </Popover>
      )}
    </>
  );
}

/** Agent `agentKey`'s snoozed reminders and jobs, while it has any; focus
 *  goes to `onEmptied` once the last one it held goes. */
export function AgentSnoozed({ agentKey, onEmptied }: { agentKey: string; onEmptied: () => void }) {
  const list = useSnoozed(agentKey);
  const kept = useKeptFocus(list, onEmptied);
  if (!list.length) return null;
  return (
    <div className="set-group alarm-wide reminder-list">
      <span className="set-label">Snoozed</span>
      <SnoozedRows list={list} kept={kept} />
    </div>
  );
}
