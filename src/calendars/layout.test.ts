import { describe, expect, it } from "vitest";
import type { Occurrence, When } from "./api";
import {
  BAND_PX,
  MORE_PX,
  NARROWEST_PX,
  agendaDays,
  columns,
  daysShown,
  draftAt,
  draftOf,
  eventFit,
  freeOn,
  laidOut,
  instantOf,
  monthCells,
  sameWhen,
  shifted,
  snapped,
  nowOn,
  rangeText,
  segment,
  step,
  timesOn,
  wall,
  whenOf,
  whenText,
  windowOf,
} from "./layout";

const LONDON = "Europe/London";
const NEW_YORK = "America/New_York";

const timed = (start: string, end: string, zone?: string): { start: string; end: string; zone?: string } => ({ start, end, ...(zone ? { zone } : {}) });
const occ = (key: string, when: When, over: Partial<Occurrence> = {}): Occurrence => ({
  key,
  calendar: "c1",
  id: key,
  title: key,
  when,
  busy: true,
  recurring: false,
  editable: false,
  ...over,
});

describe("days and instants", () => {
  it("finds local midnight across the clock changes", () => {
    expect(new Date(instantOf("2026-03-29", 0, LONDON)).toISOString()).toBe("2026-03-29T00:00:00.000Z");
    expect(new Date(instantOf("2026-03-30", 0, LONDON)).toISOString()).toBe("2026-03-29T23:00:00.000Z");
    expect(new Date(instantOf("2026-10-25", 0, LONDON)).toISOString()).toBe("2026-10-24T23:00:00.000Z");
    expect(new Date(instantOf("2026-10-26", 0, LONDON)).toISOString()).toBe("2026-10-26T00:00:00.000Z");
    expect(new Date(instantOf("2026-12-22", 9 * 60, NEW_YORK)).toISOString()).toBe("2026-12-22T14:00:00.000Z");
  });

  it("takes the first instant of a day whose midnight is skipped", () => {
    const t = instantOf("2026-09-06", 0, "America/Santiago");
    expect(wall(t, "America/Santiago")).toEqual({ day: "2026-09-06", minutes: 60 });
  });

  it("shows whole weeks from Monday, and a month as whole weeks", () => {
    expect(daysShown("week", "2026-12-23")).toEqual(["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26", "2026-12-27"]);
    expect(daysShown("day", "2026-12-23")).toEqual(["2026-12-23"]);
    const month = daysShown("month", "2026-12-23");
    expect([month[0], month.at(-1), month.length]).toEqual(["2026-11-30", "2027-01-03", 35]);
    expect(daysShown("month", "2027-02-10").length).toBe(28);
    expect(daysShown("month", "2026-08-10").length).toBe(42);
  });

  it("asks for the window in the viewer's zone", () => {
    expect(windowOf(daysShown("week", "2026-12-23"), NEW_YORK)).toEqual({ from: "2026-12-21T05:00:00.000Z", to: "2026-12-28T05:00:00.000Z" });
  });

  it("steps by a day, a week or a month", () => {
    expect(step("day", "2026-12-31", 1)).toBe("2027-01-01");
    expect(step("week", "2026-12-23", -1)).toBe("2026-12-16");
    expect(step("agenda", "2026-12-23", 1)).toBe("2026-12-30");
    expect(step("month", "2026-01-31", 1)).toBe("2026-02-01");
  });
});

describe("the week grid", () => {
  const lanesOf = <T extends { id: string; lane: number; span: number; lanes: number }>(events: T[]) => events.map((x) => [x.id, x.lane, x.span, x.lanes]);

  it("gives each cluster of overlapping events only the lanes it needs", () => {
    const { events, bands, more } = laidOut([
      { id: "a", top: 600, bottom: 690 },
      { id: "b", top: 660, bottom: 720 },
      { id: "c", top: 700, bottom: 760 },
      { id: "d", top: 800, bottom: 860 },
    ]);
    expect(lanesOf(events)).toEqual([
      ["a", 0, 1, 2],
      ["b", 1, 1, 2],
      ["c", 0, 1, 2],
      ["d", 0, 1, 1],
    ]);
    expect([bands, more]).toEqual([[], []]);
  });

  it("widens an event into the lanes free beside it", () => {
    const { events } = laidOut([
      { id: "review", top: 540, bottom: 720 },
      { id: "call", top: 540, bottom: 600 },
      { id: "sync", top: 560, bottom: 620 },
      { id: "chat", top: 630, bottom: 700 },
    ]);
    expect(lanesOf(events)).toEqual([
      ["review", 0, 1, 3],
      ["call", 1, 1, 3],
      ["sync", 2, 1, 3],
      ["chat", 1, 2, 3],
    ]);
  });

  it("gives a very short event room enough to be seen when laying out", () => {
    const { events } = laidOut([
      { id: "a", top: 600, bottom: 600 },
      { id: "b", top: 610, bottom: 640 },
    ]);
    expect(events.map((x) => x.lane)).toEqual([0, 1]);
  });

  it("draws a long backdrop beside the events it overlaps, which keep their width", () => {
    const { events, bands } = laidOut([
      { id: "working", top: 540, bottom: 1020, backdrop: true },
      { id: "location", top: 480, bottom: 1080, backdrop: true },
      { id: "call", top: 600, bottom: 630 },
      { id: "lunch", top: 720, bottom: 780 },
    ]);
    expect(bands.map((b) => [b.id, b.band])).toEqual([
      ["location", 0],
      ["working", 1],
    ]);
    expect(events.map((e) => [e.id, e.lane, e.span, e.lanes, e.lead, e.trail])).toEqual([
      ["call", 0, 1, 1, 2 * BAND_PX, 0],
      ["lunch", 0, 1, 1, 2 * BAND_PX, 0],
    ]);
  });

  it("keeps a backdrop that overlaps nothing else as an event", () => {
    const { events, bands } = laidOut([
      { id: "working", top: 540, bottom: 1020, backdrop: true },
      { id: "evening", top: 1100, bottom: 1160 },
    ]);
    expect(bands).toEqual([]);
    expect(events.map((e) => [e.id, e.lanes, e.lead])).toEqual([
      ["working", 1, 0],
      ["evening", 1, 0],
    ]);
  });

  it("leaves out the events past the lanes that fit at the narrowest readable width, keeping a strip for their +N", () => {
    const five = ["a", "b", "c", "d", "e"].map((id, i) => ({ id, top: 600 + i, bottom: 660 }));
    const wide = laidOut(five, 5 * NARROWEST_PX);
    expect([wide.events.map((e) => e.trail), wide.more]).toEqual([[0, 0, 0, 0, 0], []]);
    const { events, more } = laidOut([...five, { id: "later", top: 900, bottom: 960 }], 2 * NARROWEST_PX + MORE_PX);
    expect(events.map((e) => [e.id, e.lane, e.span, e.lanes, e.trail])).toEqual([
      ["a", 0, 1, 2, MORE_PX],
      ["b", 1, 1, 2, MORE_PX],
      ["later", 0, 1, 1, 0],
    ]);
    expect(more.map((m) => [m.top, m.bottom, m.width, m.hidden.map((h) => h.id)])).toEqual([[602, 660, MORE_PX, ["c", "d", "e"]]]);
    expect(laidOut(five, 10).events.map((e) => [e.id, e.lanes])).toEqual([["a", 1]]);
  });

  it("leaves room for the bands when working out how many lanes fit", () => {
    const items = [
      { id: "hold", top: 540, bottom: 1020, backdrop: true },
      { id: "a", top: 600, bottom: 660 },
      { id: "b", top: 600, bottom: 660 },
    ];
    expect(laidOut(items, 2 * NARROWEST_PX).more.map((m) => m.hidden.map((h) => h.id))).toEqual([["b"]]);
    expect(laidOut(items, 2 * NARROWEST_PX + BAND_PX).more).toEqual([]);
  });

  it("marks long events without guests as backdrops, and keeps meetings as events", () => {
    const working = occ("Working", timed("2026-12-22T09:00:00Z", "2026-12-22T17:00:00Z"));
    const workshop = occ("Workshop", timed("2026-12-22T09:00:00Z", "2026-12-22T13:00:00Z"), { attendees: [{ email: "a@example.com" }] });
    const standup = occ("Standup", timed("2026-12-22T09:30:00Z", "2026-12-22T09:45:00Z"));
    const [day] = columns([working, workshop, standup], ["2026-12-22"], "UTC");
    expect(day!.bands.map((b) => b.occurrence.key)).toEqual(["Working"]);
    expect(day!.events.map((e) => [e.occurrence.key, e.lane, e.lanes, e.lead])).toEqual([
      ["Workshop", 0, 2, BAND_PX],
      ["Standup", 1, 2, BAND_PX],
    ]);
  });

  it("never makes a backdrop of an event whose calendar doesn't list guests", () => {
    const working = occ("Working", timed("2026-12-22T09:00:00Z", "2026-12-22T17:00:00Z"));
    const standup = occ("Standup", timed("2026-12-22T09:30:00Z", "2026-12-22T09:45:00Z"));
    const [day] = columns([working, standup], ["2026-12-22"], "UTC", Infinity, () => false);
    expect([day!.bands, day!.events.map((e) => e.occurrence.key)]).toEqual([[], ["Working", "Standup"]]);
  });

  it("shows a short event's title and time on one line, and a longer one's whole lines of title", () => {
    expect(eventFit(24)).toEqual({ inline: true, titleLines: 1 });
    expect(eventFit(36)).toEqual({ inline: true, titleLines: 1 });
    expect(eventFit(37)).toEqual({ inline: false, titleLines: 1 });
    expect(eventFit(46)).toEqual({ inline: false, titleLines: 1 });
    expect(eventFit(53)).toEqual({ inline: false, titleLines: 2 });
    expect(eventFit(400)).toEqual({ inline: false, titleLines: 4 });
  });

  it("clips an event over midnight into both days", () => {
    const o = occ("late", timed("2026-12-22T22:00:00Z", "2026-12-23T02:00:00Z"));
    const [tue, wed] = columns([o], ["2026-12-22", "2026-12-23"], LONDON);
    expect(tue!.events[0]).toMatchObject({ top: 22 * 60, bottom: 1440, before: false, after: true });
    expect(wed!.events[0]).toMatchObject({ top: 0, bottom: 120, before: true, after: false });
    expect(timesOn(o.when, "2026-12-23", LONDON)).toBe("00:00–02:00");
  });

  it("puts all-day events, and timed ones a day or longer, in the all-day row", () => {
    const holiday = occ("Christmas Day", { date: "2026-12-25", until: "2026-12-26" });
    const away = occ("Away", timed("2026-12-23T09:00:00Z", "2026-12-24T09:00:00Z"));
    const [wed, thu, fri] = columns([holiday, away], ["2026-12-23", "2026-12-24", "2026-12-25"], LONDON);
    expect(wed!.allDay.map((o) => o.key)).toEqual(["Away"]);
    expect(thu!.allDay.map((o) => o.key)).toEqual(["Away"]);
    expect(fri!.allDay.map((o) => o.key)).toEqual(["Christmas Day"]);
    expect(fri!.events).toEqual([]);
  });

  it("says a long timed event's times on the days it starts and ends, and All day between", () => {
    const away = timed("2026-12-22T14:00:00Z", "2026-12-24T10:00:00Z");
    expect(["2026-12-22", "2026-12-23", "2026-12-24"].map((d) => timesOn(away, d, LONDON))).toEqual(["14:00–24:00", "All day", "00:00–10:00"]);
    expect(timesOn({ date: "2026-12-25", until: "2026-12-26" }, "2026-12-25", NEW_YORK)).toBe("All day");
  });

  it("never shifts an all-day event with the viewer's zone", () => {
    const holiday = occ("Christmas Day", { date: "2026-12-25", until: "2026-12-26" });
    for (const zone of [LONDON, NEW_YORK, "Pacific/Auckland"]) {
      expect(columns([holiday], ["2026-12-24", "2026-12-25", "2026-12-26"], zone).map((c) => c.allDay.length)).toEqual([0, 1, 0]);
    }
  });

  it("draws the now line on today only", () => {
    const now = Date.parse("2026-12-22T10:40:00Z");
    expect(nowOn(now, "2026-12-22", LONDON)).toBe(640);
    expect(nowOn(now, "2026-12-23", LONDON)).toBeNull();
    expect(nowOn(now, "2026-12-22", NEW_YORK)).toBe(340);
  });

  it("measures a day with a clock change by its clock", () => {
    const o = timed("2026-10-25T10:00:00Z", "2026-10-25T11:00:00Z");
    const s = segment(Date.parse(o.start), Date.parse(o.end), "2026-10-25", LONDON);
    expect(s).toMatchObject({ top: 600, bottom: 660 });
  });

  it("draws free slots as boxes on their day", () => {
    const slots = [{ start: "2026-12-22T10:00:00Z", end: "2026-12-22T11:00:00Z" }];
    expect(freeOn(slots, "2026-12-22", LONDON)).toEqual([{ top: 600, bottom: 660, label: "Free · 10:00–11:00" }]);
    expect(freeOn(slots, "2026-12-23", LONDON)).toEqual([]);
  });
});

describe("the month grid and the agenda", () => {
  it("shows up to four events a day, all-day first, and how many more", () => {
    const busy = ["09", "10", "11", "12", "13"].map((h) => occ(`at ${h}`, timed(`2026-12-22T${h}:00:00Z`, `2026-12-22T${h}:30:00Z`)));
    const holiday = occ("Holiday", { date: "2026-12-22", until: "2026-12-23" });
    const cells = monthCells([...busy, holiday], "2026-12-01", LONDON);
    const tue = cells.find((c) => c.day === "2026-12-22")!;
    expect(tue.items.map((o) => o.key)).toEqual(["Holiday", "at 09", "at 10", "at 11"]);
    expect(tue.more).toBe(2);
    expect(cells[0]).toMatchObject({ day: "2026-11-30", inMonth: false, items: [], more: 0 });
  });

  it("lists each day that holds something, all-day first", () => {
    const days = daysShown("week", "2026-12-22");
    const items = [occ("Call", timed("2026-12-24T11:00:00Z", "2026-12-24T12:00:00Z")), occ("Office closes", { date: "2026-12-24", until: "2026-12-25" })];
    expect(agendaDays(items, days, LONDON)).toEqual([{ day: "2026-12-24", items: [items[1], items[0]] }]);
  });
});

describe("words", () => {
  it("says the range shown", () => {
    expect(rangeText("week", "2026-12-23", daysShown("week", "2026-12-23"))).toBe("21–27 Dec 2026");
    expect(rangeText("week", "2026-12-01", daysShown("week", "2026-12-01"))).toBe("30 Nov – 6 Dec 2026");
    expect(rangeText("week", "2026-12-30", daysShown("week", "2026-12-30"))).toBe("28 Dec 2026 – 3 Jan 2027");
    expect(rangeText("day", "2026-12-22", ["2026-12-22"])).toBe("Tue 22 Dec 2026");
    expect(rangeText("month", "2026-12-22", daysShown("month", "2026-12-22"))).toBe("December 2026");
  });

  it("says when an event is, with the time where it was made", () => {
    expect(whenText(timed("2026-12-22T11:00:00Z", "2026-12-22T12:00:00Z"), LONDON)).toBe("Tue 22 Dec · 11:00–12:00");
    expect(whenText(timed("2026-12-22T14:00:00Z", "2026-12-22T15:00:00Z", NEW_YORK), LONDON)).toBe("Tue 22 Dec · 14:00–15:00 (09:00 New York)");
    expect(whenText({ date: "2026-12-25", until: "2026-12-26" }, LONDON)).toBe("Fri 25 Dec · All day");
    expect(whenText({ date: "2026-12-25", until: "2026-12-28" }, LONDON)).toBe("Fri 25 Dec – Sun 27 Dec · All day");
    expect(whenText(timed("2026-12-22T22:00:00Z", "2026-12-23T02:00:00Z"), LONDON)).toBe("Tue 22 Dec 22:00 – Wed 23 Dec 02:00");
  });
});

describe("the form's times", () => {
  it("goes there and back for timed and all-day events", () => {
    const w = timed("2026-12-22T14:00:00.000Z", "2026-12-22T15:30:00.000Z", NEW_YORK);
    expect(draftOf(w, NEW_YORK)).toEqual({ allDay: false, from: "2026-12-22", fromTime: "09:00", to: "2026-12-22", toTime: "10:30" });
    expect(whenOf(draftOf(w, NEW_YORK), NEW_YORK)).toEqual({ when: w });
    const d = { date: "2026-12-25", until: "2026-12-27" };
    expect(whenOf(draftOf(d, LONDON), LONDON)).toEqual({ when: d });
  });

  it("starts a new event an hour long, running into the next day late at night", () => {
    expect(draftAt("2026-12-22", 23 * 60 + 30)).toEqual({ allDay: false, from: "2026-12-22", fromTime: "23:30", to: "2026-12-23", toTime: "00:30" });
    expect(draftAt("2026-12-22", null)).toMatchObject({ allDay: true, from: "2026-12-22", to: "2026-12-22" });
  });

  it("refuses an event that ends before it starts, in words", () => {
    expect(whenOf({ allDay: false, from: "2026-12-22", fromTime: "10:00", to: "2026-12-22", toTime: "10:00" }, LONDON)).toEqual({ said: "It has to end after it starts." });
    expect(whenOf({ allDay: true, from: "2026-12-22", fromTime: "", to: "2026-12-21", toTime: "" }, LONDON)).toEqual({ said: "It has to end on or after the day it starts." });
    expect(whenOf({ allDay: false, from: "", fromTime: "10:00", to: "2026-12-22", toTime: "11:00" }, LONDON)).toEqual({ said: "Say when it starts and ends." });
  });
});

describe("dragging", () => {
  const LONDON = "Europe/London";
  const timed: When = { start: "2026-12-22T09:00:00Z", end: "2026-12-22T10:00:00Z", zone: LONDON };

  it("snaps to quarter hours", () => {
    expect([snapped(7), snapped(8), snapped(-8), snapped(-7), snapped(52)]).toEqual([0, 15, -15, 0, 45]);
  });

  it("moves a timed event whole, keeping how long it is and its zone", () => {
    expect(shifted(timed, 1, 90, LONDON)).toEqual({ start: "2026-12-23T10:30:00.000Z", end: "2026-12-23T11:30:00.000Z", zone: LONDON });
    expect(shifted(timed, 0, 15 * 60, LONDON)).toEqual({ start: "2026-12-23T00:00:00.000Z", end: "2026-12-23T01:00:00.000Z", zone: LONDON });
    expect(shifted(timed, 0, -10 * 60, LONDON)).toEqual({ start: "2026-12-21T23:00:00.000Z", end: "2026-12-22T00:00:00.000Z", zone: LONDON });
  });

  it("keeps the wall-clock time across a clock change", () => {
    const before: When = { start: "2026-03-28T09:00:00Z", end: "2026-03-28T10:00:00Z" };
    expect(shifted(before, 1, 0, LONDON)).toEqual({ start: "2026-03-29T08:00:00.000Z", end: "2026-03-29T09:00:00.000Z" });
  });

  it("pulls only the end, never shorter than a quarter hour", () => {
    expect(shifted(timed, 0, 45, LONDON, "end")).toEqual({ start: "2026-12-22T09:00:00.000Z", end: "2026-12-22T10:45:00.000Z", zone: LONDON });
    expect(shifted(timed, 0, -120, LONDON, "end")).toEqual({ start: "2026-12-22T09:00:00.000Z", end: "2026-12-22T09:15:00.000Z", zone: LONDON });
  });

  it("moves all-day events by days, and their end no earlier than a day", () => {
    const allDay: When = { date: "2026-12-24", until: "2026-12-26" };
    expect(shifted(allDay, 3, 0, LONDON)).toEqual({ date: "2026-12-27", until: "2026-12-29" });
    expect(shifted(allDay, 2, 0, LONDON, "end")).toEqual({ date: "2026-12-24", until: "2026-12-28" });
    expect(shifted(allDay, -5, 0, LONDON, "end")).toEqual({ date: "2026-12-24", until: "2026-12-25" });
  });
});

describe("dragging across zones", () => {
  it("steps on the viewer's clock and keeps the event's own zone", () => {
    const nyc: When = { start: "2026-03-28T14:00:00Z", end: "2026-03-28T15:00:00Z", zone: "America/New_York" };
    expect(shifted(nyc, 1, 0, "Europe/London")).toEqual({ start: "2026-03-29T13:00:00.000Z", end: "2026-03-29T14:00:00.000Z", zone: "America/New_York" });
  });

  it("tells the same time however it is written", () => {
    const at: When = { start: "2026-12-22T09:00:00Z", end: "2026-12-22T10:00:00Z", zone: "Europe/London" };
    expect(sameWhen(at, { start: "2026-12-22T09:00:00.000Z", end: "2026-12-22T10:00:00.000Z" })).toBe(true);
    expect(sameWhen(at, { ...at, zone: "America/New_York" })).toBe(false);
    expect(sameWhen(at, { ...at, end: "2026-12-22T10:15:00Z" })).toBe(false);
    expect(sameWhen({ date: "2026-12-24", until: "2026-12-25" }, { date: "2026-12-24", until: "2026-12-25" })).toBe(true);
    expect(sameWhen({ date: "2026-12-24", until: "2026-12-25" }, at)).toBe(false);
  });
});
