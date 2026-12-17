import { useMemo, useState } from "react";
import "../styles/alarms.css";
import { Popover } from "../ui/Popover";
import { clock, titleOf } from "./alarm";
import { dismiss, ringNow, useAlarms, type Snoozed } from "./store";

/** What is snoozed, soonest back first: `agentKey`'s alone when given,
 *  never a trial. */
export const snoozedOf = (all: readonly Snoozed[], agentKey?: string): Snoozed[] =>
  all.filter(({ alarm }) => !alarm.trial && (!agentKey || alarm.agentKey === agentKey)).toSorted((a, b) => a.due - b.due);

const dayOf = (ms: number): number => new Date(ms).setHours(0, 0, 0, 0);

/** When a snoozed alarm due at `due` rings again, said at `now`. */
export const backAt = (due: number, now: number): string => {
  const days = Math.round((dayOf(due) - dayOf(now)) / 86_400_000);
  const day = days <= 0 ? "" : days === 1 ? "tomorrow " : `${new Date(due).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })} `;
  return `Back ${day}at ${clock(due)}`;
};

/** What is snoozed in this Desk, as `snoozedOf` lists it. */
export const useSnoozed = (agentKey?: string): Snoozed[] => {
  const all = useAlarms((s) => s.snoozed);
  return useMemo(() => snoozedOf(all, agentKey), [all, agentKey]);
};

/** Each of `list` and when it is back, to ring now or dismiss; whose it is
 *  too, `withAgent`. */
export function SnoozedRows({ list, withAgent = false }: { list: readonly Snoozed[]; withAgent?: boolean }) {
  const now = Date.now();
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

function Pill({ list }: { list: readonly Snoozed[] }) {
  const [from, setFrom] = useState<HTMLElement | null>(null);
  return (
    <div className="snoozed-pill">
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
        {list.length} snoozed
      </button>
      {from && (
        <Popover label="Snoozed reminders" from={from} className="snoozed-pop" onClose={() => setFrom(null)}>
          <SnoozedRows list={list} withAgent />
        </Popover>
      )}
    </div>
  );
}

/** "N snoozed" in the main window's title row while anything is: it opens
 *  every snoozed reminder and job. */
export function SnoozedPill() {
  const list = useSnoozed();
  return list.length ? <Pill list={list} /> : null;
}
