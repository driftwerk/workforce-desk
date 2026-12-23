import type { Occurrence, Slot, When } from "./api";

// Where things go on a calendar, worked out without React: days are
// `YYYY-MM-DD` strings, instants are milliseconds, and every wall-clock
// reading takes the viewer's zone. All-day events are floating dates and
// are compared as dates, never shifted.

export type Day = string;
export type Mode = "day" | "week" | "month" | "agenda";
type Dated = { date: string; until: string };

export const DAY_MINUTES = 1440;
/** The shortest an event is drawn, so it can be read and clicked. */
export const SHORTEST = 20;
export const CHIPS_PER_CELL = 4;

const DAY_MS = 86_400_000;
const pad = (n: number): string => String(n).padStart(2, "0");
const utcOf = (day: Day): number => {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return Date.UTC(y, m - 1, d);
};
const dayOfUtc = (ms: number): Day => new Date(ms).toISOString().slice(0, 10);

export const addDays = (day: Day, n: number): Day => dayOfUtc(utcOf(day) + n * DAY_MS);
/** 0 for Monday to 6 for Sunday. */
export const weekday = (day: Day): number => (new Date(utcOf(day)).getUTCDay() + 6) % 7;
export const mondayOf = (day: Day): Day => addDays(day, -weekday(day));
export const firstOfMonth = (day: Day): Day => `${day.slice(0, 7)}-01`;
export const addMonths = (day: Day, n: number): Day => {
  const [y, m] = day.split("-").map(Number) as [number, number];
  return dayOfUtc(Date.UTC(y, m - 1 + n, 1));
};
const daysFrom = (first: Day, count: number): Day[] => Array.from({ length: count }, (_, i) => addDays(first, i));

const wallFormats = new Map<string, Intl.DateTimeFormat>();
const wallFormat = (zone: string): Intl.DateTimeFormat => {
  const known = wallFormats.get(zone);
  if (known) return known;
  const made = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  wallFormats.set(zone, made);
  return made;
};
const fieldsOf = (ms: number, zone: string): Record<string, number> =>
  Object.fromEntries(
    wallFormat(zone)
      .formatToParts(ms)
      .filter((p) => p.type !== "literal")
      .map((p) => [p.type, Number(p.value)]),
  );

/** The day and the minute of that day a clock in `zone` shows at `ms`. */
export const wall = (ms: number, zone: string): { day: Day; minutes: number } => {
  const f = fieldsOf(ms, zone);
  return { day: `${f.year}-${pad(f.month!)}-${pad(f.day!)}`, minutes: (f.hour! % 24) * 60 + f.minute! };
};

const offsetAt = (ms: number, zone: string): number => {
  const f = fieldsOf(ms, zone);
  return Date.UTC(f.year!, f.month! - 1, f.day!, f.hour! % 24, f.minute!, f.second!) - Math.floor(ms / 1000) * 1000;
};

/** The instant a clock in `zone` shows `minutes` into `day`; where that
 *  time is skipped (a clock change), the first instant of the day after it. */
export const instantOf = (day: Day, minutes: number, zone: string): number => {
  const guess = utcOf(day) + minutes * 60_000;
  const first = guess - offsetAt(guess, zone);
  const second = guess - offsetAt(first, zone);
  const shows = (t: number, exact: boolean) => {
    const w = wall(t, zone);
    return w.day === day && (!exact || w.minutes === minutes);
  };
  return [second, first].find((t) => shows(t, true)) ?? [second, first].find((t) => shows(t, false)) ?? second;
};

export const todayIn = (now: number, zone: string): Day => wall(now, zone).day;

/** The days `mode` shows around `anchor`: weeks start on Monday, and a
 *  month shows whole weeks. */
export const daysShown = (mode: Mode, anchor: Day): Day[] => {
  if (mode === "day") return [anchor];
  if (mode !== "month") return daysFrom(mondayOf(anchor), 7);
  const first = firstOfMonth(anchor);
  const last = addDays(addMonths(anchor, 1), -1);
  const start = mondayOf(first);
  return daysFrom(start, Math.round((utcOf(addDays(mondayOf(last), 7)) - utcOf(start)) / DAY_MS));
};

/** The instants `days` cover in `zone`, as the hub is asked for them. */
export const windowOf = (days: readonly Day[], zone: string): { from: string; to: string } => ({
  from: new Date(instantOf(days[0]!, 0, zone)).toISOString(),
  to: new Date(instantOf(addDays(days.at(-1)!, 1), 0, zone)).toISOString(),
});

/** The anchor one step back (-1) or on (1) in `mode`. */
export const step = (mode: Mode, anchor: Day, by: -1 | 1): Day =>
  mode === "day" ? addDays(anchor, by) : mode === "month" ? addMonths(anchor, by) : addDays(anchor, 7 * by);

export const isAllDay = (when: When): when is Dated => "date" in when;
const spanOf = (when: { start: string; end: string }) => ({ start: Date.parse(when.start), end: Date.parse(when.end) });

/** Drawn in the all-day row: all-day events, and timed ones a day or longer. */
export const inAllDayRow = (when: When): boolean => isAllDay(when) || spanOf(when).end - spanOf(when).start >= DAY_MS;

const bounds = (day: Day, zone: string) => ({ start: instantOf(day, 0, zone), end: instantOf(addDays(day, 1), 0, zone) });

/** What of `start`–`end` falls on `day`, in minutes of the day, and whether
 *  it goes on before or after it. */
export const segment = (start: number, end: number, day: Day, zone: string): { top: number; bottom: number; before: boolean; after: boolean } | null => {
  const b = bounds(day, zone);
  if (start >= b.end || (end <= b.start && start < b.start)) return null;
  const from = Math.max(start, b.start);
  const to = Math.min(end, b.end);
  const top = from === b.start ? 0 : wall(from, zone).minutes;
  const bottom = to === b.end ? DAY_MINUTES : wall(to, zone).minutes;
  return { top, bottom: Math.max(top, bottom), before: start < b.start, after: end > b.end };
};

export const onDay = (when: When, day: Day, zone: string): boolean =>
  isAllDay(when) ? when.date <= day && day < when.until : segment(spanOf(when).start, spanOf(when).end, day, zone) !== null;

const startOf = (when: When, zone: string): number => (isAllDay(when) ? instantOf(when.date, 0, zone) : spanOf(when).start);
const byStart =
  (zone: string) =>
  (a: Occurrence, b: Occurrence): number =>
    startOf(a.when, zone) - startOf(b.when, zone) || a.title.localeCompare(b.title);

/** What `day` holds: the all-day row first, then the rest by start. */
export const dayList = (occurrences: readonly Occurrence[], day: Day, zone: string): Occurrence[] => {
  const on = occurrences.filter((o) => onDay(o.when, day, zone)).sort(byStart(zone));
  return [...on.filter((o) => inAllDayRow(o.when)), ...on.filter((o) => !inAllDayRow(o.when))];
};

export interface Placed {
  occurrence: Occurrence;
  top: number;
  bottom: number;
  before: boolean;
  after: boolean;
  lane: number;
  lanes: number;
}

/** Side by side where they overlap: each event takes the first lane free
 *  at its start, and every event of a run of overlapping ones shares that
 *  run's number of lanes. */
export const inLanes = <T extends { top: number; bottom: number }>(items: readonly T[]): (T & { lane: number; lanes: number })[] => {
  const drawnEnd = (x: T) => Math.max(x.bottom, x.top + SHORTEST);
  const sorted = [...items].sort((a, b) => a.top - b.top || drawnEnd(b) - drawnEnd(a));
  const runs = sorted.reduce<T[][]>((acc, x) => {
    const run = acc.at(-1);
    if (run && x.top < Math.max(...run.map(drawnEnd))) run.push(x);
    else acc.push([x]);
    return acc;
  }, []);
  return runs.flatMap((run) => {
    const ends: number[] = [];
    const laned = run.map((x) => {
      const free = ends.findIndex((e) => e <= x.top);
      const lane = free < 0 ? ends.length : free;
      ends[lane] = drawnEnd(x);
      return { x, lane };
    });
    return laned.map(({ x, lane }) => ({ ...x, lane, lanes: ends.length }));
  });
};

export interface Column {
  day: Day;
  allDay: Occurrence[];
  timed: Placed[];
}

/** The day and week grids' columns: each day's all-day row, and its timed
 *  events clipped to the day and laid out in lanes. */
export const columns = (occurrences: readonly Occurrence[], days: readonly Day[], zone: string): Column[] =>
  days.map((day) => {
    const list = dayList(occurrences, day, zone);
    const timed = list
      .filter((o) => !inAllDayRow(o.when))
      .flatMap((occurrence) => {
        const { start, end } = spanOf(occurrence.when as { start: string; end: string });
        const s = segment(start, end, day, zone);
        return s ? [{ occurrence, ...s }] : [];
      });
    return { day, allDay: list.filter((o) => inAllDayRow(o.when)), timed: inLanes(timed) };
  });

export interface Cell {
  day: Day;
  inMonth: boolean;
  items: Occurrence[];
  more: number;
}

/** The month grid's cells around `anchor`: up to four events each, and how
 *  many more there are. */
export const monthCells = (occurrences: readonly Occurrence[], anchor: Day, zone: string): Cell[] =>
  daysShown("month", anchor).map((day) => {
    const list = dayList(occurrences, day, zone);
    return { day, inMonth: day.slice(0, 7) === anchor.slice(0, 7), items: list.slice(0, CHIPS_PER_CELL), more: Math.max(0, list.length - CHIPS_PER_CELL) };
  });

/** The agenda: each of `days` that holds something, with what it holds. */
export const agendaDays = (occurrences: readonly Occurrence[], days: readonly Day[], zone: string): { day: Day; items: Occurrence[] }[] =>
  days.map((day) => ({ day, items: dayList(occurrences, day, zone) })).filter((d) => d.items.length > 0);

/** Where the now line is on `day`, in minutes, when `now` is on it. */
export const nowOn = (now: number, day: Day, zone: string): number | null => {
  const w = wall(now, zone);
  return w.day === day ? w.minutes : null;
};

export const clock = (minutes: number): string => `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
export const timeIn = (ms: number, zone: string): string => clock(wall(ms, zone).minutes);
export const minutesOf = (hhmm: string): number => {
  const [h, m] = hhmm.split(":").map(Number) as [number, number];
  return h * 60 + m;
};

/** The times an event shows on `day`: "All day" for an all-day event or a
 *  day a timed one fills, else its start and end, with 00:00 or 24:00
 *  where it goes on from or into another day. */
export const timesOn = (when: When, day: Day, zone: string): string => {
  if (isAllDay(when)) return "All day";
  const { start, end } = spanOf(when);
  const s = segment(start, end, day, zone);
  if (!s) return "";
  return s.top === 0 && s.bottom === DAY_MINUTES ? "All day" : `${clock(s.top)}–${clock(s.bottom)}`;
};

const dayFormat = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { ...options, timeZone: "UTC" });
const WEEKDAY_DATE = dayFormat({ weekday: "short", day: "numeric", month: "short" });
const LONG_DATE = dayFormat({ weekday: "short", day: "numeric", month: "long" });
const MONTH_YEAR = dayFormat({ month: "long", year: "numeric" });
const DAY_MONTH = dayFormat({ day: "numeric", month: "short" });
const WEEKDAY = dayFormat({ weekday: "short" });
const plain = (s: string): string => s.replace(/,/g, "");

/** "Tue 22 Dec". */
export const dayName = (day: Day): string => plain(WEEKDAY_DATE.format(utcOf(day)));
/** "Tue 22 December", as the agenda heads a day. */
export const longDayName = (day: Day): string => plain(LONG_DATE.format(utcOf(day)));
/** "December 2026". */
export const monthName = (day: Day): string => MONTH_YEAR.format(utcOf(day));
export const weekdayShort = (day: Day): string => WEEKDAY.format(utcOf(day));
export const dayNumber = (day: Day): number => Number(day.slice(8));

/** What `days` span in words: "Tue 22 Dec 2026", "21–27 Dec 2026",
 *  "28 Dec 2026 – 3 Jan 2027" or, for a month, "December 2026". */
export const rangeText = (mode: Mode, anchor: Day, days: readonly Day[]): string => {
  if (mode === "month") return monthName(anchor);
  const first = days[0]!;
  const last = days.at(-1)!;
  const year = (d: Day) => d.slice(0, 4);
  if (mode === "day") return `${dayName(first)} ${year(first)}`;
  if (year(first) !== year(last)) return `${DAY_MONTH.format(utcOf(first))} ${year(first)} – ${DAY_MONTH.format(utcOf(last))} ${year(last)}`;
  if (first.slice(5, 7) !== last.slice(5, 7)) return `${DAY_MONTH.format(utcOf(first))} – ${DAY_MONTH.format(utcOf(last))} ${year(last)}`;
  return `${dayNumber(first)}–${DAY_MONTH.format(utcOf(last))} ${year(last)}`;
};

const place = (zone: string): string => (zone.split("/").at(-1) ?? zone).replace(/_/g, " ");

/** When an event is, in words: "Tue 22 Dec · 11:00–12:00", "Fri 25 Dec ·
 *  All day", or across days; with the time where it was made when that
 *  zone isn't the viewer's. */
export const whenText = (when: When, zone: string): string => {
  if (isAllDay(when)) {
    const last = addDays(when.until, -1);
    return `${last > when.date ? `${dayName(when.date)} – ${dayName(last)}` : dayName(when.date)} · All day`;
  }
  const { start, end } = spanOf(when);
  const s = wall(start, zone);
  const e = wall(Math.max(start, end - 1), zone);
  const times = e.day === s.day ? `${dayName(s.day)} · ${timeIn(start, zone)}–${timeIn(end, zone)}` : `${dayName(s.day)} ${timeIn(start, zone)} – ${dayName(e.day)} ${timeIn(end, zone)}`;
  return when.zone && when.zone !== zone && timeIn(start, when.zone) !== timeIn(start, zone) ? `${times} (${timeIn(start, when.zone)} ${place(when.zone)})` : times;
};

export interface Block {
  top: number;
  bottom: number;
  label: string;
}

/** The free slots that fall on `day`, as boxes on its column. */
export const freeOn = (slots: readonly Slot[], day: Day, zone: string): Block[] =>
  slots.flatMap((slot) => {
    const start = Date.parse(slot.start);
    const end = Date.parse(slot.end);
    const s = segment(start, end, day, zone);
    return s && s.bottom > s.top ? [{ top: s.top, bottom: s.bottom, label: `Free · ${timeIn(start, zone)}–${timeIn(end, zone)}` }] : [];
  });

/** An event as the form edits it: dates and wall-clock times in the
 *  viewer's zone, the last day of an all-day event included. */
export interface Draft {
  allDay: boolean;
  from: Day;
  fromTime: string;
  to: Day;
  toTime: string;
}

export const draftOf = (when: When, zone: string): Draft => {
  if (isAllDay(when)) return { allDay: true, from: when.date, fromTime: "09:00", to: addDays(when.until, -1), toTime: "10:00" };
  const { start, end } = spanOf(when);
  const s = wall(start, zone);
  const e = wall(end, zone);
  return { allDay: false, from: s.day, fromTime: clock(s.minutes), to: e.day, toTime: clock(e.minutes) };
};

/** A new event's draft: an hour from `minutes` into `day`, or all day. */
export const draftAt = (day: Day, minutes: number | null): Draft => {
  if (minutes === null) return { allDay: true, from: day, fromTime: "09:00", to: day, toTime: "10:00" };
  const start = Math.min(minutes, DAY_MINUTES - 1);
  const end = start + 60;
  return { allDay: false, from: day, fromTime: clock(start), to: end >= DAY_MINUTES ? addDays(day, 1) : day, toTime: clock(end % DAY_MINUTES) };
};

/** The `When` a draft says, or what is wrong with it in words. */
export const whenOf = (d: Draft, zone: string, eventZone?: string): { when: When } | { said: string } => {
  if (!d.from || !d.to || (!d.allDay && (!d.fromTime || !d.toTime))) return { said: "Say when it starts and ends." };
  if (d.allDay) return d.to < d.from ? { said: "It has to end on or after the day it starts." } : { when: { date: d.from, until: addDays(d.to, 1) } };
  const start = instantOf(d.from, minutesOf(d.fromTime), zone);
  const end = instantOf(d.to, minutesOf(d.toTime), zone);
  if (end <= start) return { said: "It has to end after it starts." };
  return { when: { start: new Date(start).toISOString(), end: new Date(end).toISOString(), zone: eventZone ?? zone } };
};

/** What an event dragged on the grid snaps to, in minutes, and the shortest
 *  it is made by dragging its end. */
export const SNAP = 15;
export const snapped = (minutes: number): number => Math.round(minutes / SNAP) * SNAP || 0;

/** Which part of an event is dragged: all of it, or its end. */
export type Edge = "move" | "end";

/** `when` dragged `days` and `minutes` on the viewer's clock: moved whole,
 *  keeping how long it is, or (`end`) made longer or shorter, never less
 *  than {@link SNAP} minutes or a day. All-day events move by days only. */
export const shifted = (when: When, days: number, minutes: number, zone: string, edge: Edge = "move"): When => {
  if (isAllDay(when)) {
    if (edge === "move") return { date: addDays(when.date, days), until: addDays(when.until, days) };
    const until = addDays(when.until, days);
    return { ...when, until: until > when.date ? until : addDays(when.date, 1) };
  }
  const { start, end } = spanOf(when);
  const moved = (ms: number): number => {
    const w = wall(ms, zone);
    const total = w.minutes + minutes;
    const over = Math.floor(total / DAY_MINUTES);
    return instantOf(addDays(w.day, days + over), total - over * DAY_MINUTES, zone);
  };
  const from = edge === "move" ? moved(start) : start;
  const to = edge === "move" ? from + (end - start) : Math.max(moved(end), start + SNAP * 60_000);
  return { ...when, start: new Date(from).toISOString(), end: new Date(to).toISOString() };
};

/** Whether `a` and `b` are the same time, however each is written: a
 *  time with no zone is the same in any. */
export const sameWhen = (a: When, b: When): boolean => {
  if (isAllDay(a) || isAllDay(b)) return isAllDay(a) && isAllDay(b) && a.date === b.date && a.until === b.until;
  const [x, y] = [spanOf(a), spanOf(b)];
  return x.start === y.start && x.end === y.end && (!a.zone || !b.zone || a.zone === b.zone);
};
