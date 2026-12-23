import { describe, expect, it } from "vitest";
import { changeable, creating, deleting, moveScopesFor, scopesFor, updating, writableOf } from "./acting";
import type { Calendar, Occurrence } from "./api";

const cal = (id: string, over: Partial<Calendar> = {}): Calendar => ({
  id,
  name: id,
  colour: 1,
  shown: true,
  writable: true,
  position: 0,
  source: { kind: "desk" },
  where: "Desk calendar",
  group: "Desk",
  ...over,
});
const DESK = cal("plans");
const GOOGLE = cal("work", { source: { kind: "google", account: "work", calendar: "primary" } });
const MAC = cal("home", { source: { kind: "mac", source: "local", calendar: "Home" } });
const LINK = cal("hols", { source: { kind: "ics", url: "https://example.org/a.ics", every_secs: 3600 } });
const when = { start: "2026-12-22T09:00:00Z", end: "2026-12-22T10:00:00Z" };
const one: Occurrence = { key: "plans/e1", calendar: "plans", id: "e1", title: "Gym", when, busy: true, recurring: false, editable: true, revision: 2 };
const instance: Occurrence = { ...one, key: "work/g1_1", calendar: "work", id: "g1_1", series: "g1", occurrence: "2026-12-22T09:00:00Z", recurring: true, revision: undefined };

describe("changes", () => {
  it("are for calendars you can write to, never a calendar link's", () => {
    expect([DESK, GOOGLE, LINK, cal("ro", { writable: false })].map((c) => changeable(one, c))).toEqual([true, true, false, false]);
    expect(changeable({ editable: false }, DESK)).toBe(false);
    expect(changeable(one, undefined)).toBe(false);
    expect(writableOf([DESK, GOOGLE, LINK]).map((c) => c.id)).toEqual(["plans", "work"]);
  });

  it("offer 'this and following' everywhere but Google", () => {
    expect(scopesFor(DESK)).toEqual(["this", "following", "all"]);
    expect(scopesFor(GOOGLE)).toEqual(["this", "all"]);
  });

  it("move every occurrence everywhere but in Apple Calendar", () => {
    expect(moveScopesFor(DESK)).toEqual(["this", "following", "all"]);
    expect(moveScopesFor(GOOGLE)).toEqual(["this", "all"]);
    expect(moveScopesFor(MAC)).toEqual(["this", "following"]);
  });

  it("name the event, its series and which of its occurrences", () => {
    expect(creating("plans", { title: "Gym", when })).toEqual({ create: { calendar: "plans", title: "Gym", when } });
    expect(updating(one, { when })).toEqual({ update: { calendar: "plans", event: "e1", when, revision: 2 } });
    expect(updating(instance, { title: "Review" }, "all")).toEqual({
      update: { calendar: "work", event: "g1_1", series: "g1", title: "Review", scope: "all", occurrence: "2026-12-22T09:00:00Z" },
    });
    expect(deleting(instance)).toEqual({ delete: { calendar: "work", event: "g1_1", series: "g1", scope: "this", occurrence: "2026-12-22T09:00:00Z" } });
  });
});
