import { describe, expect, it } from "vitest";
import { apply, sortedSessions } from "./sessions";
import type { DeskEvent, Session } from "./types";

const session = (id: string, over: Partial<Session> = {}): Session =>
  ({ id, name: id, state: "idle", updatedAt: "2026-12-24T09:00:00Z", ...over }) as Session;
const snapshot = (...sessions: Session[]): DeskEvent => ({ type: "snapshot", sessions, restore: [], rooms: [] });

describe("an engine's sessions", () => {
  it("are what its snapshot has, then as each event changes them", () => {
    const first = apply({}, snapshot(session("a"), session("b")));
    const changed = apply(first, { type: "session", session: session("a", { state: "working" }) });
    expect(changed.a?.state).toBe("working");
    expect(Object.keys(apply(changed, { type: "removed", id: "b" }))).toEqual(["a"]);
    expect(Object.keys(apply(changed, snapshot(session("c"))))).toEqual(["c"]);
    expect(first.a?.state).toBe("idle");
  });

  it("are told apart by the machine they run on", () => {
    const local = apply({}, snapshot(session("a")));
    const both = apply(local, snapshot(session("a", { machine: "m1" })), "m1");
    expect(Object.keys(both)).toEqual(["a", "m1/a"]);
    expect(Object.keys(apply(both, snapshot(), "m1"))).toEqual(["a"]);
  });

  it("are listed with what waits on the person first, then the latest", () => {
    const sessions = apply({}, snapshot(
      session("idle"),
      session("done", { state: "done" }),
      session("old", { state: "working", updatedAt: "2026-12-24T08:00:00Z" }),
      session("background", { state: "done", background: { count: 1, since: "2026-12-24T09:00:00Z" } }),
      session("blocked", { state: "blocked" }),
    ));
    expect(sortedSessions(sessions).map((s) => s.id)).toEqual(["blocked", "background", "old", "done", "idle"]);
  });
});
