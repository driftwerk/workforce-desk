import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deskReady, windowBackground } from "../platform";
import { resolveTheme } from "../theme/store";
import { headsUp, notifying, ringing, together, type Ringing } from "./alarm";
import { addressOf, AlarmWindow, hearing, left, MISSED_AFTER_MS, soundOnce, stateOf } from "./AlarmWindow";
import { alarmReady, askAlarm, fitsOf, tellCards, tellFit, type AlarmState } from "./window";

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
  tellCards: vi.fn(() => Promise.resolve()),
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
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const theme = resolveTheme("system", [], true);
const alarm = (id: string, kind: "reminder" | "job", over: Partial<Ringing> = {}): Ringing => ({
  ...ringing({}, { id, kind, agent: "Ada", agentKey: "dw/ada", text: "\u{1f514} Reminder: Stand-up\nBring the numbers", alarm: { name: "nightly build" } }, NOW)!,
  ...over,
});
const shown = async (alarms: Ringing[]) => {
  render(<AlarmWindow />);
  await act(async () => undefined);
  act(() => told.state!({ alarms, theme }));
};

it("says how many more wait behind what it shows", async () => {
  await shown([alarm("a", "reminder", { more: 3 })]);
  expect(screen.getByText("3 more for you. Answer this to see them.")).toBeTruthy();
});

it("says it is listening, and shows once it is first told, in the theme it is told", async () => {
  render(<AlarmWindow />);
  await act(async () => undefined);
  expect(alarmReady).toHaveBeenCalledWith("alarm-top_right-0");
  expect(screen.queryByRole("main")).toBeNull();
  act(() => told.state!({ alarms: [alarm("a", "reminder")], theme }));
  expect(deskReady).toHaveBeenCalledWith(theme.colors.bg);
  const light = resolveTheme("system", [], false);
  act(() => told.state!({ alarms: [alarm("a", "reminder")], theme: light }));
  expect(windowBackground).toHaveBeenLastCalledWith(light.colors.bg);
});

it("shows who it's from, its title and note, what you hear with the time left, and Snooze with the snoozes left", async () => {
  await shown([alarm("a", "reminder", { sound: "tone_then_voice", tone: "bell", repeatMinutes: 5, snoozeMinutes: 10, snoozed: 1, snoozes: 3 })]);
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
  await shown([alarm("spent", "job", { snoozed: 3, snoozes: 3 }), alarm("none", "reminder", { snoozes: 0 })]);
  const spent = screen.getByRole("article", { name: "Ada: nightly build" });
  expect(spent.textContent).toContain("No snoozes left: the last time it rings");
  expect((within(spent).getByRole("button", { name: "No snoozes left" }) as HTMLButtonElement).disabled).toBe(true);
  const none = screen.getByRole("article", { name: "Ada: Stand-up" });
  expect(within(none).queryByRole("button", { name: /Snooze/ })).toBeNull();
  expect(none.textContent).not.toContain("No snoozes left");
});

it("shows as missed once its sound has run out, silent until dismissed, still to snooze while it may, and opens its agent", async () => {
  await shown([alarm("a", "reminder", { repeatMinutes: 1 })]);
  const card = screen.getByRole("article", { name: "Ada: Stand-up" });
  act(() => vi.advanceTimersByTime(60_000 + MISSED_AFTER_MS));
  expect(card.textContent).toContain("missed");
  expect(card.textContent).toContain("It stays here, silent, until you dismiss it.");
  fireEvent.click(within(card).getByRole("button", { name: "Snooze 5 min, 3 left" }));
  expect(askAlarm).toHaveBeenCalledWith({ id: "a", act: "snooze" });
  fireEvent.click(within(card).getByRole("button", { name: "Open in Desk" }));
  expect(askAlarm).toHaveBeenCalledWith({ id: "a", act: "open" });
});

it("shows only the alarms it is told: one no longer told goes, the others stay, and none leaves it empty", async () => {
  const a = alarm("a", "reminder", { text: "\u{1f514} Reminder: Stand-up" });
  const b = alarm("b", "reminder", { text: "\u{1f514} Reminder: Stretch" });
  await shown([a, b]);
  const stretch = screen.getByRole("article", { name: "Ada: Stretch" });
  act(() => told.state!({ alarms: [b], theme }));
  expect(screen.getAllByRole("article")).toEqual([stretch]);
  act(() => told.state!({ alarms: [], theme }));
  expect(screen.queryAllByRole("article")).toEqual([]);
  expect(screen.getByRole("main", { name: "Reminders" }).textContent).toBe("");
});

it("shows a compact alarm in one row: its title, the snoozes left, Snooze and dismiss", async () => {
  await shown([alarm("a", "reminder", { size: "compact", snoozes: 2 })]);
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

/** ResizeObserver stood in for: `el` resized calls each one watching it. */
const watching = () => {
  let watched: [Element, () => void, object][] = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(readonly f: () => void) {}
      observe(el: Element) {
        watched.push([el, this.f, this]);
      }
      disconnect() {
        watched = watched.filter(([, , by]) => by !== this);
      }
    },
  );
  return (el: Element) => watched.filter(([w]) => w === el).forEach(([, f]) => f());
};

it("tells the main window how tall what it shows stands, each time that changes", async () => {
  const resized = watching();
  const alarms = [alarm("a", "reminder")];
  await shown(alarms);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ height: 230.4 } as DOMRect);
  act(() => resized(document.querySelector(".alarm-stack")!));
  expect(tellFit).toHaveBeenLastCalledWith({ label: "alarm-top_right-0", fits: fitsOf(alarms), height: 231 + 24 });
});

it("tells Desk where each of its cards stands each time the window, what it shows or one card resizes, and watches anew what it is told to show", async () => {
  const resized = watching();
  await shown([alarm("a", "reminder"), alarm("b", "job")]);
  const page = screen.getByRole("main");
  const [first, second] = screen.getAllByRole("article");
  vi.mocked(tellCards).mockClear();
  vi.spyOn(first!, "getBoundingClientRect").mockReturnValue({ x: 12, y: 12, width: 400, height: 240 } as DOMRect);
  vi.spyOn(second!, "getBoundingClientRect").mockReturnValue({ x: 12, y: 260, width: 400, height: 64 } as DOMRect);
  act(() => resized(page));
  expect(tellCards).toHaveBeenLastCalledWith([
    { x: 12, y: 12, width: 400, height: 240, radius: 0 },
    { x: 12, y: 260, width: 400, height: 64, radius: 0 },
  ]);
  act(() => resized(document.querySelector(".alarm-stack")!));
  act(() => resized(first!));
  expect(tellCards).toHaveBeenCalledTimes(3);
  act(() => told.state!({ alarms: [alarm("c", "reminder")], theme }));
  vi.mocked(tellCards).mockClear();
  act(() => resized(first!));
  expect(tellCards).not.toHaveBeenCalled();
  act(() => resized(screen.getByRole("article")));
  expect(tellCards).toHaveBeenCalledTimes(1);
});

describe("a notification", () => {
  const notice = (id: string, over: Partial<Parameters<typeof notifying>[1]["notification"]> = {}, way = {}) =>
    notifying(
      way,
      { id, hubId: "dw", agentId: "ada", agent: "Ada", agentKey: "dw/ada", messageId: "m1", notification: { id: "n-1", title: "All three PRs are merged", body: "CI is green.", ...over }, sentAt: NOW - 45 * 60_000 },
      NOW,
    )!;

  it("shows who it's from, what it says and where Open goes, with Open and Dismiss but no Snooze", async () => {
    await shown([notice("a", { open: { url: "https://github.com/acme/web/pull/415" } })]);
    const card = screen.getByRole("article", { name: "Ada: All three PRs are merged" });
    expect(card.textContent).toContain("Ada · notification");
    expect(card.textContent).toContain("CI is green.");
    expect(card.textContent).toContain("github.com/acme/web/pull/415");
    expect(card.textContent).toContain("Chime · once");
    expect(card.className).not.toContain("important");
    expect(within(card).queryByRole("button", { name: /Snooze/ })).toBeNull();
    fireEvent.click(within(card).getByRole("button", { name: "Open" }));
    expect(askAlarm).toHaveBeenCalledWith({ id: "a", act: "open" });
    fireEvent.click(within(card).getByRole("button", { name: "Dismiss" }));
    expect(askAlarm).toHaveBeenCalledWith({ id: "a", act: "dismiss" });
  });

  it("looks important when it is, and has no address line when Open goes into Desk", async () => {
    await shown([notice("a", { importance: "important", open: { session: "s-1" } })]);
    const card = screen.getByRole("article", { name: "Ada: All three PRs are merged" });
    expect(card.className).toContain("important");
    expect(card.textContent).toContain("Important");
    expect(within(card).getByRole("button", { name: "Open" }).className).toContain("btn-blocked");
    expect(card.querySelector(".pop-open")).toBeNull();
  });

  it("stays, silent and not missed, after it has sounded", async () => {
    await shown([notice("a")]);
    act(() => vi.advanceTimersByTime(10 * 60_000));
    const fresh = screen.getByRole("article", { name: "Ada: All three PRs are merged" });
    expect(fresh.className).not.toContain("missed");
    expect(fresh.querySelector(".ringing")).toBeNull();
  });

  it("shows Open and ✕ when compact", async () => {
    await shown([notice("a", {}, { size: "compact" })]);
    const card = screen.getByRole("article", { name: "Ada: All three PRs are merged" });
    expect(within(card).getAllByRole("button").map((b) => b.getAttribute("aria-label") ?? b.textContent)).toEqual(["Open", "Dismiss"]);
    expect(card.textContent).toContain("Ada · notification");
  });

  it("says its address without https, and what you hear once", () => {
    expect([addressOf(" https://x.dev/a "), addressOf("http://x.dev/a")]).toEqual(["x.dev/a", "http://x.dev/a"]);
    expect([soundOnce(notice("a")), soundOnce(notice("a", {}, { sound: "voice" })), soundOnce(notice("a", {}, { sound: "silent" }))]).toEqual(["Chime · once", "Ada says it · once", "Silent"]);
  });
});

describe("Desk's own heads-up", () => {
  it("says who it is about and what waits, with Open and Dismiss", async () => {
    await shown([headsUp({ id: "session:s1:blocked", place: { kind: "session", session: "box/s1" }, asks: true, from: "auth-fix", title: "auth-fix needs you", body: "Bash rm -rf dist" }, NOW)]);
    const card = screen.getByRole("article", { name: "auth-fix: auth-fix needs you" });
    expect(card.textContent).toContain("Bash rm -rf dist");
    fireEvent.click(within(card).getByRole("button", { name: "Open" }));
    expect(askAlarm).toHaveBeenCalledWith({ id: "heads-up:session:s1:blocked", act: "open" });
  });
});

describe("what pops up together", () => {
  const part = (id: string, title: string) =>
    notifying({}, { id, hubId: "dw", agentId: "ada", agent: "Ada", agentKey: "dw/ada", messageId: id, notification: { id, title, needs: `i-${id}`, needs_kind: "approval" }, sentAt: NOW }, NOW)!;

  it("lists each title, which opens its own, and Dismiss takes down all", async () => {
    await shown([together([part("a", "Deploy to staging?"), part("b", "Merge the fix?")], true, NOW, "away:1")]);
    const card = screen.getByRole("article", { name: "While you were away: 2 things need you" });
    expect(within(card).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Deploy to staging?Ada · Approval", "Merge the fix?Ada · Approval"]);
    fireEvent.click(within(card).getByRole("button", { name: /Merge the fix/ }));
    expect(askAlarm).toHaveBeenCalledWith({ id: "away:1", act: "open", part: "b" });
    fireEvent.click(within(card).getByRole("button", { name: "Dismiss" }));
    expect(askAlarm).toHaveBeenCalledWith({ id: "away:1", act: "dismiss" });
  });
});
