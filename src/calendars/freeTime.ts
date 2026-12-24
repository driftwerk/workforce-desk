import { writableOf } from "./acting";
import type { Acted, Calendar, Colour, FreeAnswer, FreeAsk, SavedView, Slot } from "./api";
import { addDays, longDayName, minutesOf, segment, timeIn, wall, weekday, type Day } from "./layout";

// The free-time card an agent shows in its reply (`calendar.show`), worked
// out without React: what its directive asks, read strictly since it is the
// agent's words, and the day strips drawn from what the hub answers.

export const CARD_DAYS = 7;
export const CARD_PEOPLE = 20;
const CARD_TITLE = 200;
const MINUTE = 60_000;
const WORKDAY = { start: "09:00", end: "17:00" };

/** What a free-time card asks the hub for, and what its Hold and Send
 *  invite make. */
export interface CardAsk {
  from: string;
  to: string;
  zone: string;
  minutes: number;
  day_start?: string;
  day_end?: string;
  weekends: boolean;
  people: string[];
  account?: string;
  view?: string;
  calendars?: string[];
  /** The calendar Hold and Send invite write to, by id. */
  calendar?: string;
  title?: string;
}

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const REF = /^(desk|google|ics|mac|caldav):(.+)$/;

const knownZone = (zone: string): boolean => {
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
};

const list = (text: string): string[] => [
  ...new Set(
    text
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  ),
];

/** The days from `from` to `to` (exclusive) in `zone`, weekdays only
 *  unless `weekends`. */
export const cardDays = (ask: Pick<CardAsk, "from" | "to" | "zone" | "weekends">): Day[] => {
  const first = wall(Date.parse(ask.from), ask.zone).day;
  const last = wall(Date.parse(ask.to) - 1, ask.zone).day;
  const days: Day[] = [];
  for (let day = first; day <= last && days.length <= CARD_DAYS; day = addDays(day, 1)) days.push(day);
  return ask.weekends ? days : days.filter((d) => weekday(d) < 5);
};

/** What a card's directive asks, or why it can't be drawn, in words. */
export function cardAsk(attributes: Readonly<Record<string, string>>): CardAsk | { said: string } {
  const at = (key: string): string => attributes[key]?.trim() ?? "";
  const refused = (why: string) => ({ said: `This free-time card can’t be drawn: ${why}` });
  const from = Date.parse(at("from"));
  const to = Date.parse(at("to"));
  if (!Number.isFinite(from) || !Number.isFinite(to)) return refused("it doesn’t say when.");
  if (to <= from) return refused("it ends before it starts.");
  const zone = at("zone");
  if (!zone || !knownZone(zone)) return refused(`“${zone}” isn’t a time zone Desk knows.`);
  const span = { from: new Date(from).toISOString(), to: new Date(to).toISOString(), zone, weekends: at("weekends") === "true" };
  if (cardDays({ ...span, weekends: true }).length > CARD_DAYS) return refused(`it asks for more than ${CARD_DAYS} days.`);
  const minutes = at("minutes") ? Number(at("minutes")) : 60;
  if (!Number.isInteger(minutes) || minutes < 5 || minutes > 24 * 60) return refused("it asks for free time of under 5 minutes or over a day.");
  const hours = ["day_start", "day_end"].map(at);
  if (hours.some((h) => h && !CLOCK.test(h))) return refused("its working hours aren’t times like 09:00.");
  const [dayStart, dayEnd] = hours as [string, string];
  if (dayStart && dayEnd && dayEnd <= dayStart) return refused("its working day ends before it starts.");
  const people = list(at("people"));
  const wrong = people.find((p) => !EMAIL.test(p));
  if (wrong) return refused(`“${wrong}” isn’t an email address.`);
  if (people.length > CARD_PEOPLE) return refused(`it names more than ${CARD_PEOPLE} people.`);
  const ref = at("calendar") ? REF.exec(at("calendar").toLowerCase()) : null;
  if (at("calendar") && !(ref && ID.test(ref[2]!))) return refused("the calendar it names isn’t one.");
  const view = at("view").toLowerCase();
  const calendars = list(at("calendars"));
  if ((view && !ID.test(view)) || calendars.some((c) => !ID.test(c))) return refused("the calendars it names aren’t ones.");
  const title = at("title");
  if ([...title].length > CARD_TITLE) return refused(`its title is over ${CARD_TITLE} characters.`);
  return {
    ...span,
    minutes,
    ...(dayStart ? { day_start: dayStart } : {}),
    ...(dayEnd ? { day_end: dayEnd } : {}),
    people,
    ...(at("account") ? { account: at("account") } : {}),
    ...(view ? { view } : {}),
    ...(calendars.length ? { calendars } : {}),
    ...(ref ? { calendar: ref[2] } : {}),
    ...(title ? { title } : {}),
  };
}

/** The calendars a card reads, as the hub chooses them: those it names,
 *  else the shown ones of its saved view, else every shown one. */
export const scopeOf = (ask: Pick<CardAsk, "calendars" | "view">, calendars: readonly Calendar[], views: readonly SavedView[]): Calendar[] => {
  const named = ask.calendars;
  if (named) return calendars.filter((c) => named.includes(c.id));
  const view = views.find((v) => v.id === ask.view);
  return calendars.filter((c) => c.shown && (!view || view.calendars.includes(c.id)));
};

/** What the card asks the hub for. */
export const freeAskOf = ({ calendar: _calendar, title: _title, ...ask }: CardAsk): FreeAsk => ask;

/** Something drawn on a strip, placed in percent of the working day. */
export interface Placed {
  left: number;
  width: number;
}

export interface Span extends Placed {
  title: string;
  colour?: Colour;
}

export interface Row {
  who: string;
  sub: string;
  spans: Span[];
}

/** A free time to pick, by its start. */
export interface FreePick extends Placed {
  slot: Slot;
  label: string;
  aria: string;
}

export interface Strip {
  day: Day;
  name: string;
  hours: { label: string; left: number }[];
  rows: Row[];
  picks: FreePick[];
}

/** The working hours a card draws: the hub's once it answered, else what
 *  the card asks, else the usual day. */
export const hoursOf = (ask: CardAsk, answer: FreeAnswer | null) => ({
  start: answer?.day_start ?? ask.day_start ?? WORKDAY.start,
  end: answer?.day_end ?? ask.day_end ?? WORKDAY.end,
});

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** The card's strips: one a day, with a row for you (over `scope`, the
 *  calendars it reads) and one for each teammate, and the free times that
 *  haven't started yet by `now`. Before the hub answers, the same strips
 *  and rows, empty. */
export function strips(ask: CardAsk, answer: FreeAnswer | null, scope: readonly Calendar[], now: number): Strip[] {
  const { start, end } = hoursOf(ask, answer);
  const open = minutesOf(start);
  const close = minutesOf(end);
  const length = close - open;
  const byId = new Map(scope.map((c) => [c.id, c]));
  const place = (slot: Slot, day: Day): Placed | null => {
    const s = segment(Date.parse(slot.start), Date.parse(slot.end), day, ask.zone);
    if (!s) return null;
    const top = Math.max(s.top, open);
    const bottom = Math.min(s.bottom, close);
    return bottom > top ? { left: ((top - open) / length) * 100, width: ((bottom - top) / length) * 100 } : null;
  };
  const everyone = ask.people.length > 0;
  return cardDays(ask).map((day) => ({
    day,
    name: longDayName(day),
    hours: Array.from({ length: Math.ceil(close / 60) - Math.ceil(open / 60) }, (_, i) => Math.ceil(open / 60) + i).map((h) => ({
      label: String(h).padStart(2, "0"),
      left: ((h * 60 - open) / length) * 100,
    })),
    rows: [
      {
        who: "You",
        sub: plural(scope.length, "calendar"),
        spans: (answer?.busy ?? []).flatMap((b) => {
          const at = place(b, day);
          const calendar = byId.get(b.calendar);
          return at ? [{ ...at, title: calendar ? `${b.title} · ${calendar.name}` : b.title, ...(calendar ? { colour: calendar.colour } : {}) }] : [];
        }),
      },
      ...ask.people.map((email) => {
        const mate = answer?.teammates.find((t) => t.email === email);
        return {
          who: email,
          sub: mate?.problem ? "Google can’t see" : mate ? "from Google" : "",
          spans: (mate?.busy ?? []).flatMap((b) => {
            const at = place(b, day);
            return at ? [{ ...at, title: "Busy" }] : [];
          }),
        };
      }),
    ],
    picks: (answer?.slots ?? [])
      .filter((slot) => Date.parse(slot.start) > now)
      .flatMap((slot) => {
        const at = place(slot, day);
        if (!at) return [];
        const times = `${timeIn(Date.parse(slot.start), ask.zone)}–${timeIn(Date.parse(slot.end), ask.zone)}`;
        return [{ ...at, slot, label: timeIn(Date.parse(slot.start), ask.zone), aria: `${everyone ? "Free for everyone" : "Free"}, ${times}` }];
      }),
  }));
}

/** What Hold and Send invite make of `slot`: `minutes` from its start. */
export const pickedSpan = (slot: Slot, minutes: number): Slot => ({
  start: slot.start,
  end: new Date(Math.min(Date.parse(slot.start) + minutes * MINUTE, Date.parse(slot.end))).toISOString(),
});

/** The calendar Hold and Send invite write to: the one the card names if
 *  you can write to it, else your first shown Google calendar you can, else
 *  your first you can. */
export const targetOf = (calendars: readonly Calendar[], named: string | undefined): Calendar | undefined => {
  const writable = writableOf(calendars);
  return (
    writable.find((c) => c.id === named) ?? writable.find((c) => c.shown && c.source.kind === "google") ?? writable[0]
  );
};

/** `span` in words in `zone`: "Thu 24 December, 14:00–15:00". */
export const spanText = (span: Slot, zone: string): string =>
  `${longDayName(wall(Date.parse(span.start), zone).day)}, ${timeIn(Date.parse(span.start), zone)}–${timeIn(Date.parse(span.end), zone)}`;

/** What became of a change asked from a card, in words, once it ended:
 *  null while it still waits. */
export const endedText = (acted: Acted | null, done: string): { said: string; undo: boolean } | null => {
  if (acted?.state === "asking") return null;
  if (acted?.state === "done") return { said: [done, acted.said].filter(Boolean).join(" "), undo: !!acted.undo_until };
  if (acted?.state === "undone") return { said: "Taken back.", undo: false };
  return { said: acted?.said ?? "It wasn’t made.", undo: false };
};
