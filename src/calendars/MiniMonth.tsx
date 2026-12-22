import { useState } from "react";
import { addMonths, dayNumber, daysShown, firstOfMonth, longDayName, monthName, type Day } from "./layout";

const INITIALS = ["M", "T", "W", "T", "F", "S", "S"];

export function Chevron({ back }: { back: boolean }) {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <path d={back ? "M15 18l-6-6 6-6" : "M9 18l6-6-6-6"} />
    </svg>
  );
}

/** The aside's month: today, and the days shown, marked; a day picked goes
 *  there. It follows the days shown until its own arrows move it. */
export function MiniMonth({ anchor, today, shown, onPick }: { anchor: Day; today: Day; shown: readonly Day[]; onPick: (day: Day) => void }) {
  const [moved, setMoved] = useState<{ from: Day; month: Day } | null>(null);
  const month = moved && moved.from === firstOfMonth(anchor) ? moved.month : firstOfMonth(anchor);
  const move = (by: -1 | 1) => setMoved({ from: firstOfMonth(anchor), month: addMonths(month, by) });
  const name = monthName(month);
  return (
    <section className="cal-mini" aria-label={name}>
      <div className="cal-mini-head">
        <b>{name}</b>
        <button type="button" className="icon-btn-sm" aria-label="Previous month" onClick={() => move(-1)}>
          <Chevron back />
        </button>
        <button type="button" className="icon-btn-sm" aria-label="Next month" onClick={() => move(1)}>
          <Chevron back={false} />
        </button>
      </div>
      <div className="cal-mini-grid" aria-hidden="true">
        {INITIALS.map((d, i) => (
          <span key={i} className="cal-mini-dow">
            {d}
          </span>
        ))}
      </div>
      <div className="cal-mini-grid">
        {daysShown("month", month).map((day) => (
          <button
            key={day}
            type="button"
            className="cal-mini-day"
            data-today={day === today || undefined}
            data-shown={shown.includes(day) || undefined}
            data-outside={day.slice(0, 7) !== month.slice(0, 7) || undefined}
            aria-label={longDayName(day)}
            aria-current={day === today ? "date" : undefined}
            onClick={() => onPick(day)}
          >
            {dayNumber(day)}
          </button>
        ))}
      </div>
    </section>
  );
}
