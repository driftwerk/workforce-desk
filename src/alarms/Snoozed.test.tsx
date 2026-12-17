import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Ringing } from "./alarm";

vi.mock("../restore/boot", () => ({ deskState: { get: () => undefined, set: () => undefined, remove: () => undefined } }));

const { backAt, snoozedOf, SnoozedPill } = await import("./Snoozed");
const { raise, resetAlarms, snooze, useAlarms } = await import("./store");
const { clock, ringing } = await import("./alarm");

const NOW = new Date(2026, 11, 17, 9, 0).getTime();
const MIN = 60_000;

const alarm = (id: string, title: string, over: Partial<Ringing> = {}): Ringing => ({
  ...ringing({}, { id, kind: "reminder", agent: "Ada", agentKey: "dw/ada", text: `\u{1f514} Reminder: ${title}\nA note`, alarm: { name: title } }, NOW)!,
  ...over,
});

const snoozed = (r: Ringing) => {
  raise(r);
  snooze(r.id);
};

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  resetAlarms();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("what is listed", () => {
  it("lists what is snoozed soonest back first, an agent's alone when asked, never a trial", () => {
    const at = (id: string, due: number, over: Partial<Ringing> = {}) => ({ alarm: alarm(id, id, over), due });
    const all = [at("late", NOW + 15 * MIN), at("trial", NOW + MIN, { trial: true }), at("other", NOW + 2 * MIN, { agentKey: "dw/bo" }), at("soon", NOW + 5 * MIN)];
    expect(snoozedOf(all).map((s) => s.alarm.id)).toEqual(["other", "soon", "late"]);
    expect(snoozedOf(all, "dw/ada").map((s) => s.alarm.id)).toEqual(["soon", "late"]);
  });

  it("says when each is back: its time today, tomorrow's, or its date further off", () => {
    const later = NOW + 30 * MIN;
    const tomorrow = new Date(2026, 11, 18, 8, 30).getTime();
    const friday = new Date(2026, 11, 19, 8, 30).getTime();
    expect(backAt(later, NOW)).toBe(`Back at ${clock(later)}`);
    expect(backAt(tomorrow, NOW)).toBe(`Back tomorrow at ${clock(tomorrow)}`);
    expect(backAt(friday, NOW)).toBe(`Back ${new Date(friday).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })} at ${clock(friday)}`);
  });
});

describe("the snoozed pill", () => {
  const open = () => {
    fireEvent.click(screen.getByRole("button", { name: /snoozed/ }));
    return within(screen.getByRole("dialog", { name: "Snoozed reminders" }));
  };

  it("shows only while something other than a trial is snoozed", () => {
    render(<SnoozedPill />);
    expect(screen.queryByRole("button", { name: /snoozed/ })).toBeNull();
    act(() => snoozed(alarm("t", "Try", { trial: true })));
    expect(screen.queryByRole("button", { name: /snoozed/ })).toBeNull();
    act(() => snoozed(alarm("a", "Stretch")));
    expect(screen.getByRole("button", { name: "1 snoozed" })).toBeTruthy();
  });

  it("lists every snoozed reminder, soonest back first, with whose it is and when it is back", () => {
    act(() => {
      snoozed(alarm("a", "Stand up", { snoozeMinutes: 10 }));
      snoozed(alarm("b", "Stretch", { agent: "Bo", agentKey: "dw/bo" }));
    });
    render(<SnoozedPill />);
    const rows = open().getAllByRole("listitem");
    expect(rows.map((r) => r.textContent)).toEqual([
      `StretchBo · Back at ${clock(NOW + 5 * MIN)}Ring nowDismiss`,
      `Stand upAda · Back at ${clock(NOW + 10 * MIN)}Ring nowDismiss`,
    ]);
  });

  it("rings one now, and dismisses another so it never rings again", () => {
    act(() => {
      snoozed(alarm("a", "Stand up"));
      snoozed(alarm("b", "Stretch"));
    });
    render(<SnoozedPill />);
    const pop = open();
    fireEvent.click(pop.getByRole("button", { name: "Ring “Stand up” now" }));
    expect(useAlarms.getState().ringing).toEqual([expect.objectContaining({ id: "a", snoozed: 1, at: NOW })]);
    expect(screen.getByRole("button", { name: "1 snoozed" })).toBeTruthy();
    fireEvent.click(pop.getByRole("button", { name: "Dismiss “Stretch”" }));
    expect(useAlarms.getState().snoozed).toEqual([]);
    expect(screen.queryByRole("button", { name: /snoozed/ })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => vi.advanceTimersByTime(30 * MIN));
    expect(useAlarms.getState().ringing.map((r) => r.id)).toEqual(["a"]);
  });

  it("opens closed again once something is snoozed after all was answered", () => {
    act(() => snoozed(alarm("a", "Stand up")));
    render(<SnoozedPill />);
    fireEvent.click(open().getByRole("button", { name: "Dismiss “Stand up”" }));
    act(() => snoozed(alarm("b", "Stretch")));
    expect(screen.getByRole("button", { name: "1 snoozed" }).getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
