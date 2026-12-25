import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HubMessage } from "../chat/history";
import type { HubAccount } from "../chat/types";
import { notice, NoticesHub } from "../testing/noticesHub";

const state = vi.hoisted(() => new Map<string, unknown>());
vi.mock("../restore/boot", () => ({
  deskState: { get: (k: string) => state.get(k), set: (k: string, v: unknown) => void state.set(k, v), remove: (k: string) => void state.delete(k) },
}));
const hubs = vi.hoisted(() => new Map<string, NoticesHub>());
vi.mock("../hub/client", async (original) => ({
  ...(await original<typeof import("../hub/client")>()),
  hubCall: vi.fn(async (hub: { id: string }, method: string, path: string, body?: unknown) => hubs.get(hub.id)!.answer(method, path, body)),
}));

const { useChat } = await import("../chat/store");
const { useDesk } = await import("../hub/store");
const { useHost } = await import("../shell/host");
const { alarmsFrom, AWAY_TRIES, COALESCE_MS, heardLive, LATE_MS, LIVE_MS, resetAlarms, sayAway, useAlarms } = await import("../alarms/store");
const { resetNeeds, useNeedsYou } = await import("../needs/store");
const { notifying } = await import("../alarms/alarm");
const { raise, snooze } = await import("../alarms/store");
const { answer, noticesMoved, resetNotices, useNotices } = await import("./sync");

const NOW = Date.parse("2026-12-18T14:00:00Z");
const dw = { id: "dw", url: "http://dw", label: "DW", local: true } as HubAccount;
const pw = { id: "pw", url: "http://pw", label: "PW", local: false } as HubAccount;
let hub: NoticesHub;
const settled = () => act(async () => new Promise((r) => setTimeout(r, 0)));

/** The message notification `id`, sent `at`, is in your conversation. */
const saved = (id: string, at: number, over: { needs?: string; importance?: "important" } = {}): HubMessage => ({
  id: `m-${id}`,
  from: "assistant",
  text: `\u{1f514} Notification: ${id}`,
  at: new Date(at).toISOString(),
  mark: { delivery: "notification", notification: { id, title: `Notification ${id}`, ...over } },
});

/** This computer drains notification `id`, sent `at`, as hub `on` saved it. */
const drained = async (id: string, at: number, over: { needs?: string; importance?: "important" } = {}, on = hub) => {
  if (!on.notices.some((n) => n.id === id)) on.notices.push(notice(id, at));
  alarmsFrom(on.ref.id, "ada", [saved(id, at, over)], NOW);
  await settled();
};

const shown = () => useAlarms.getState().ringing.map((r) => ({ id: r.notice?.id, sound: r.sound }));

beforeEach(() => {
  state.clear();
  resetNeeds();
  hub = new NoticesHub(dw);
  hubs.set("dw", hub);
  resetAlarms();
  resetNotices();
  useDesk.setState({ detached: false });
  useHost.setState({ computerName: "Desk Mac" });
  useChat.setState({ hubs: [dw], roster: [{ hubId: "dw", id: "ada", name: "Ada" } as never], hubFeatures: { dw: new Set(["desk.notices"]) } });
});
afterEach(() => vi.useRealTimers());

describe("two computers", () => {
  it("closes here what was dismissed on the other, once the hub says so", async () => {
    await drained("n1", NOW - 60_000);
    expect(shown()).toEqual([{ id: "n1", sound: "tone" }]);
    hub.act("n1", "dismissed", "Studio Mac");
    noticesMoved(dw);
    await settled();
    expect(shown()).toEqual([]);
    expect(useNotices.getState().unseen).toEqual({ dw: 0 });
  });

  it("tells the hub what was done here, by this computer's name, and the other never shows it", async () => {
    await drained("n1", NOW - 60_000);
    answer(useAlarms.getState().ringing[0]!.id, "dismissed");
    await settled();
    expect(shown()).toEqual([]);
    expect(hub.notices[0]).toMatchObject({ state: "dismissed", acted_on: "Desk Mac" });
    resetAlarms();
    await drained("n1", NOW - 60_000);
    expect(shown()).toEqual([]);
  });

  it("closes here what was dismissed on the other at the next drain, when the signal never came", async () => {
    await drained("n1", NOW - 60_000);
    hub.act("n1", "dismissed", "Studio Mac");
    alarmsFrom("dw", "ada", [{ id: "m-x", from: "assistant", text: "Hello", at: new Date(NOW).toISOString() }], NOW);
    await settled();
    expect(shown()).toEqual([]);
  });

  it("closes here what was deleted from History on the other, and never pops up what was deleted before it was drained", async () => {
    await drained("n1", NOW - 60_000);
    hub.removed.add("n1");
    noticesMoved(dw);
    await settled();
    expect(shown()).toEqual([]);
    resetAlarms();
    await drained("n1", NOW - 60_000);
    expect(shown()).toEqual([]);
  });

  it("leaves what is unanswered showing on both", async () => {
    await drained("n1", NOW - 60_000);
    noticesMoved(dw);
    await settled();
    expect(shown()).toEqual([{ id: "n1", sound: "tone" }]);
  });
});

describe("a notification Desk hears of", () => {
  it("pops up on its own only while it is live: never one older, and never as missed", async () => {
    await drained("now", NOW - LIVE_MS + 1_000);
    await drained("older", NOW - LIVE_MS - 1_000);
    await drained("day", NOW - 24 * 3_600_000);
    expect(shown()).toEqual([{ id: "now", sound: "tone" }]);
  });

  it("pops up when it is being delivered, whatever its hub's clock says", async () => {
    heardLive("dw/ada/m-skewed", NOW);
    await drained("skewed", NOW - 10 * 60_000);
    expect(shown()).toEqual([{ id: "skewed", sound: "tone" }]);
  });

  it("never pops up for an item of your Needs you list settled since", async () => {
    useNeedsYou.setState({ items: { dw: [{ id: "i1", state: "answered" } as never] } });
    await drained("n1", NOW - 60_000, { needs: "i1" });
    expect(shown()).toEqual([]);
  });

  it("still pops up when its hub can't say how it stands", async () => {
    hub.down = true;
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await drained("n1", NOW - 60_000);
    expect(shown()).toEqual([{ id: "n1", sound: "tone" }]);
  });

  it("pops up once however often it is drained, and never again once Desk restarts", async () => {
    await drained("n1", NOW - 60_000);
    await drained("n1", NOW - 60_000);
    expect(shown()).toHaveLength(1);
    resetAlarms();
    await drained("n1", NOW - 60_000);
    expect(shown()).toEqual([]);
  });

  it("pops up with those that came within moments of it, as one whose titles each open their own", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    await drained("a", NOW - 1_000, { importance: "important" });
    vi.setSystemTime(NOW + 1_000);
    await drained("b", NOW - 1_000, { importance: "important" });
    vi.setSystemTime(NOW + 2_500);
    await drained("c", NOW - 1_000, { importance: "important" });
    expect(useAlarms.getState().ringing).toEqual([
      expect.objectContaining({ kind: "together", name: "3 things need you", together: { away: false, parts: [expect.objectContaining({ id: "dw/ada/m-a" }), expect.objectContaining({ id: "dw/ada/m-b" }), expect.objectContaining({ id: "dw/ada/m-c" })] } }),
    ]);
    vi.setSystemTime(NOW + 2_500 + COALESCE_MS + 1);
    await drained("d", NOW - 1_000);
    expect(useAlarms.getState().ringing.map((r) => r.kind)).toEqual(["notification", "together"]);
  });

  it("says what came together is new for you, not that it needs you, when some of it is only news", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    await drained("a", NOW - 1_000, { importance: "important" });
    vi.setSystemTime(NOW + 1_000);
    await drained("b", NOW - 1_000);
    expect(useAlarms.getState().ringing).toEqual([expect.objectContaining({ kind: "together", name: "2 new for you" })]);
  });
});

describe("what came while Desk was away", () => {
  let other: NoticesHub;
  beforeEach(() => {
    other = new NoticesHub(pw);
    hubs.set("pw", other);
    useChat.setState({ hubs: [dw, pw], hubFeatures: { dw: new Set(["desk.notices"]), pw: new Set(["desk.notices"]) } });
  });

  it("waits, as missed, what is delivered long after its hub says it was sent", async () => {
    heardLive("dw/ada/m-late", NOW);
    await drained("late", NOW - LATE_MS - 60_000, { importance: "important" });
    expect(shown()).toEqual([]);
    await sayAway(NOW);
    expect(useAlarms.getState().ringing).toEqual([expect.objectContaining({ name: "While you were away: 1 thing needs you" })]);
  });

  it("pops up once, across every hub, naming only what still waits on you", async () => {
    const hours = (n: number) => NOW - n * 3_600_000;
    useNeedsYou.setState({ items: { dw: [{ id: "open", state: "open" } as never, { id: "answered", state: "answered" } as never] }, reads: { dw: null } });
    await drained("blocking", hours(3), { needs: "open" });
    await drained("settled", hours(2), { needs: "answered" });
    await drained("gone", hours(2), { needs: "missing" });
    await drained("plain", hours(1));
    await drained("loud", hours(1), { importance: "important" }, other);
    await drained("seen", hours(1), { importance: "important" }, other);
    other.act("seen", "seen", "Studio Mac");
    expect(shown()).toEqual([]);
    await sayAway(NOW);
    expect(useAlarms.getState().ringing).toEqual([
      expect.objectContaining({
        kind: "together",
        name: "While you were away: 2 things need you",
        together: { away: true, parts: [expect.objectContaining({ id: "pw/ada/m-loud" }), expect.objectContaining({ id: "dw/ada/m-blocking" })] },
      }),
    ]);
    await drained("later", hours(1), { importance: "important" });
    await sayAway(NOW);
    expect(useAlarms.getState().ringing).toHaveLength(1);
    expect(useAlarms.getState().ringing[0]!.together!.parts).toHaveLength(3);
  });

  it("looks again, a few times, at what a hub couldn't say how it stands of, and never pops it again after a restart", async () => {
    other.down = true;
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await drained("loud", NOW - 3_600_000, { importance: "important" }, other);
    await drained("mine", NOW - 3_600_000, { importance: "important" });
    await sayAway(NOW);
    expect(useAlarms.getState().ringing[0]!.together!.parts.map((p) => p.id)).toEqual(["dw/ada/m-mine"]);
    other.down = false;
    await sayAway(NOW);
    expect(useAlarms.getState().ringing[0]!.together!.parts.map((p) => p.id)).toEqual(["dw/ada/m-mine", "pw/ada/m-loud"]);
    resetAlarms();
    other.down = true;
    await drained("louder", NOW - 3_600_000, { importance: "important" }, other);
    for (let i = 0; i < AWAY_TRIES + 1; i++) await sayAway(NOW);
    other.down = false;
    await sayAway(NOW);
    expect(useAlarms.getState().ringing).toEqual([]);
    resetAlarms();
    other.down = false;
    await drained("loud", NOW - 3_600_000, { importance: "important" }, other);
    await sayAway(NOW);
    expect(useAlarms.getState().ringing).toEqual([]);
  });
});

describe("a reminder kept in History", () => {
  /** The message reminder `name` rang with, its hub keeping it as `row`. */
  const rang = (name: string, row?: string): HubMessage => ({
    id: `m-${name}`,
    from: "assistant",
    text: `\u{1f514} Reminder: ${name}`,
    at: new Date(NOW).toISOString(),
    mark: { delivery: "reminder", alarm: { name, ...(row ? { notice: row } : {}) } },
  });

  it("tells its hub when it is dismissed, and closes when answered on the other computer", async () => {
    hub.notices.push(notice("r1", NOW, { kind: "reminder" }), notice("r2", NOW, { kind: "reminder" }));
    alarmsFrom("dw", "ada", [rang("stretch", "r1"), rang("water", "r2")], NOW);
    await settled();
    const ringing = useAlarms.getState().ringing;
    expect(ringing.map((r) => r.historyRow?.id).sort()).toEqual(["r1", "r2"]);
    answer(ringing.find((r) => r.historyRow?.id === "r1")!.id, "dismissed");
    await settled();
    expect(hub.notices[0]).toMatchObject({ state: "dismissed", acted_on: "Desk Mac" });
    hub.act("r2", "opened", "Studio Mac");
    noticesMoved(dw);
    await settled();
    expect(useAlarms.getState().ringing).toEqual([]);
  });

  it("closes while snoozed once deleted on the other computer, and never rings here once answered there", async () => {
    hub.notices.push(notice("r1", NOW, { kind: "reminder" }), notice("r2", NOW, { kind: "reminder" }));
    alarmsFrom("dw", "ada", [rang("stretch", "r1")], NOW);
    await settled();
    snooze(useAlarms.getState().ringing[0]!.id, NOW);
    expect(useAlarms.getState().snoozed).toHaveLength(1);
    hub.removed.add("r1");
    noticesMoved(dw);
    await settled();
    expect(useAlarms.getState().snoozed).toEqual([]);
    hub.act("r2", "dismissed", "Studio Mac");
    alarmsFrom("dw", "ada", [rang("water", "r2")], NOW);
    await settled();
    expect(useAlarms.getState().ringing).toEqual([]);
  });

  it("is told nowhere when its hub kept none", async () => {
    alarmsFrom("dw", "ada", [rang("stretch")], NOW);
    answer(useAlarms.getState().ringing[0]!.id, "dismissed");
    await settled();
    expect(hub.calls).toEqual([]);
  });
});

describe("a test notification", () => {
  it("is never told to the hub", async () => {
    const r = notifying({}, { id: "try", hubId: "dw", agentId: "ada", agent: "Ada", agentKey: "dw/ada", messageId: "", notification: { id: "", title: "Test" }, sentAt: NOW }, NOW)!;
    raise({ ...r, trial: true });
    answer("try", "opened");
    await settled();
    expect(shown()).toEqual([]);
    expect(hub.calls).toEqual([]);
  });
});
