import type { PointerEvent } from "react";
import { calColour } from "./colour";
import { longDayName, monthCells, dayNumber, type Day } from "./layout";
import { dragBy, eventLabel, type GridProps } from "./WeekGrid";

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
/** Where a day clicked in the month starts its new event. */
export const MONTH_NEW_AT = 9 * 60;

type MonthProps = Pick<GridProps, "occurrences" | "calendars" | "zone" | "today" | "picked" | "onEvent" | "onSlot" | "movable" | "grab" | "nudge" | "dragging" | "isClick"> & {
  anchor: Day;
  onDay: (day: Day) => void;
};

/** The month: whole weeks, each day with up to four events and how many
 *  more; a day's number starts an event on it, "+n more" opens the day.
 *  An event you can change is dragged to another day, or stepped there
 *  with Alt and the arrows. */
export function MonthGrid(props: MonthProps) {
  const { anchor, occurrences, calendars, zone, today, picked, onEvent, onSlot, onDay, dragging, isClick } = props;
  const cells = monthCells(occurrences, anchor, zone);
  const scale = (e: PointerEvent<HTMLElement>) => {
    const cell = e.currentTarget.closest(".cal-month-cell")?.getBoundingClientRect();
    return { dayPx: cell?.width ?? 0, weekPx: cell?.height ?? 0 };
  };
  return (
    <div className="cal-month">
      <div className="cal-month-dows" aria-hidden="true">
        {WEEKDAYS.map((d) => (
          <span key={d}>{d}</span>
        ))}
      </div>
      <div className="cal-month-grid" style={{ gridTemplateRows: `repeat(${cells.length / 7}, minmax(0, 1fr))` }}>
        {cells.map((c) => (
          <div key={c.day} className="cal-month-cell" data-outside={!c.inMonth || undefined}>
            <button
              type="button"
              className="cal-month-num"
              data-today={c.day === today || undefined}
              aria-label={`Add an event on ${longDayName(c.day)}`}
              onClick={(e) => onSlot(c.day, MONTH_NEW_AT, e.currentTarget)}
            >
              {dayNumber(c.day)}
            </button>
            {c.items.map((o) => (
              <button
                key={o.key}
                type="button"
                className="cal-chip"
                style={calColour(calendars.get(o.calendar)?.colour)}
                aria-pressed={picked === o.key}
                aria-label={eventLabel(o, c.day, zone, calendars.get(o.calendar))}
                data-dragging={dragging === o.key || undefined}
                {...dragBy(props, o, scale, "weeks")}
                onClick={(e) => isClick() && onEvent(o, e.currentTarget)}
              >
                <span className="cal-dot" aria-hidden="true" />
                {o.title}
              </button>
            ))}
            {c.more > 0 && (
              <button type="button" className="link tiny cal-more" onClick={() => onDay(c.day)}>
                +{c.more} more
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
