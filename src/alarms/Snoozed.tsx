import { useEffect, useMemo, useState, type MouseEvent } from "react";
import { dayClock, nextLocalMidnight } from "../floor/time";
import "../styles/alarms.css";
import { Popover } from "../ui/Popover";
import { titleOf } from "./alarm";
import { dismiss, ringNow, useAlarms, type Snoozed } from "./store";

/** What is snoozed, soonest back first: `agentKey`'s alone when given,
 *  never a trial. */
export const snoozedOf = (all: readonly Snoozed[], agentKey?: string): Snoozed[] =>
  all.filter(({ alarm }) => !alarm.trial && (!agentKey || alarm.agentKey === agentKey)).sort((a, b) => a.due - b.due);

/** When a snoozed alarm due at `due` rings again, said at `now`. */
export const backAt = (due: number, now: number): string => `Back ${dayClock(due, now)}`;

/** What is snoozed in this Desk, as `snoozedOf` lists it. */
export const useSnoozed = (agentKey?: string): Snoozed[] => {
  const all = useAlarms((s) => s.snoozed);
  return useMemo(() => snoozedOf(all, agentKey), [all, agentKey]);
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

/** Answers a row's alarm with `act`, focus going to the same button on the
 *  row after it, or before it, or else to `onEmptied`. */
const answer = (act: typeof ringNow, id: string, onEmptied: () => void) => (e: MouseEvent<HTMLButtonElement>) => {
  const button = e.currentTarget;
  const row = button.closest("li");
  const index = row ? [...row.querySelectorAll("button")].indexOf(button) : -1;
  const next = row && (row.nextElementSibling ?? row.previousElementSibling)?.querySelectorAll("button")[index];
  act(id);
  if (next) next.focus();
  else onEmptied();
};

/** Each of `list` and when it is back, to ring now or dismiss; whose it is
 *  too, `withAgent`. */
export function SnoozedRows({ list, withAgent = false, onEmptied }: { list: readonly Snoozed[]; withAgent?: boolean; onEmptied: () => void }) {
  const now = useToday();
  return (
    <ul className="reminder-rows snoozed-rows">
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
            <button type="button" className="btn btn-sm" aria-label={`Ring “${title}” now`} onClick={answer(ringNow, alarm.id, onEmptied)}>
              Ring now
            </button>
            <button type="button" className="btn btn-sm btn-ghost" aria-label={`Dismiss “${title}”`} onClick={answer(dismiss, alarm.id, onEmptied)}>
              Dismiss
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** "N snoozed" in the main window's title row while anything is, or while
 *  it is open: it opens every snoozed reminder and job. */
export function SnoozedPill() {
  const list = useSnoozed();
  const [from, setFrom] = useState<HTMLElement | null>(null);
  if (!list.length && !from) return null;
  return (
    <>
      <button
        type="button"
        className="chip snoozed-pill-open"
        aria-haspopup="dialog"
        aria-expanded={!!from}
        title="See what is snoozed, to ring it now or dismiss it"
        onClick={(e) => {
          const el = e.currentTarget;
          setFrom((open) => (open ? null : el));
        }}
      >
        {list.length ? `${list.length} snoozed` : "Snoozed"}
      </button>
      {from && (
        <Popover label="Snoozed" from={from} className="snoozed-pop" onClose={() => setFrom(null)}>
          {list.length ? <SnoozedRows list={list} withAgent onEmptied={() => from.focus()} /> : <p className="small faint snoozed-none">Nothing is snoozed now.</p>}
        </Popover>
      )}
    </>
  );
}

/** Agent `agentKey`'s snoozed reminders and jobs, while it has any; focus
 *  goes to `onEmptied` once the last is answered. */
export function AgentSnoozed({ agentKey, onEmptied }: { agentKey: string; onEmptied: () => void }) {
  const list = useSnoozed(agentKey);
  if (!list.length) return null;
  return (
    <div className="set-group alarm-wide reminder-list">
      <span className="set-label">Snoozed</span>
      <SnoozedRows list={list} onEmptied={onEmptied} />
    </div>
  );
}
