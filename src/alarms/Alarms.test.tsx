import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Ringing } from "./alarm";
import type { Screens, Shown } from "./window";

vi.mock("../restore/boot", () => ({ deskState: { get: () => undefined, set: () => undefined, remove: () => undefined } }));
vi.mock("./ring", () => ({ conduct: () => () => undefined }));
vi.mock("../rooms/AgentPanel", () => ({ openAgent: vi.fn() }));

const SCREENS: Screens = { screens: ["s0", "s1"], desk: "s0", active: "s0" };
const invoke = vi.hoisted(() => vi.fn());
vi.mock("../platform", async (original) => ({ ...(await original<typeof import("../platform")>()), invoke }));
vi.mock("./window", async (original) => ({
  ...(await original<typeof import("./window")>()),
  sendAlarmState: vi.fn(() => Promise.resolve()),
  onAlarmAction: () => Promise.resolve(() => undefined),
  onAlarmFit: () => Promise.resolve(() => undefined),
  onAlarmReady: () => Promise.resolve(() => undefined),
}));

const { Alarms } = await import("./Alarms");
const { raise, resetAlarms, snooze } = await import("./store");
const { notifying, ringing } = await import("./alarm");
const { sendAlarmState } = await import("./window");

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
  it("stacks with reminders in the same window, newest first", async () => {
    const notice = notifying({}, { id: "n", hubId: "dw", agentId: "ada", agent: "Ada", agentKey: "dw/ada", messageId: "m1", notification: { id: "n-1", title: "Merged" }, sentAt: NOW }, NOW)!;
    act(() => {
      raise(alarm("a", "Stand-up"));
      raise(notice);
    });
    await settled();
    expect(lastShown().map((s) => s.label)).toEqual(["alarm-top_right-0"]);
    expect(lastTold("alarm-top_right-0").map((r) => r.id)).toEqual(["n", "a"]);
  });
});
