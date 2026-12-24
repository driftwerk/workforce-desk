import { describe, expect, it } from "vitest";
import type { HubAccount } from "../chat/types";
import { LIBRARY_FEATURE } from "./api";
import { besideOf, BUILTIN_FEEDS, composed, streamOf, togetherOf } from "./builtins";
import type { FeedState } from "./feeds";

const state = (frame: FeedState["frame"], over: Partial<FeedState> = {}): FeedState => ({
  frame,
  rows: frame?.rows.length ?? 0,
  fingerprint: "fp",
  error: null,
  grant: null,
  fetched_at: "2026-12-23T09:00:00Z",
  refreshing: false,
  sealed: false,
  missing: false,
  movedBy: ["floor"],
  ...over,
});

const TEAM = { id: "team", label: "Team" };

const SESSIONS = [
  { key: "name", label: "Who", type: "text" as const },
  { key: "since", label: "Since", type: "date" as const },
];

describe("the built-in feeds", () => {
  it("are known by the same ids on every hub", () => {
    expect(streamOf(BUILTIN_FEEDS.plans)).toBe("plans");
    expect(streamOf("d980b11e-0000-4000-8000-000000000101")).toBeUndefined();
    expect(streamOf(BUILTIN_FEEDS.agenda)).toBe("agenda");
  });

  it("show the agenda from this computer's hub alone, since your calendars are kept there", () => {
    expect(togetherOf(BUILTIN_FEEDS.sessions)).toBe("sessions");
    expect(togetherOf(BUILTIN_FEEDS.agenda)).toBeUndefined();
  });

  it("of this computer's hub show every other hub with a Library beside it", () => {
    const hub = (id: string, local = false) => ({ id, label: id, local }) as HubAccount;
    const s = {
      hubs: [hub("here", true), hub("team"), hub("old")],
      hubFeatures: { here: new Set([LIBRARY_FEATURE]), team: new Set([LIBRARY_FEATURE]), old: new Set<string>() },
    };
    expect(besideOf(s, "here").map((h) => h.id)).toEqual(["team"]);
    expect(besideOf(s, "team")).toEqual([]);
  });

  it("put every hub's rows together in the Floor's order", () => {
    const own = state({ columns: SESSIONS, rows: [["Fix the login loop", "2026-12-23T09:05:00Z"]] });
    const team = state({ columns: [...SESSIONS].reverse(), rows: [["2026-12-23T09:10:00Z", "Release notes"]] }, { refreshing: true });
    const both = composed("sessions", [
      { state: own, hub: null },
      { state: team, hub: TEAM },
    ]);
    expect(both?.frame?.rows).toEqual([
      ["Release notes", "2026-12-23T09:10:00Z"],
      ["Fix the login loop", "2026-12-23T09:05:00Z"],
    ]);
    expect(both).toMatchObject({ rows: 2, refreshing: true, movedBy: ["floor"], fingerprint: "fp" });
    const needs = composed("needs", [
      { state: own, hub: null },
      { state: team, hub: TEAM },
    ]);
    expect(needs?.frame?.rows.map((r) => r[0])).toEqual(["Fix the login loop", "Release notes"]);
  });

  it("tell apart what another hub names the same", () => {
    const columns = [
      { key: "label", label: "Plan", type: "text" as const },
      { key: "used", label: "Used", type: "number" as const },
    ];
    const plans = composed("plans", [
      { state: state({ columns, rows: [["Claude · Weekly", 40]] }), hub: null },
      { state: state({ columns, rows: [["Claude · Weekly", 70]] }), hub: TEAM },
      { state: state({ columns, rows: [["ChatGPT · Weekly", 10]], cut: true }), hub: { id: "lab", label: "Lab" } },
    ]);
    expect(plans?.frame).toEqual({
      columns,
      rows: [
        ["Claude · Weekly", 40],
        ["Claude · Weekly · Team", 70],
        ["ChatGPT · Weekly · Lab", 10],
      ],
      cut: true,
    });
  });

  it("show an error only when no hub has data, and this computer's absence as it is", () => {
    const team = { state: state({ columns: SESSIONS, rows: [["Release notes", "2026-12-23T09:10:00Z"]] }), hub: TEAM };
    const failed = state(null, { error: "The hub couldn't read what runs now just now." });
    expect(composed("sessions", [{ state: failed, hub: null }, team])).toMatchObject({ error: null, rows: 1, frame: { columns: SESSIONS } });
    expect(composed("sessions", [{ state: failed, hub: null }, { state: state(null, { error: "down" }), hub: TEAM }])).toBe(failed);
    expect(composed("sessions", [{ state: undefined, hub: null }, team])).toBeUndefined();
    const gone = state(null, { missing: true });
    expect(composed("sessions", [{ state: gone, hub: null }, team])).toBe(gone);
  });
  it("keep every hub's timeline lanes apart, and give another hub's links as this computer opens them", () => {
    const columns = [
      { key: "lane", label: "Lane", type: "text" as const },
      { key: "who", label: "Who", type: "text" as const },
      { key: "link", label: "Opens", type: "text" as const },
    ];
    const own = state({ columns, rows: [["agent:atlas", "Atlas", "desk://agent/atlas"]] });
    const team = state({
      columns,
      rows: [
        ["agent:atlas", "Atlas", "desk://agent/atlas"],
        ["session:s1", "Fix the login", "desk://session/6f1c2a4e-0b7d-4c55-9a51-3d2e8f9b1c07"],
      ],
    });
    expect(composed("timeline", [{ state: own, hub: null }, { state: team, hub: TEAM }])?.frame?.rows).toEqual([
      ["agent:atlas", "Atlas", "desk://agent/atlas"],
      ["agent:atlas · Team", "Atlas · Team", "desk://agent/team/atlas"],
      ["session:s1 · Team", "Fix the login · Team", null],
    ]);
  });

  it("put every hub's activity together as each gives it, its links opened here", () => {
    const columns = [
      { key: "at", label: "When", type: "date" as const },
      { key: "who", label: "Who", type: "text" as const },
      { key: "link", label: "Opens", type: "text" as const },
    ];
    const own = state({ columns, rows: [["2026-12-23T09:00:00Z", "Atlas", "desk://ticket/6f1c2a4e-0b7d-4c55-9a51-3d2e8f9b1c07"]] });
    const team = state({
      columns,
      rows: [
        ["2026-12-23T09:05:00Z", "Scout", "desk://room/6f1c2a4e-0b7d-4c55-9a51-3d2e8f9b1c07/msg/11111111-2222-4333-8444-555555555555"],
        ["2026-12-23T09:06:00Z", "Scout", "https://example.com/run/1"],
      ],
    });
    expect(composed("activity", [{ state: own, hub: null }, { state: team, hub: TEAM }])?.frame?.rows).toEqual([
      ["2026-12-23T09:00:00Z", "Atlas", "desk://ticket/6f1c2a4e-0b7d-4c55-9a51-3d2e8f9b1c07"],
      ["2026-12-23T09:05:00Z", "Scout", null],
      ["2026-12-23T09:06:00Z", "Scout", "https://example.com/run/1"],
    ]);
  });
});
