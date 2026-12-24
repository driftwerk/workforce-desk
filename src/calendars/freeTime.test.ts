import { describe, expect, it } from "vitest";
import type { Calendar, FreeAnswer } from "./api";
import { cardAsk, cardDays, endedText, freeAskOf, pickedSpan, scopeOf, spanText, strips, targetOf, type CardAsk } from "./freeTime";

const ID = "0b8f6d1e-2c3a-4b5d-8e9f-0a1b2c3d4e5f";
const OTHER = "1c9a7e2f-3d4b-4c6e-9f0a-1b2c3d4e5f60";

const good = {
  from: "2026-12-24T00:00:00+00:00",
  to: "2026-12-25T00:00:00+00:00",
  zone: "Europe/London",
  minutes: "60",
  day_start: "09:00",
  day_end: "17:00",
  people: "Sam@Example.com,lee@example.com,sam@example.com",
  calendar: `google:${ID}`,
  title: "Team time",
};

const asked = (over: Record<string, string> = {}): CardAsk => {
  const ask = cardAsk({ ...good, ...over });
  if ("said" in ask) throw new Error(ask.said);
  return ask;
};

function cal(id: string, over: Partial<Calendar> = {}): Calendar {
  return { id, name: id, colour: 1, shown: true, writable: true, position: 0, source: { kind: "desk" }, where: "Desk calendar", group: "Desk", ...over };
}

const answer = (over: Partial<FreeAnswer> = {}): FreeAnswer => ({
  slots: [
    { start: "2026-12-24T10:00:00Z", end: "2026-12-24T11:00:00Z" },
    { start: "2026-12-24T14:00:00Z", end: "2026-12-24T15:00:00Z" },
  ],
  day_start: "09:00",
  day_end: "17:00",
  busy: [
    { start: "2026-12-24T08:00:00Z", end: "2026-12-24T09:30:00Z", title: "Standup", calendar: "work" },
    { start: "2026-12-24T16:00:00Z", end: "2026-12-24T20:00:00Z", title: "Wrap-up", calendar: "work" },
    { start: "2026-12-25T10:00:00Z", end: "2026-12-25T11:00:00Z", title: "Tomorrow", calendar: "work" },
  ],
  teammates: [
    { email: "sam@example.com", busy: [{ start: "2026-12-24T13:00:00Z", end: "2026-12-24T14:00:00Z" }] },
    { email: "lee@example.com", busy: [], problem: "Google can't see when lee@example.com is busy, so they aren't counted." },
  ],
  problems: [],
  ...over,
});

describe("what a card asks", () => {
  it("reads its directive's attributes, each address once", () => {
    expect(asked()).toEqual({
      from: "2026-12-24T00:00:00.000Z",
      to: "2026-12-25T00:00:00.000Z",
      zone: "Europe/London",
      weekends: false,
      minutes: 60,
      day_start: "09:00",
      day_end: "17:00",
      people: ["sam@example.com", "lee@example.com"],
      calendar: ID,
      title: "Team time",
    });
    expect(asked({ minutes: "", people: "", calendar: "", title: "", day_start: "", day_end: "", weekends: "true", calendars: `${ID},${OTHER}` })).toEqual({
      from: "2026-12-24T00:00:00.000Z",
      to: "2026-12-25T00:00:00.000Z",
      zone: "Europe/London",
      weekends: true,
      minutes: 60,
      people: [],
      calendars: [ID, OTHER],
    });
  });

  it.each([
    [{ from: "soon" }, "it doesn’t say when."],
    [{ to: "2026-12-23T00:00:00Z" }, "it ends before it starts."],
    [{ zone: "Mars/Olympus" }, "“Mars/Olympus” isn’t a time zone Desk knows."],
    [{ to: "2027-01-02T00:00:00Z" }, "it asks for more than 7 days."],
    [{ minutes: "2" }, "it asks for free time of under 5 minutes or over a day."],
    [{ minutes: "12.5" }, "it asks for free time of under 5 minutes or over a day."],
    [{ day_start: "9am" }, "its working hours aren’t times like 09:00."],
    [{ day_start: "17:00", day_end: "09:00" }, "its working day ends before it starts."],
    [{ people: "sam" }, "“sam” isn’t an email address."],
    [{ people: Array.from({ length: 21 }, (_, i) => `p${i}@example.com`).join(",") }, "it names more than 20 people."],
    [{ calendar: "google:primary" }, "the calendar it names isn’t one."],
    [{ view: "family" }, "the calendars it names aren’t ones."],
    [{ title: "x".repeat(201) }, "its title is over 200 characters."],
  ])("refuses %j in words", (over, why) => {
    expect(cardAsk({ ...good, ...over })).toEqual({ said: `This free-time card can’t be drawn: ${why}` });
  });

  it("asks the hub for its free time without its hold's calendar and title", () => {
    expect(freeAskOf(asked())).toEqual({
      from: "2026-12-24T00:00:00.000Z",
      to: "2026-12-25T00:00:00.000Z",
      zone: "Europe/London",
      weekends: false,
      minutes: 60,
      day_start: "09:00",
      day_end: "17:00",
      people: ["sam@example.com", "lee@example.com"],
    });
  });

  it("covers its days in its zone, weekdays unless weekends are asked for", () => {
    const week = { from: "2026-12-21T00:00:00Z", to: "2026-12-28T00:00:00Z", zone: "Europe/London" };
    expect(cardDays({ ...week, weekends: false })).toEqual(["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25"]);
    expect(cardDays({ ...week, weekends: true })).toHaveLength(7);
    expect(cardDays({ from: "2026-12-24T05:00:00Z", to: "2026-12-25T05:00:00Z", zone: "America/New_York", weekends: false })).toEqual(["2026-12-24"]);
  });
});

describe("the strips", () => {
  const work = cal("work", { name: "Work", colour: 3 });
  const before = Date.parse("2026-12-24T08:00:00Z");

  it("draw a row for you and each teammate, clipped to the working day", () => {
    const [strip, ...more] = strips(asked(), answer(), [work], before);
    expect(more).toEqual([]);
    expect(strip!.name).toBe("Thu 24 December");
    expect(strip!.hours.map((h) => h.label)).toEqual(["09", "10", "11", "12", "13", "14", "15", "16"]);
    expect(strip!.hours[1]!.left).toBe(12.5);
    const [you, sam, lee] = strip!.rows;
    expect(you).toEqual({
      who: "You",
      sub: "1 calendar",
      spans: [
        { left: 0, width: 6.25, title: "Standup · Work", colour: 3 },
        { left: 87.5, width: 12.5, title: "Wrap-up · Work", colour: 3 },
      ],
    });
    expect(sam).toEqual({ who: "sam@example.com", sub: "from Google", spans: [{ left: 50, width: 12.5, title: "Busy" }] });
    expect(lee).toEqual({ who: "lee@example.com", sub: "Google can’t see", spans: [] });
    expect(strip!.picks.map((p) => [p.label, p.left, p.width, p.aria])).toEqual([
      ["10:00", 12.5, 12.5, "Free for everyone, 10:00–11:00"],
      ["14:00", 62.5, 12.5, "Free for everyone, 14:00–15:00"],
    ]);
  });

  it("are the same strips and rows, empty, before the hub answers", () => {
    const [strip] = strips(asked(), null, [work], before);
    expect(strip!.rows.map((r) => [r.who, r.spans.length])).toEqual([
      ["You", 0],
      ["sam@example.com", 0],
      ["lee@example.com", 0],
    ]);
    expect(strip!.rows[1]!.sub).toBe("");
    expect(strip!.picks).toEqual([]);
  });

  it("offer only the free times still to come, and say Free alone without teammates", () => {
    const [strip] = strips(asked({ people: "" }), answer({ teammates: [] }), [work], Date.parse("2026-12-24T12:00:00Z"));
    expect(strip!.picks.map((p) => p.aria)).toEqual(["Free, 14:00–15:00"]);
  });

  it("follow the hours the hub used", () => {
    const [strip] = strips(asked(), answer({ day_start: "08:30", day_end: "12:00" }), [work], before);
    expect(strip!.hours.map((h) => h.label)).toEqual(["09", "10", "11"]);
    expect(strip!.rows[0]!.spans).toEqual([{ left: 0, width: (60 / 210) * 100, title: "Standup · Work", colour: 3 }]);
  });
});

describe("holding a time", () => {
  it("makes the card's minutes from the start of the time picked", () => {
    expect(pickedSpan({ start: "2026-12-24T14:00:00Z", end: "2026-12-24T17:00:00Z" }, 45)).toEqual({ start: "2026-12-24T14:00:00Z", end: "2026-12-24T14:45:00.000Z" });
    expect(spanText({ start: "2026-12-24T14:00:00Z", end: "2026-12-24T14:45:00Z" }, "Europe/London")).toBe("Thu 24 December, 14:00–14:45");
  });

  it("writes to the card's calendar, else your first shown Google one, else your first you can write to", () => {
    const personal = cal("personal");
    const feed = cal("feed", { source: { kind: "ics", url: "https://example.org/f.ics", every_secs: 3600 } });
    const hidden = cal("hidden", { shown: false, source: { kind: "google", account: "home", calendar: "primary" } });
    const work = cal(ID, { source: { kind: "google", account: "work", calendar: "primary" } });
    const readOnly = cal(OTHER, { writable: false });
    expect(targetOf([personal, feed, hidden, work], ID)?.id).toBe(ID);
    expect(targetOf([personal, feed, hidden, work, readOnly], OTHER)?.id).toBe(ID);
    expect(targetOf([feed, personal, hidden], undefined)?.id).toBe("personal");
    expect(targetOf([feed], undefined)).toBeUndefined();
  });

  it("reads your calendars as the hub does", () => {
    const a = cal("a");
    const b = cal("b", { shown: false });
    const c = cal("c");
    expect(scopeOf({}, [a, b, c], []).map((x) => x.id)).toEqual(["a", "c"]);
    expect(scopeOf({ calendars: ["b"] }, [a, b, c], []).map((x) => x.id)).toEqual(["b"]);
    expect(scopeOf({ view: "v" }, [a, b, c], [{ id: "v", name: "Family", calendars: ["b", "c"] }]).map((x) => x.id)).toEqual(["c"]);
  });

  it("says how a change asked ended", () => {
    expect(endedText({ id: "a", state: "asking" }, "Held.")).toBeNull();
    expect(endedText({ id: "a", state: "done", said: null, undo_until: "2026-12-24T10:10:00Z" }, "Held.")).toEqual({ said: "Held.", undo: true });
    expect(endedText({ id: "a", state: "done", said: "Google can't bring it back.", undo_until: null }, "Held.")).toEqual({ said: "Held. Google can't bring it back.", undo: false });
    expect(endedText({ id: "a", state: "refused", said: "You said no, so it wasn't changed." }, "Held.")).toEqual({ said: "You said no, so it wasn't changed.", undo: false });
    expect(endedText({ id: "a", state: "undone" }, "Held.")).toEqual({ said: "Taken back.", undo: false });
    expect(endedText(null, "Held.")).toEqual({ said: "It wasn’t made.", undo: false });
  });
});
