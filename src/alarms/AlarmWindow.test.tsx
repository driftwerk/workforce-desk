import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deskReady, windowBackground } from "../platform";
import { resolveTheme } from "../theme/store";
import { ringing, type Ringing } from "./alarm";
import { AlarmWindow, hearing, left, MISSED_AFTER_MS, stateOf } from "./AlarmWindow";
import { alarmReady, askAlarm, fitsOf, tellFit, type AlarmItem, type AlarmState } from "./window";

const told = vi.hoisted(() => ({ state: null as ((s: AlarmState) => void) | null }));

vi.mock("./window", async (original) => ({
  ...(await original<typeof import("./window")>()),
  onAlarmState: (f: (s: AlarmState) => void) => {
    told.state = f;
    return Promise.resolve(() => (told.state = null));
  },
  alarmReady: vi.fn(() => Promise.resolve()),
  askAlarm: vi.fn(() => Promise.resolve()),
  tellFit: vi.fn(() => Promise.resolve()),
}));

vi.mock("../grids/windows", async (original) => ({
  ...(await original<typeof import("../grids/windows")>()),
  thisWindow: () => "alarm-top_right-0",
}));

vi.mock("../platform", async (original) => ({
  ...(await original<typeof import("../platform")>()),
  deskReady: vi.fn(() => Promise.resolve()),
  windowBackground: vi.fn(() => Promise.resolve()),
}));

const NOW = 1_000_000;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.mocked(askAlarm).mockClear();
});

const theme = resolveTheme("system", [], true);
const alarm = (id: string, kind: "reminder" | "job", over: Partial<Ringing> = {}): Ringing => ({
  ...ringing({}, { id, kind, agent: "Ada", agentKey: "dw/ada", text: "\u{1f514} Reminder: Stand-up\nBring the numbers", alarm: { name: "nightly build" } }, NOW)!,
  ...over,
});
const rings = (alarm: Ringing): AlarmItem => ({ kind: "ringing", alarm });

const shown = async (items: AlarmItem[]) => {
  render(<AlarmWindow />);
  await act(async () => undefined);
  act(() => told.state!({ items, theme }));
};

it("says it is listening, and shows once it is first told, in the theme it is told", async () => {
  render(<AlarmWindow />);
  await act(async () => undefined);
  expect(alarmReady).toHaveBeenCalledWith("alarm-top_right-0");
  expect(screen.queryByRole("main")).toBeNull();
  act(() => told.state!({ items: [rings(alarm("a", "reminder"))], theme }));
  expect(deskReady).toHaveBeenCalledWith(theme.colors.bg);
  const light = resolveTheme("system", [], false);
  act(() => told.state!({ items: [rings(alarm("a", "reminder"))], theme: light }));
  expect(windowBackground).toHaveBeenLastCalledWith(light.colors.bg);
});

it("shows who it's from, its title and note, what you hear with the time left, and Snooze with the snoozes left", async () => {
  await shown([rings(alarm("a", "reminder", { sound: "tone_then_voice", tone: "bell", repeatMinutes: 5, snoozeMinutes: 10, snoozed: 1, snoozes: 3 }))]);
  const card = screen.getByRole("article", { name: "Ada: Stand-up" });
  expect(card.textContent).toContain("Ada · reminder · snoozed once");
  expect(card.textContent).toContain("Bring the numbers");
  expect(card.textContent).toContain("Ringing: Harbour bell, then Ada says it");
  expect(card.textContent).toContain("5:00 left");
  act(() => vi.advanceTimersByTime(61_000));
  expect(card.textContent).toContain("3:59 left");
  fireEvent.click(within(card).getByRole("button", { name: "Snooze 10 min, 2 left" }));
  expect(askAlarm).toHaveBeenCalledWith({ id: "a", act: "snooze" });
  fireEvent.click(within(card).getByRole("button", { name: "Dismiss" }));
  expect(askAlarm).toHaveBeenCalledWith({ id: "a", act: "dismiss" });
});

it("rings the last time with no Snooze once its snoozes are spent, and none ever when it has none", async () => {
  await shown([rings(alarm("spent", "job", { snoozed: 3, snoozes: 3 })), rings(alarm("none", "reminder", { snoozes: 0 }))]);
  const spent = screen.getByRole("article", { name: "Ada: nightly build" });
  expect(spent.textContent).toContain("No snoozes left: the last time it rings");
  expect((within(spent).getByRole("button", { name: "No snoozes left" }) as HTMLButtonElement).disabled).toBe(true);
  const none = screen.getByRole("article", { name: "Ada: Stand-up" });
  expect(within(none).queryByRole("button", { name: /Snooze/ })).toBeNull();
  expect(none.textContent).not.toContain("No snoozes left");
});

it("shows as missed once its sound has run out, silent until dismissed, still to snooze while it may, and opens its agent", async () => {
  await shown([rings(alarm("a", "reminder", { repeatMinutes: 1 }))]);
  const card = screen.getByRole("article", { name: "Ada: Stand-up" });
  act(() => vi.advanceTimersByTime(60_000 + MISSED_AFTER_MS));
  expect(card.textContent).toContain("missed");
  expect(card.textContent).toContain("It stays here, silent, until you dismiss it.");
  fireEvent.click(within(card).getByRole("button", { name: "Snooze 5 min, 3 left" }));
  expect(askAlarm).toHaveBeenCalledWith({ id: "a", act: "snooze" });
  fireEvent.click(within(card).getByRole("button", { name: "Open in Desk" }));
  expect(askAlarm).toHaveBeenCalledWith({ id: "a", act: "open" });
});

it("shows a snoozed alarm as a pill: when it's back, the snoozes left, Show now and dismiss", async () => {
  await shown([{ kind: "snoozed", alarm: alarm("a", "reminder", { snoozed: 1, snoozes: 3 }), due: NOW + 600_000 }]);
  const pill = screen.getByRole("article", { name: "Ada: Stand-up, snoozed" });
  expect(pill.textContent).toContain("back at");
  expect(pill.textContent).toContain("2 left");
  fireEvent.click(within(pill).getByRole("button", { name: "Show now" }));
  expect(askAlarm).toHaveBeenCalledWith({ id: "a", act: "wake" });
  fireEvent.click(within(pill).getByRole("button", { name: "Dismiss" }));
  expect(askAlarm).toHaveBeenCalledWith({ id: "a", act: "dismiss" });
});

it("shows a compact alarm in one row: its title, the snoozes left, Snooze and dismiss", async () => {
  await shown([rings(alarm("a", "reminder", { size: "compact", snoozes: 2 }))]);
  const card = screen.getByRole("article", { name: "Ada: Stand-up" });
  expect(card.className).toContain("compact");
  expect(card.textContent).toContain("Ada · 2 snoozes left");
  expect(within(card).getByRole("button", { name: "Snooze 5 min, 2 left" }).textContent).toBe("Snooze · 2");
  fireEvent.click(within(card).getByRole("button", { name: "Dismiss" }));
  expect(askAlarm).toHaveBeenCalledWith({ id: "a", act: "dismiss" });
});

it("says what you hear, how long is left, and which state it rings in", () => {
  const r = alarm("a", "reminder");
  expect([hearing({ ...r, sound: "tone", tone: "tide" }), hearing({ ...r, sound: "voice", say: "Stand-up" }), hearing({ ...r, sound: "silent" })]).toEqual([
    "Tide",
    "Saying: “Stand-up”",
    "Silent",
  ]);
  expect([left(0), left(59_001), left(125_000), left(-5)]).toEqual(["0:00", "1:00", "2:05", "0:00"]);
  expect([stateOf(r, NOW), stateOf({ ...r, snoozed: 3 }, NOW), stateOf(r, NOW + 60_000 + MISSED_AFTER_MS)]).toEqual(["ringing", "last", "missed"]);
});

it("tells the main window how tall what it shows stands, each time that changes", async () => {
  const watched: (() => void)[] = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(f: () => void) {
        watched.push(f);
      }
      observe() {}
      disconnect() {}
    },
  );
  const items = [rings(alarm("a", "reminder"))];
  await shown(items);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ height: 230.4 } as DOMRect);
  act(() => watched.at(-1)!());
  expect(tellFit).toHaveBeenLastCalledWith({ label: "alarm-top_right-0", fits: fitsOf(items), height: 231 + 24 });
  vi.unstubAllGlobals();
});
