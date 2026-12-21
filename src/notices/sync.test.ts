import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HubMessage } from "../chat/history";
import type { HubAccount } from "../chat/types";
import { notice, NoticesHub } from "../testing/noticesHub";

vi.mock("../restore/boot", () => ({ deskState: { get: () => undefined, set: () => undefined, remove: () => undefined } }));
const hubs = vi.hoisted(() => new Map<string, NoticesHub>());
vi.mock("../hub/client", async (original) => ({
  ...(await original<typeof import("../hub/client")>()),
  hubCall: vi.fn(async (hub: { id: string }, method: string, path: string, body?: unknown) => hubs.get(hub.id)!.answer(method, path, body)),
}));

const { useChat } = await import("../chat/store");
const { useDesk } = await import("../hub/store");
const { useHost } = await import("../shell/host");
const { alarmsFrom, LATE_MS, MISSED_MS, resetAlarms, useAlarms } = await import("../alarms/store");
const { notifying } = await import("../alarms/alarm");
const { raise, snooze } = await import("../alarms/store");
const { answer, noticesMoved, resetNotices, useNotices } = await import("./sync");

const NOW = Date.parse("2026-12-18T14:00:00Z");
const dw = { id: "dw", url: "http://dw", label: "DW", local: true } as HubAccount;
let hub: NoticesHub;
const settled = () => act(async () => new Promise((r) => setTimeout(r, 0)));

/** The message notification `id`, sent `at`, is in your conversation. */
const saved = (id: string, at: number): HubMessage => ({
  id: `m-${id}`,
  from: "assistant",
  text: `\u{1f514} Notification: ${id}`,
  at: new Date(at).toISOString(),
  mark: { delivery: "notification", notification: { id, title: `Notification ${id}` } },
});

/** This computer drains notification `id`, sent `at`, as its hub saved it. */
const drained = async (id: string, at: number) => {
  if (!hub.notices.some((n) => n.id === id)) hub.notices.push(notice(id, at));
  alarmsFrom("dw", "ada", [saved(id, at)], NOW);
  await settled();
};

const shown = () => useAlarms.getState().ringing.map((r) => ({ id: r.notice?.id, sound: r.sound, late: r.notice?.late }));

beforeEach(() => {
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
    expect(shown()).toEqual([{ id: "n1", sound: "tone", late: false }]);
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
    expect(shown()).toEqual([{ id: "n1", sound: "tone", late: false }]);
  });
});

describe("a notification Desk hears of late", () => {
  it("pops up silent as missed between half an hour and a day after it was sent", async () => {
    await drained("late", NOW - LATE_MS - 60_000);
    expect(shown()).toEqual([{ id: "late", sound: "silent", late: true }]);
  });

  it("waits in History, without popping up, once a day old", async () => {
    await drained("old", NOW - MISSED_MS - 60_000);
    expect(shown()).toEqual([]);
    expect(hub.calls.filter((c) => c.path === "/api/desk/notices/state")).toEqual([]);
  });

  it("still pops up when its hub can't say how it stands", async () => {
    hub.down = true;
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await drained("n1", NOW - 60_000);
    expect(shown()).toEqual([{ id: "n1", sound: "tone", late: false }]);
  });

  it("pops up once however often it is drained", async () => {
    await drained("n1", NOW - 60_000);
    await drained("n1", NOW - 60_000);
    expect(shown()).toHaveLength(1);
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
