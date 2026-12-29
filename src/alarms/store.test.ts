import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HubMessage } from "../chat/history";

const state = vi.hoisted(() => new Map<string, unknown>());
vi.mock("../restore/boot", () => ({
  deskState: { get: (k: string) => state.get(k), set: (k: string, v: unknown) => void state.set(k, v), remove: (k: string) => void state.delete(k) },
}));

const { useDesk } = await import("../hub/store");
const { useChat } = await import("../chat/store");
const { useSettings } = await import("../settings/store");
const { alarmsFrom, AWAY_KEY, dismiss, LATE_MS, LIVE_MS, raise, raiseLive, resetAlarms, restoreAlarms, RINGING_KEY, ringNow, ringsAloud, sentAway, snooze, SNOOZED_KEY, useAlarms } = await import("./store");
const { partsOf } = await import("./alarm");
const { headsUp, notifying, ringing } = await import("./alarm");
const { resetNeeds, useNeedsYou } = await import("../needs/store");

const NOW = Date.parse("2026-12-16T14:00:00Z");

const fired = (id: string, over: Partial<HubMessage> = {}): HubMessage => ({
  id,
  from: "assistant",
  text: "\u{1f514} Reminder: stretch",
  at: new Date(NOW - 60_000).toISOString(),
  mark: { delivery: "reminder", alarm: { name: "stretch" } },
  ...over,
});

const alarm = (id: string, over = {}) => ({ ...ringing({}, { id, kind: "reminder", agent: "Ada", agentKey: "dw/ada", text: "stretch", alarm: { name: "stretch" } }, NOW)!, ...over });

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  state.clear();
  resetAlarms();
  useDesk.setState({ detached: false });
  useChat.setState({ roster: [{ hubId: "dw", id: "ada", name: "Ada" } as never] });
  useSettings.setState({ agentAlarms: { "dw/ada": { sound: "tone_then_voice" } } });
  resetNeeds();
});

afterEach(() => vi.useRealTimers());

describe("what rings", () => {
  it("rings a firing as its agent's way, once, by its agent's name", () => {
    alarmsFrom("dw", "ada", [fired("m1"), fired("m2", { mark: { delivery: "reminder" } })], NOW);
    alarmsFrom("dw", "ada", [fired("m1")], NOW);
    expect(useAlarms.getState().ringing).toEqual([expect.objectContaining({ id: "dw/ada/m1", agent: "Ada", sound: "tone_then_voice", text: "\u{1f514} Reminder: stretch" })]);
  });

  it("rings a firing Desk only now hears of while it is recent, never an old one", () => {
    alarmsFrom("dw", "ada", [fired("late", { at: new Date(NOW - LATE_MS - 1).toISOString() }), fired("undated", { at: undefined })], NOW);
    expect(useAlarms.getState().ringing).toEqual([]);
  });

  it("rings an agent's notification by what it says, once, and never one no longer live", async () => {
    const notified = (id: string, at: number): HubMessage => ({
      id,
      from: "assistant",
      text: "\u{1f514} Notification: Merged\nAll three",
      at: new Date(at).toISOString(),
      mark: { delivery: "notification", notification: { id: `n-${id}`, title: "Merged", body: "All three", importance: "important", open: { session: "s-1" } } },
    });
    alarmsFrom("dw", "ada", [notified("n1", NOW - 60_000), notified("n2", NOW - LIVE_MS - 1)], NOW);
    alarmsFrom("dw", "ada", [notified("n1", NOW - 60_000)], NOW);
    await Promise.resolve();
    expect(useAlarms.getState().ringing).toEqual([
      expect.objectContaining({
        id: "dw/ada/n1",
        kind: "notification",
        name: "Merged",
        text: "All three",
        snoozes: 0,
        notice: { hubId: "dw", agentId: "ada", id: "n-n1", messageId: "n1", open: { session: "s-1" }, important: true, sentAt: NOW - 60_000 },
      }),
    ]);
  });

  it("marks a notification heard only after Desk was away as sent while it was, and keeps the mark", () => {
    const notified = (id: string, at: number): HubMessage => ({
      id,
      from: "assistant",
      text: "\u{1f514} Notification: Merged",
      at: new Date(at).toISOString(),
      mark: { delivery: "notification", notification: { id: `n-${id}`, title: "Merged" } },
    });
    const stop = restoreAlarms();
    alarmsFrom("dw", "ada", [notified("live", NOW - 60_000), notified("late", NOW - LATE_MS - 1), notified("day", NOW - 24 * 3_600_000 - 1)], NOW);
    alarmsFrom("dw", "ada", [notified("late", NOW - LATE_MS - 1)], NOW);
    const { away } = useAlarms.getState();
    expect(sentAway(away, "dw", "n-live")).toBe(false);
    expect(sentAway(away, "dw", "n-late")).toBe(true);
    expect(sentAway(away, "dw", "n-day")).toBe(true);
    expect(sentAway(away, "pw", "n-late")).toBe(false);
    expect(away).toHaveLength(2);
    expect(state.get(AWAY_KEY)).toEqual(away);
    stop();
    resetAlarms();
    restoreAlarms()();
    expect(useAlarms.getState().away).toEqual(away);
  });

  it("forgets a mark once History no longer keeps its notification", () => {
    state.set(AWAY_KEY, [{ key: "dw/old", sentAt: NOW - 31 * 24 * 3_600_000 }, { key: "dw/kept", sentAt: NOW - 2 * 3_600_000 }, { key: 7 }]);
    restoreAlarms()();
    alarmsFrom("dw", "ada", [{ id: "m", from: "assistant", text: "x", at: new Date(NOW - LATE_MS - 1).toISOString(), mark: { delivery: "notification", notification: { id: "new", title: "x" } } }], NOW);
    expect(useAlarms.getState().away.map((a) => a.key)).toEqual(["dw/kept", "dw/new"]);
  });

  it("rings nothing in a window other than the main one", () => {
    useDesk.setState({ detached: true });
    alarmsFrom("dw", "ada", [fired("m1")], NOW);
    expect(useAlarms.getState().ringing).toEqual([]);
  });

  it("keeps the newest first, and a firing ringing already rings once", () => {
    raise(alarm("a"));
    raise(alarm("b"));
    raise(alarm("a"));
    expect(useAlarms.getState().ringing.map((r) => r.id)).toEqual(["b", "a"]);
  });

  it("says a firing rings aloud only while it rings with a sound", () => {
    raise(alarm("a"));
    raise(alarm("quiet", { sound: "silent" }));
    expect([ringsAloud("a"), ringsAloud("quiet"), ringsAloud("other")]).toEqual([true, false, false]);
    dismiss("a");
    expect(ringsAloud("a")).toBe(false);
  });
});

describe("snoozing", () => {
  it("puts it off for its snooze, rings it again then, and stops offering it once its snoozes are spent", () => {
    raise(alarm("a", { snoozes: 2, snoozeMinutes: 5 }));
    snooze("a");
    expect(useAlarms.getState().ringing).toEqual([]);
    vi.advanceTimersByTime(5 * 60_000);
    expect(useAlarms.getState().ringing).toEqual([expect.objectContaining({ id: "a", snoozed: 1, at: NOW + 5 * 60_000 })]);
    snooze("a");
    vi.advanceTimersByTime(5 * 60_000);
    expect(useAlarms.getState().ringing[0]).toMatchObject({ snoozed: 2 });
    snooze("a");
    expect(useAlarms.getState().ringing).toHaveLength(1);
    expect(useAlarms.getState().snoozed).toEqual([]);
  });

  it("forgets one dismissed while snoozed: it never rings again", () => {
    raise(alarm("a"));
    raise(alarm("b"));
    snooze("a");
    snooze("b");
    dismiss("b");
    expect(useAlarms.getState().snoozed.map((s) => s.alarm.id)).toEqual(["a"]);
    vi.advanceTimersByTime(10 * 60_000);
    expect(useAlarms.getState().ringing.map((r) => r.id)).toEqual(["a"]);
    expect(state.has(SNOOZED_KEY)).toBe(false);
  });

  it("rings one brought back early now, once: its snooze timer never raises it again, even once it is dismissed", () => {
    raise(alarm("a", { snoozes: 2 }));
    raise(alarm("b"));
    snooze("a");
    snooze("b");
    vi.advanceTimersByTime(60_000);
    ringNow("a");
    expect(useAlarms.getState().ringing).toEqual([expect.objectContaining({ id: "a", snoozed: 1, at: NOW + 60_000 })]);
    expect(useAlarms.getState().snoozed.map((s) => s.alarm.id)).toEqual(["b"]);
    expect(state.get(SNOOZED_KEY)).toEqual([expect.objectContaining({ alarm: expect.objectContaining({ id: "b" }) })]);
    dismiss("a");
    vi.advanceTimersByTime(4 * 60_000);
    expect(useAlarms.getState().ringing.map((r) => r.id)).toEqual(["b"]);
  });

  it("brings back nothing for one no longer snoozed", () => {
    raise(alarm("a"));
    ringNow("a");
    ringNow("gone");
    expect(useAlarms.getState()).toMatchObject({ ringing: [expect.objectContaining({ id: "a", at: NOW })], snoozed: [] });
  });

  it("snoozes a trial for seconds, and never keeps one past Desk quitting", () => {
    const stop = restoreAlarms();
    raise(alarm("t", { trial: true }));
    expect(state.has(RINGING_KEY)).toBe(false);
    snooze("t");
    expect(state.has(SNOOZED_KEY)).toBe(false);
    vi.advanceTimersByTime(4_000);
    expect(useAlarms.getState().ringing).toEqual([expect.objectContaining({ id: "t", snoozed: 1 })]);
    stop();
  });

  it("keeps what is snoozed on this computer, and forgets it once it rings", () => {
    raise(alarm("a"));
    snooze("a");
    expect(state.get(SNOOZED_KEY)).toEqual([expect.objectContaining({ due: NOW + 5 * 60_000 })]);
    vi.advanceTimersByTime(5 * 60_000);
    expect(state.has(SNOOZED_KEY)).toBe(false);
  });

  it("takes up what was snoozed when Desk last ran: what fell due rings now, the rest when due, anything unreadable never", () => {
    state.set(SNOOZED_KEY, [
      { alarm: alarm("due", { snoozed: 1 }), due: NOW - 1_000 },
      { alarm: alarm("later"), due: NOW + 60_000 },
      { alarm: { id: "broken" }, due: NOW },
    ]);
    const stop = restoreAlarms();
    vi.advanceTimersByTime(0);
    expect(useAlarms.getState().ringing.map((r) => r.id)).toEqual(["due"]);
    vi.advanceTimersByTime(60_000);
    expect(useAlarms.getState().ringing.map((r) => r.id)).toEqual(["later", "due"]);
    stop();
  });

  it("keeps what rings on this computer, and takes it up again beside what rang meanwhile", () => {
    state.set(RINGING_KEY, [alarm("unanswered"), { id: "broken" }]);
    raise(alarm("new"));
    const stop = restoreAlarms();
    expect(useAlarms.getState().ringing.map((r) => r.id)).toEqual(["new", "unanswered"]);
    dismiss("new");
    expect(state.get(RINGING_KEY)).toEqual([expect.objectContaining({ id: "unanswered" })]);
    dismiss("unanswered");
    expect(state.has(RINGING_KEY)).toBe(false);
    stop();
    raise(alarm("after"));
    expect(state.has(RINGING_KEY)).toBe(false);
  });
});

describe("a notification kept or shown", () => {
  const notice = (id: string, sentAt: number, needs?: string) =>
    notifying({}, { id, hubId: "dw", agentId: "ada", agent: "Ada", agentKey: "dw/ada", messageId: id, notification: { id, title: id, ...(needs ? { needs } : {}) }, sentAt }, NOW)!;

  it("rings again after a restart only while it is live, and a heads-up never outlasts Desk", () => {
    state.set(RINGING_KEY, [notice("stale", NOW - LIVE_MS - 1), notice("fresh", NOW - 1_000), alarm("reminder")]);
    const stop = restoreAlarms(NOW);
    expect(useAlarms.getState().ringing.map((r) => r.id)).toEqual(["fresh", "reminder"]);
    raise(headsUp({ id: "x", place: { kind: "session", session: "s1" }, asks: true, from: "auth-fix", title: "auth-fix needs you", body: "" }, NOW));
    expect((state.get(RINGING_KEY) as { id: string }[]).map((r) => r.id)).toEqual(["fresh", "reminder"]);
    stop();
  });

  it("pops up a session waiting on you once: its heads-up gives way to its hub's notification of it, and to its own newer one", () => {
    const stop = restoreAlarms(NOW);
    const up = (id: string) => headsUp({ id, place: { kind: "session", session: "box/s1" }, asks: true, from: "auth-fix", title: "auth-fix needs you", body: "" }, NOW);
    raiseLive(up("blocked"), NOW);
    raiseLive(up("asking"), NOW + 2 * 60_000);
    expect(useAlarms.getState().ringing.map((r) => r.id)).toEqual(["heads-up:asking"]);
    raiseLive(notice("n1", NOW, "i1"), NOW + 4 * 60_000);
    expect(useAlarms.getState().ringing.map((r) => partsOf(r).map((p) => p.id))).toEqual([["n1", "heads-up:asking"]]);
    useNeedsYou.setState({ items: { dw: [{ id: "i1", state: "open", session: "s1" } as never] } });
    expect(useAlarms.getState().ringing.flatMap(partsOf).map((r) => r.id)).toEqual(["n1"]);
    raiseLive(up("again"), NOW + 6 * 60_000);
    expect(useAlarms.getState().ringing.flatMap(partsOf).map((r) => r.id)).toEqual(["n1"]);
    stop();
  });

  it("keeps a session's heads-up beside a notification that only tells of it", () => {
    const stop = restoreAlarms(NOW);
    const told = { ...notice("n1", NOW), notice: { ...notice("n1", NOW).notice!, open: { session: "s1" } } };
    raiseLive(told, NOW);
    raiseLive(headsUp({ id: "blocked", place: { kind: "session", session: "s1" }, asks: true, from: "auth-fix", title: "auth-fix needs you", body: "" }, NOW), NOW + 2 * 60_000);
    raiseLive({ ...told, id: "n2" }, NOW + 4 * 60_000);
    expect(useAlarms.getState().ringing).toHaveLength(1);
    expect(useAlarms.getState().ringing.flatMap(partsOf).map((r) => r.id).sort()).toEqual(["heads-up:blocked", "n1", "n2"]);
    stop();
  });

  it("is taken down once its item of Needs you is settled elsewhere, alone or together", () => {
    const stop = restoreAlarms(NOW);
    raiseLive(notice("a", NOW, "i1"), NOW);
    raiseLive(notice("b", NOW, "i2"), NOW + 1_000);
    raiseLive(notice("c", NOW, "i3"), NOW + 60_000);
    expect(useAlarms.getState().ringing.map((r) => [r.id, r.kind, partsOf(r).length])).toEqual([["a", "together", 3]]);
    useNeedsYou.setState({ items: { dw: [{ id: "i1", state: "answered" } as never, { id: "i2", state: "open" } as never, { id: "i3", state: "dismissed" } as never] } });
    expect(useAlarms.getState().ringing).toEqual([expect.objectContaining({ id: "a", together: { away: false, parts: [expect.objectContaining({ id: "b" })] } })]);
    stop();
  });
});
