import { useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from "react";
import { useTheme } from "../theme/store";
import type { Density } from "../theme/tokens";
import { useWidth } from "../ui/useWidth";
import type { Calendar, Occurrence, Slot } from "./api";
import { calColour } from "./colour";
import { keyedBy, type Grab, type Nudge, type Rows, type Scale } from "./drag";
import { BAND_PX, clock, columns, DAY_MINUTES, dayNumber, eventFit, freeOn, minutesOf, nowOn, SHORTEST, timesOn, weekdayShort, type Day, type Draft, type Placed, type Span } from "./layout";

/** How tall an hour is, by the theme's density. */
export const HOUR_PX: Readonly<Record<Density, number>> = { compact: 96, cozy: 120 };
const WORKDAY_STARTS = 8;
const HOURS = Array.from({ length: 24 }, (_, h) => h);
const widthOf = (e: PointerEvent<HTMLElement>, column: string): number => e.currentTarget.closest(column)?.getBoundingClientRect().width ?? 0;
/** Whether a calendar's events say their guests, so one without any is
 *  a block of time rather than a meeting whose guests weren't read. */
const listsGuests = (calendar: Calendar | undefined): boolean => calendar?.source.kind === "google" || calendar?.source.kind === "mac";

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

export interface WeekGridProps extends GridProps {
  /** Shows the events of a cluster left out for want of room. */
  onMore: (hidden: Occurrence[], from: HTMLElement) => void;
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
export function WeekGrid(props: WeekGridProps) {
  const { days, occurrences, calendars, zone, now, today, slots, picked, ghost, ghostRef, onEvent, onSlot, onMore, movable, grab, dragging, isClick } = props;
  const hourPx = HOUR_PX[useTheme().spec.density];
  const px = (minutes: number): number => (minutes / 60) * hourPx;
  const scroller = useRef<HTMLDivElement>(null);
  const [colsEl, setColsEl] = useState<HTMLDivElement | null>(null);
  const width = useWidth(colsEl);
  useLayoutEffect(() => {
    if (scroller.current) scroller.current.scrollTop = WORKDAY_STARTS * hourPx - 6;
  }, [hourPx, days.length]);
  const cols = columns(occurrences, days, zone, width === null ? Infinity : width / days.length, (o) => listsGuests(calendars.get(o.calendar)));
  const at = ({ top, bottom }: Span) => ({ top: px(top) + 1, height: Math.max(px(bottom - top), px(SHORTEST)) - 2 });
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
  const timed = ({ occurrence: o, after }: Pick<Placed, "occurrence" | "after">, day: Day, className: string, style: CSSProperties, children: ReactNode, data: Record<string, boolean | undefined> = {}) => {
    const calendar = calendars.get(o.calendar);
    const scale = (e: PointerEvent<HTMLElement>): Scale => ({ dayPx: widthOf(e, ".cal-week-col"), minutePx: hourPx / 60 });
    const label = eventLabel(o, day, zone, calendar);
    return (
      <button
        key={o.key}
        type="button"
        className={className}
        aria-pressed={picked === o.key}
        aria-label={label}
        data-free={!o.busy || undefined}
        data-dragging={dragging === o.key || undefined}
        {...data}
        {...dragBy(props, o, scale, "minutes")}
        title={children ? undefined : label}
        style={{ ...calColour(calendar?.colour), ...style }}
        onClick={(e) => isClick() && onEvent(o, e.currentTarget)}
      >
        {children}
        {movable(o) && !after && <span className="cal-event-grip" aria-hidden="true" onPointerDown={(e) => grab(o, "end", scale(e), e)} />}
      </button>
    );
  };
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
          <div ref={setColsEl} className="cal-week-cols">
            {HOURS.map((h) => (
              <div key={h} className="cal-week-line" style={{ top: px(h * 60) }} aria-hidden="true" />
            ))}
            {cols.map((c) => {
              const nowAt = nowOn(now, c.day, zone);
              const ghostHere = ghost && !ghost.allDay && ghost.from === c.day;
              const across = ({ lead, trail, lanes }: Placed, n: number) => `(100% - ${lead + trail}px) * ${n / lanes}`;
              return (
                <div
                  key={c.day}
                  className="cal-week-col"
                  onClick={(e) => {
                    if (!isClick() || e.target !== e.currentTarget) return;
                    const y = e.clientY - e.currentTarget.getBoundingClientRect().top;
                    onSlot(c.day, Math.max(0, Math.min(DAY_MINUTES - 30, Math.floor((y / hourPx) * 2) * 30)), null);
                  }}
                >
                  {(slots ? freeOn(slots, c.day, zone) : []).map((f) => (
                    <div key={f.top} className="cal-free" style={{ top: px(f.top) + 2, height: Math.max(px(f.bottom - f.top) - 4, 18) }}>
                      {f.label}
                    </div>
                  ))}
                  {c.bands.map((b) => timed(b, c.day, "cal-event cal-band", { ...at(b), left: b.band * BAND_PX + 1, width: BAND_PX - 2 }, null))}
                  {c.events.map((p) => {
                    const box = at(p);
                    const fit = eventFit(box.height);
                    return timed(
                      p,
                      c.day,
                      "cal-event",
                      {
                        ...box,
                        left: `calc(${p.lead}px + ${across(p, p.lane)} + 2px)`,
                        width: `calc(${across(p, p.span)} - 4px)`,
                        ...({ "--title-lines": fit.titleLines } as CSSProperties),
                      },
                      <>
                        <span className="cal-event-title">{p.occurrence.title}</span>
                        <span className="cal-event-time">{timesOn(p.occurrence.when, c.day, zone)}</span>
                      </>,
                      { "data-inline": fit.inline || undefined },
                    );
                  })}
                  {c.more.map((m) => (
                    <button
                      key={m.top}
                      type="button"
                      className="cal-more"
                      aria-label={`${m.hidden.length} more ${m.hidden.length === 1 ? "event" : "events"} from ${clock(m.top)}`}
                      style={{ top: px(m.top) + 1, width: m.width - 4 }}
                      onClick={(e) => onMore(m.hidden.map((h) => h.occurrence), e.currentTarget)}
                    >
                      +{m.hidden.length}
                    </button>
                  ))}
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
