import { useLayoutEffect, useRef, type PointerEvent } from "react";
import type { Calendar, Occurrence, Slot } from "./api";
import { calColour } from "./colour";
import { keyedBy, type Grab, type Nudge, type Rows, type Scale } from "./drag";
import { clock, columns, DAY_MINUTES, dayNumber, freeOn, minutesOf, nowOn, SHORTEST, timesOn, weekdayShort, type Day, type Draft } from "./layout";

export const HOUR_PX = 56;
const SCROLL_TO_HOUR = 8;
const HOURS = Array.from({ length: 24 }, (_, h) => h);
const px = (minutes: number): number => (minutes / 60) * HOUR_PX;
const widthOf = (e: PointerEvent<HTMLElement>, column: string): number => e.currentTarget.closest(column)?.getBoundingClientRect().width ?? 0;

/** How an event is read out: its title, times and calendar. */
export const eventLabel = (o: Occurrence, day: Day, zone: string, calendar: Calendar | undefined): string =>
  [o.title, timesOn(o.when, day, zone).replace("–", " to "), calendar?.name].filter(Boolean).join(", ");

export interface GridProps {
  days: readonly Day[];
  occurrences: readonly Occurrence[];
  calendars: ReadonlyMap<string, Calendar>;
  zone: string;
  now: number;
  today: Day;
  slots: readonly Slot[] | null;
  picked: string | null;
  ghost: Draft | null;
  ghostRef: (el: HTMLElement | null) => void;
  onEvent: (o: Occurrence, from: HTMLElement) => void;
  onSlot: (day: Day, minutes: number | null, from: HTMLElement | null) => void;
  /** Whether an event can be dragged to another time. */
  movable: (o: Occurrence) => boolean;
  grab: Grab;
  /** Steps an event from the keyboard. */
  nudge: Nudge;
  /** The event being dragged. */
  dragging: string | null;
  /** Whether a click is one, not the end of a drag. */
  isClick: () => boolean;
}

/** What an event you can change is given to be dragged by its body, and
 *  stepped from the keyboard on a grid whose rows are `rows`. */
export const dragBy = ({ movable, grab, nudge }: Pick<GridProps, "movable" | "grab" | "nudge">, o: Occurrence, scale: (e: PointerEvent<HTMLElement>) => Scale, rows: Rows) =>
  movable(o) ? { onPointerDown: (e: PointerEvent<HTMLElement>) => grab(o, "move", scale(e), e), "data-movable": true, ...keyedBy(nudge, o, rows) } : {};

/** The day and week grids: a column a day, its all-day row on top, its
 *  hours below with events in lanes, the now line on today and, while it
 *  is asked for, the free time. A click on an empty slot starts an event;
 *  an event of a calendar you can write to is dragged to another time or
 *  day, and its bottom edge to make it longer or shorter, or stepped so
 *  from the keyboard. */
export function WeekGrid(props: GridProps) {
  const { days, occurrences, calendars, zone, now, today, slots, picked, ghost, ghostRef, onEvent, onSlot, movable, grab, dragging, isClick } = props;
  const scroller = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (scroller.current) scroller.current.scrollTop = px(SCROLL_TO_HOUR * 60) - 6;
  }, []);
  const cols = columns(occurrences, days, zone);
  const chip = (o: Occurrence, day: Day) => (
    <button
      key={o.key}
      type="button"
      className="cal-allday-chip"
      style={calColour(calendars.get(o.calendar)?.colour)}
      aria-pressed={picked === o.key}
      aria-label={eventLabel(o, day, zone, calendars.get(o.calendar))}
      data-dragging={dragging === o.key || undefined}
      {...dragBy(props, o, (e) => ({ dayPx: widthOf(e, ".cal-week-allday-col") }), "none")}
      onClick={(e) => isClick() && onEvent(o, e.currentTarget)}
    >
      {o.title}
    </button>
  );
  return (
    <div className="cal-week" data-days={days.length}>
      <div className="cal-week-heads">
        {days.map((day) => (
          <div key={day} className="cal-week-head" data-today={day === today || undefined}>
            <span className="cal-week-dow">{weekdayShort(day)}</span>
            <span className="cal-week-num">{dayNumber(day)}</span>
          </div>
        ))}
      </div>
      <div className="cal-week-allday">
        {cols.map((c) => (
          <div key={c.day} className="cal-week-allday-col">
            {c.allDay.map((o) => chip(o, c.day))}
          </div>
        ))}
      </div>
      <div ref={scroller} className="cal-week-scroll">
        <div className="cal-week-body" style={{ height: px(DAY_MINUTES) }}>
          <div className="cal-week-hours" aria-hidden="true">
            {HOURS.map((h) => (
              <span key={h} className="cal-week-hour" style={{ top: px(h * 60) }}>
                {h ? clock(h * 60) : ""}
              </span>
            ))}
          </div>
          <div className="cal-week-cols">
            {HOURS.map((h) => (
              <div key={h} className="cal-week-line" style={{ top: px(h * 60) }} aria-hidden="true" />
            ))}
            {cols.map((c) => {
              const nowAt = nowOn(now, c.day, zone);
              const ghostHere = ghost && !ghost.allDay && ghost.from === c.day;
              return (
                <div
                  key={c.day}
                  className="cal-week-col"
                  onClick={(e) => {
                    if (!isClick() || e.target !== e.currentTarget) return;
                    const y = e.clientY - e.currentTarget.getBoundingClientRect().top;
                    onSlot(c.day, Math.max(0, Math.min(DAY_MINUTES - 30, Math.floor((y / HOUR_PX) * 2) * 30)), null);
                  }}
                >
                  {(slots ? freeOn(slots, c.day, zone) : []).map((f) => (
                    <div key={f.top} className="cal-free" style={{ top: px(f.top) + 2, height: Math.max(px(f.bottom - f.top) - 4, 18) }}>
                      {f.label}
                    </div>
                  ))}
                  {c.timed.map((p) => {
                    const calendar = calendars.get(p.occurrence.calendar);
                    const scale = (e: PointerEvent<HTMLElement>): Scale => ({ dayPx: widthOf(e, ".cal-week-col"), minutePx: HOUR_PX / 60 });
                    return (
                      <button
                        key={p.occurrence.key}
                        type="button"
                        className="cal-event"
                        aria-pressed={picked === p.occurrence.key}
                        aria-label={eventLabel(p.occurrence, c.day, zone, calendar)}
                        data-free={!p.occurrence.busy || undefined}
                        data-dragging={dragging === p.occurrence.key || undefined}
                        {...dragBy(props, p.occurrence, scale, "minutes")}
                        style={{
                          ...calColour(calendar?.colour),
                          top: px(p.top) + 1,
                          height: Math.max(px(p.bottom - p.top), px(SHORTEST)) - 2,
                          left: `calc(${(p.lane * 100) / p.lanes}% + 2px)`,
                          width: `calc(${100 / p.lanes}% - 4px)`,
                        }}
                        onClick={(e) => isClick() && onEvent(p.occurrence, e.currentTarget)}
                      >
                        <span className="cal-event-title">{p.occurrence.title}</span>
                        <span className="cal-event-time">{timesOn(p.occurrence.when, c.day, zone)}</span>
                        {movable(p.occurrence) && !p.after && (
                          <span className="cal-event-grip" aria-hidden="true" onPointerDown={(e) => grab(p.occurrence, "end", scale(e), e)} />
                        )}
                      </button>
                    );
                  })}
                  {ghostHere && (
                    <div
                      ref={ghostRef}
                      className="cal-ghost"
                      style={{
                        top: px(minutesOf(ghost.fromTime)),
                        height: Math.max(px((ghost.to === ghost.from ? minutesOf(ghost.toTime) : DAY_MINUTES) - minutesOf(ghost.fromTime)), px(SHORTEST)),
                      }}
                      aria-hidden="true"
                    />
                  )}
                  {nowAt !== null && (
                    <div className="cal-now" role="img" aria-label={`Now, ${clock(nowAt)}`} style={{ top: px(nowAt) }}>
                      <span className="cal-now-dot" />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
