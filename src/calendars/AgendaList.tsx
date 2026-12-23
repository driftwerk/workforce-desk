import { calColour } from "./colour";
import { agendaDays, longDayName, timesOn } from "./layout";
import type { GridProps } from "./WeekGrid";

/** The agenda: each day that holds something, its all-day events first. */
export function AgendaList({ days, occurrences, calendars, zone, picked, onEvent }: Pick<GridProps, "days" | "occurrences" | "calendars" | "zone" | "picked" | "onEvent">) {
  const list = agendaDays(occurrences, days, zone);
  if (!list.length) return <p className="muted cal-agenda-empty">Nothing on these days.</p>;
  return (
    <div className="cal-agenda">
      {list.map(({ day, items }) => {
        const name = longDayName(day);
        return (
          <section key={day} className="cal-agenda-day" aria-label={name}>
            <b className="cal-agenda-head">{name}</b>
            {items.map((o) => {
              const calendar = calendars.get(o.calendar);
              return (
                <button key={o.key} type="button" className="cal-agenda-row" style={calColour(calendar?.colour)} aria-pressed={picked === o.key} onClick={(e) => onEvent(o, e.currentTarget)}>
                  <span className="cal-agenda-time">{timesOn(o.when, day, zone)}</span>
                  <span className="cal-dot" aria-hidden="true" />
                  <span className="cal-agenda-title">{o.title}</span>
                  <span className="cal-agenda-cal">{calendar?.name}</span>
                </button>
              );
            })}
          </section>
        );
      })}
    </div>
  );
}
