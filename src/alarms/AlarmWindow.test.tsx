import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { deskReady, windowBackground } from "../platform";
import { resolveTheme } from "../theme/store";
import { ringing, type Ringing } from "./alarm";
import { AlarmWindow, minutesLabel, shownText } from "./AlarmWindow";
import { alarmReady, askAlarm, type AlarmState } from "./window";

const told = vi.hoisted(() => ({ state: null as ((s: AlarmState) => void) | null }));

vi.mock("./window", async (original) => ({
  ...(await original<typeof import("./window")>()),
  onAlarmState: (f: (s: AlarmState) => void) => {
    told.state = f;
    return Promise.resolve(() => (told.state = null));
  },
  alarmReady: vi.fn(() => Promise.resolve()),
  askAlarm: vi.fn(() => Promise.resolve()),
}));

vi.mock("../platform", async (original) => ({
  ...(await original<typeof import("../platform")>()),
  deskReady: vi.fn(() => Promise.resolve()),
  windowBackground: vi.fn(() => Promise.resolve()),
}));

afterEach(cleanup);

const theme = resolveTheme("system", [], true);
const alarm = (id: string, kind: "reminder" | "job", over: Partial<Ringing> = {}): Ringing => ({
  ...ringing({}, { id, kind, agent: "Ada", agentKey: "dw/ada", text: "\u{1f514} Reminder: stretch", alarm: { name: "nightly build" } }, 0)!,
  ...over,
});

it("says it is listening, and shows once it is first told, in the theme it is told", async () => {
  render(<AlarmWindow />);
  await act(async () => undefined);
  expect(alarmReady).toHaveBeenCalled();
  expect(screen.queryByRole("main")).toBeNull();
  act(() => told.state!({ ringing: [alarm("a", "reminder")], theme }));
  expect(deskReady).toHaveBeenCalledWith(theme.colors.raised);
  act(() => told.state!({ ringing: [alarm("a", "reminder")], theme: resolveTheme("system", [], false) }));
  expect(windowBackground).toHaveBeenCalled();
});

it("shows each alarm with Snooze while it has snoozes left, and Dismiss, asking the main window", async () => {
  render(<AlarmWindow />);
  await act(async () => undefined);
  act(() =>
    told.state!({
      ringing: [alarm("job", "job", { text: "Build is green", snoozeMinutes: 60, snoozed: 1, snoozes: 3 }), alarm("spent", "reminder", { snoozed: 3, snoozes: 3 })],
      theme,
    }),
  );
  const job = screen.getByRole("article", { name: "Scheduled job from Ada" });
  expect(job.textContent).toContain("nightly build");
  expect(job.textContent).toContain("Build is green");
  fireEvent.click(screen.getByRole("button", { name: "Snooze for 1 hr, 2 left" }));
  expect(askAlarm).toHaveBeenCalledWith({ id: "job", act: "snooze" });

  const spent = screen.getByRole("article", { name: "Reminder from Ada" });
  expect(spent.textContent).toContain("No snoozes left");
  expect(spent.textContent).not.toContain("nightly build");
  fireEvent.click(spent.querySelector("button")!);
  expect(askAlarm).toHaveBeenCalledWith({ id: "spent", act: "dismiss" });
});

it("shows a reminder's message without the bell its heading says already", () => {
  expect(shownText(alarm("a", "reminder"))).toBe("stretch");
  expect(shownText(alarm("a", "job", { text: "\u{1f514} Reminder: kept" }))).toBe("\u{1f514} Reminder: kept");
});

it("says minutes, and whole hours as hours", () => {
  expect([minutesLabel(5), minutesLabel(60), minutesLabel(90), minutesLabel(120)]).toEqual(["5 min", "1 hr", "90 min", "2 hr"]);
});
