import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Ringing } from "./alarm";
import type { MessageAt } from "../unread/places";
import type { AlarmAction, Screens, Shown } from "./window";

vi.mock("../restore/boot", () => ({ deskState: { get: () => undefined, set: () => undefined, remove: () => undefined } }));
vi.mock("./ring", () => ({ conduct: () => () => undefined }));
vi.mock("../rooms/AgentPanel", () => ({ openAgent: vi.fn(), openInRooms: vi.fn() }));
vi.mock("../shell/navigate", () => ({ openTarget: vi.fn() }));
vi.mock("../rooms/openThread", () => ({ openDmThread: vi.fn() }));
vi.mock("../hub/client", async (original) => ({ ...(await original<typeof import("../hub/client")>()), hubCall: vi.fn(() => new Promise(() => undefined)) }));
const action = vi.hoisted(() => ({ ask: null as ((a: AlarmAction) => void) | null }));

const SCREENS: Screens = { screens: ["s0", "s1"], desk: "s0", active: "s0" };
const invoke = vi.hoisted(() => vi.fn());
vi.mock("../platform", async (original) => ({ ...(await original<typeof import("../platform")>()), invoke, focusMainWindow: vi.fn(() => Promise.resolve()) }));
vi.mock("./window", async (original) => ({
  ...(await original<typeof import("./window")>()),
  sendAlarmState: vi.fn(() => Promise.resolve()),
  onAlarmAction: (f: (a: AlarmAction) => void) => {
    action.ask = f;
    return Promise.resolve(() => undefined);
  },
  onAlarmFit: () => Promise.resolve(() => undefined),
  onAlarmReady: () => Promise.resolve(() => undefined),
}));

const { Alarms } = await import("./Alarms");
const { raise, resetAlarms, snooze, useAlarms } = await import("./store");
const { headsUp, notifying, ringing, together } = await import("./alarm");
const { sendAlarmState } = await import("./window");
const { openTarget } = await import("../shell/navigate");
const { openAgent, openInRooms } = await import("../rooms/AgentPanel");
const { openDmThread } = await import("../rooms/openThread");
const { focusMainWindow } = await import("../platform");
const { useDesk } = await import("../hub/store");
const { useChat } = await import("../chat/store");
const { resetNeeds, useNeedsYou } = await import("../needs/store");

const NOW = Date.parse("2026-12-17T09:00:00Z");
const alarm = (id: string, title: string, over: Partial<Ringing> = {}): Ringing => ({
  ...ringing({}, { id, kind: "reminder", agent: "Ada", agentKey: "dw/ada", text: `\u{1f514} Reminder: ${title}`, alarm: { name: title } }, NOW)!,
  ...over,
});

const lastShown = (): Shown[] => invoke.mock.calls.filter(([cmd]) => cmd === "alarm_windows_show").at(-1)![1].shown;
const lastTold = (label: string): Ringing[] => vi.mocked(sendAlarmState).mock.calls.filter(([l]) => l === label).at(-1)![1].alarms;
const settled = () => act(async () => undefined);

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  resetAlarms();
  invoke.mockImplementation((cmd: string) => Promise.resolve(cmd === "alarm_screens" ? SCREENS : undefined));
  render(<Alarms />);
});

afterEach(() => {
  cleanup();
  vi.mocked(openTarget).mockClear();
  vi.mocked(openAgent).mockClear();
  vi.mocked(openInRooms).mockClear();
  vi.mocked(openDmThread).mockClear();
  vi.mocked(focusMainWindow).mockClear();
  useDesk.setState({ sessions: {}, rooms: {} });
  useChat.setState({ roster: [] });
  resetNeeds();
  vi.useRealTimers();
  invoke.mockReset();
  vi.mocked(sendAlarmState).mockClear();
});

describe("a snoozed alarm", () => {
  it("leaves the screen with no window left, and pops up again where it was when its snooze is up, one snooze spent", async () => {
    act(() => raise(alarm("a", "Stand-up")));
    await settled();
    const first = lastShown();
    expect(first.map((s) => s.label)).toEqual(["alarm-top_right-0"]);

    act(() => snooze("a"));
    await settled();
    expect(lastShown()).toEqual([]);

    act(() => void vi.advanceTimersByTime(5 * 60_000 - 1));
    await settled();
    expect(lastShown()).toEqual([]);

    act(() => void vi.advanceTimersByTime(1));
    await settled();
    expect(lastShown()).toEqual(first);
    expect(lastTold("alarm-top_right-0")).toEqual([expect.objectContaining({ id: "a", snoozed: 1, at: NOW + 5 * 60_000 })]);
  });

  it("leaves every screen it showed on", async () => {
    act(() => raise(alarm("a", "Stand-up", { screen: "every" })));
    await settled();
    expect(lastShown().map((s) => s.label)).toEqual(["alarm-top_right-0", "alarm-top_right-1"]);

    act(() => snooze("a"));
    await settled();
    expect(lastShown()).toEqual([]);
  });

  it("leaves the others ringing beside it where they were", async () => {
    act(() => {
      raise(alarm("a", "Stand-up"));
      raise(alarm("b", "Stretch"));
    });
    await settled();
    const both = lastShown();

    act(() => snooze("a"));
    await settled();
    expect(lastShown().map(({ label, position, screen }) => ({ label, position, screen }))).toEqual(both.map(({ label, position, screen }) => ({ label, position, screen })));
    expect(lastTold("alarm-top_right-0").map((r) => r.id)).toEqual(["b"]);
  });
});

describe("a notification", () => {
  it("waits behind a reminder, which says how many more there are, in one window with one card", async () => {
    const notice = notifying({}, { id: "n", hubId: "dw", agentId: "ada", agent: "Ada", agentKey: "dw/ada", messageId: "m1", notification: { id: "n-1", title: "Merged" }, sentAt: NOW }, NOW)!;
    act(() => {
      raise(alarm("a", "Stand-up"));
      raise(notice);
    });
    await settled();
    expect(lastShown().map((s) => s.label)).toEqual(["alarm-top_right-0"]);
    expect(lastTold("alarm-top_right-0").map((r) => [r.id, r.more])).toEqual([["a", 1]]);
    act(() => action.ask!({ id: "a", act: "dismiss" }));
    await settled();
    expect(lastTold("alarm-top_right-0").map((r) => [r.id, r.more])).toEqual([["n", undefined]]);
  });
});

describe("Open", () => {
  const blocked = (session: string) => headsUp({ id: `session:${session}`, place: { kind: "session", session }, asks: true, from: "auth-fix", title: "auth-fix needs you", body: "Bash ls" }, NOW);
  const notice = (id: string, needs?: string) =>
    notifying({}, { id, hubId: "dw", agentId: "ada", agent: "Ada", agentKey: "dw/ada", messageId: id, notification: { id, title: `Notice ${id}`, ...(needs ? { needs } : {}) }, sentAt: NOW }, NOW)!;
  const opened = async (a: AlarmAction) => {
    act(() => action.ask!(a));
    await settled();
  };

  it("goes to a machine's session by the key Desk holds it by", async () => {
    useDesk.setState({ sessions: { "box/s1": { id: "s1" } as never } });
    act(() => raise(blocked("box/s1")));
    await opened({ id: "heads-up:session:box/s1", act: "open" });
    expect(openTarget).toHaveBeenCalledWith({ kind: "session", sessionId: "box/s1" });
    expect(useAlarms.getState().ringing).toEqual([]);
  });

  it("goes to the message it is about: in its DM's thread, or in its room", async () => {
    useChat.setState({ roster: [{ hubId: "dw", id: "ada", name: "Ada" } as never] });
    useDesk.setState({ rooms: { r1: { id: "r1" } as never } });
    const answered = (id: string, place: Ringing["place"] & object, message: MessageAt) =>
      headsUp({ id, place, message, asks: false, from: "Ada", title: "Ada · Message", body: "Done." }, NOW);
    act(() => raise(answered("thread", { kind: "dm", hub: "dw", agent: "ada" }, { id: "m1", thread: "k4" })));
    await opened({ id: "heads-up:thread", act: "open" });
    expect(openDmThread).toHaveBeenCalledWith("dw/ada", "k4", true);
    expect(openAgent).not.toHaveBeenCalled();
    act(() => raise(answered("dm", { kind: "dm", hub: "dw", agent: "ada" }, { id: "m1" })));
    await opened({ id: "heads-up:dm", act: "open" });
    expect(openAgent).toHaveBeenCalledWith("dw/ada");
    act(() => raise(answered("boss", { kind: "dm", hub: "dw", agent: "ada" }, { id: "m3", conversation: "dw/ada#boss:acme:9f2cab" })));
    await opened({ id: "heads-up:boss", act: "open" });
    expect(openInRooms).toHaveBeenCalledWith("dw/ada#boss:acme:9f2cab");
    expect(openAgent).toHaveBeenCalledTimes(1);
    act(() => raise(answered("room", { kind: "thread", room: "r1", thread: "t1" }, { id: "m2" })));
    await opened({ id: "heads-up:room", act: "open" });
    expect(openTarget).toHaveBeenCalledWith({ kind: "room", roomId: "r1", threadId: "t1", messageId: "m2" });
  });

  it("takes the popup down and opens nothing when what it is about is gone", async () => {
    act(() => raise(blocked("closed")));
    act(() => raise(notice("n1")));
    await opened({ id: "heads-up:session:closed", act: "open" });
    await opened({ id: "n1", act: "open" });
    expect(openTarget).not.toHaveBeenCalled();
    expect(openAgent).not.toHaveBeenCalled();
    expect(focusMainWindow).not.toHaveBeenCalled();
    expect(useAlarms.getState().ringing).toEqual([]);
  });

  it("opens nothing for an item of Needs you settled since", async () => {
    useNeedsYou.setState({ items: { dw: [{ id: "i1", state: "answered" } as never] } });
    act(() => raise(notice("n1", "i1")));
    await opened({ id: "n1", act: "open" });
    expect(focusMainWindow).not.toHaveBeenCalled();
    expect(useDesk.getState().view).not.toBe("needs");
    expect(useAlarms.getState().ringing).toEqual([]);
  });

  it("opens an item its hub hasn't listed yet when the read takes too long, to be looked for there", async () => {
    const { NEEDS_FEATURE } = await import("../needs/api");
    const { LOOK_MS } = await import("./open");
    const hubs = [{ id: "dw", label: "DW", url: "http://dw", local: true } as never];
    useChat.setState({ hubs, hubFeatures: { dw: new Set([NEEDS_FEATURE]) } });
    useNeedsYou.setState({ items: { dw: [] }, reads: { dw: null } });
    act(() => raise(notice("n1", "i-new")));
    act(() => action.ask!({ id: "n1", act: "open" }));
    await act(async () => void vi.advanceTimersByTime(LOOK_MS + 1));
    await settled();
    expect(useNeedsYou.getState().picked).toEqual({ hubId: "dw", id: "i-new" });
    useChat.setState({ hubs: [], hubFeatures: {} });
  });

  it("opens one part of what pops up together, leaving the rest", async () => {
    useChat.setState({ roster: [{ hubId: "dw", id: "ada", name: "Ada" } as never] });
    act(() => raise(together([notice("a"), notice("b")], false, NOW)));
    await opened({ id: "a", act: "open", part: "b" });
    expect(openAgent).toHaveBeenCalledWith("dw/ada");
    expect(useAlarms.getState().ringing).toEqual([expect.objectContaining({ id: "a", together: { away: false, parts: [expect.objectContaining({ id: "a" })] } })]);
    await opened({ id: "a", act: "open" });
    expect(openAgent).toHaveBeenCalledTimes(1);
  });
});
