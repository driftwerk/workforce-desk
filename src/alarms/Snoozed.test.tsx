import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clock, dayClock } from "../floor/time";
import type { Ringing } from "./alarm";

vi.mock("../restore/boot", () => ({ deskState: { get: () => undefined, set: () => undefined, remove: () => undefined } }));

const { AgentSnoozed, backAt, snoozedList, SnoozedPill } = await import("./Snoozed");
const { dismiss, raise, resetAlarms, ringNow, snooze, useAlarms } = await import("./store");
const { ringing } = await import("./alarm");

const NOW = new Date(2026, 11, 17, 9, 0).getTime();
const MIN = 60_000;

const alarm = (id: string, title: string, over: Partial<Ringing> = {}): Ringing => ({
  ...ringing({}, { id, kind: "reminder", agent: "Ada", agentKey: "dw/ada", text: `\u{1f514} Reminder: ${title}\nA note`, alarm: { name: title } }, NOW)!,
  snoozeMinutes: 5,
  ...over,
});

const snoozed = (r: Ringing) => {
  raise(r);
  snooze(r.id);
};

const pill = () => screen.queryByRole("button", { name: /snoozed/i });

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  resetAlarms();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("what is listed", () => {
  it("lists what is snoozed soonest back first, an agent's alone when asked, never a trial", () => {
    const at = (id: string, due: number, over: Partial<Ringing> = {}) => ({ alarm: alarm(id, id, over), due });
    const all = [at("late", NOW + 15 * MIN), at("trial", NOW + MIN, { trial: true }), at("other", NOW + 2 * MIN, { agentKey: "dw/bo" }), at("soon", NOW + 5 * MIN)];
    expect(snoozedList(all).map((s) => s.alarm.id)).toEqual(["other", "soon", "late"]);
    expect(snoozedList(all, "dw/ada").map((s) => s.alarm.id)).toEqual(["soon", "late"]);
  });

  it("says when each is back, against today", () => {
    const tomorrow = new Date(2026, 11, 18, 8, 30).getTime();
    expect(backAt(NOW + 30 * MIN, NOW)).toBe(`Back ${clock(NOW + 30 * MIN)}`);
    expect(backAt(tomorrow, NOW)).toBe(`Back tomorrow ${clock(tomorrow)}`);
  });
});

describe("the snoozed pill", () => {
  const open = () => {
    fireEvent.click(pill()!);
    return within(screen.getByRole("dialog", { name: "Snoozed" }));
  };

  it("shows only while something other than a trial is snoozed", () => {
    render(<SnoozedPill />);
    expect(pill()).toBeNull();
    act(() => snoozed(alarm("t", "Try", { trial: true })));
    expect(pill()).toBeNull();
    act(() => snoozed(alarm("a", "Stretch")));
    expect(pill()?.textContent).toBe("1 snoozed");
  });

  it("lists every snoozed reminder, soonest back first, with whose it is and when it is back", () => {
    act(() => {
      snoozed(alarm("a", "Stand up", { snoozeMinutes: 10 }));
      snoozed(alarm("b", "Stretch", { agent: "Bo", agentKey: "dw/bo" }));
    });
    render(<SnoozedPill />);
    expect(open().getAllByRole("listitem").map((r) => r.textContent)).toEqual([
      `StretchBo · Back ${clock(NOW + 5 * MIN)}Ring nowDismiss`,
      `Stand upAda · Back ${clock(NOW + 10 * MIN)}Ring nowDismiss`,
    ]);
  });

  it("says a day it is back as that day starts", () => {
    const late = new Date(2026, 11, 17, 23, 50).getTime();
    vi.setSystemTime(late);
    act(() => snoozed(alarm("a", "Stand up", { snoozeMinutes: 30 })));
    render(<SnoozedPill />);
    const pop = open();
    const due = late + 30 * MIN;
    expect(pop.getByRole("listitem").textContent).toContain(`Back tomorrow ${clock(due)}`);
    act(() => vi.advanceTimersByTime(10 * MIN));
    expect(pop.getByRole("listitem").textContent).toContain(`Back ${dayClock(due, Date.now())}Ring`);
    expect(pop.getByRole("listitem").textContent).not.toContain("tomorrow");
  });

  it("rings one now and dismisses another, which never rings again, focus staying in the list and then on the pill", () => {
    act(() => {
      snoozed(alarm("a", "Stand up"));
      snoozed(alarm("b", "Stretch"));
    });
    render(<SnoozedPill />);
    const pop = open();
    fireEvent.click(pop.getByRole("button", { name: "Ring “Stand up” now" }));
    expect(useAlarms.getState().ringing).toEqual([expect.objectContaining({ id: "a", snoozed: 1, at: NOW })]);
    expect(pill()?.textContent).toBe("1 snoozed");
    expect(document.activeElement).toBe(pop.getByRole("button", { name: "Ring “Stretch” now" }));
    fireEvent.click(pop.getByRole("button", { name: "Dismiss “Stretch”" }));
    expect(useAlarms.getState().snoozed).toEqual([]);
    expect(pop.getByText("Nothing is snoozed now.")).toBeTruthy();
    expect(document.activeElement).toBe(pill());
    act(() => vi.advanceTimersByTime(30 * MIN));
    expect(useAlarms.getState().ringing.map((r) => r.id)).toEqual(["a"]);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(pill());
    expect(pill()?.textContent).toBe("Snoozed");
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    act(() => pill()!.blur());
    expect(pill()).toBeNull();
  });

  it("keeps focus in the list as one goes unanswered there: its snooze up, or answered from its popup", () => {
    act(() => {
      snoozed(alarm("a", "Stand up"));
      snoozed(alarm("b", "Stretch", { snoozeMinutes: 10 }));
    });
    render(<SnoozedPill />);
    const pop = open();
    act(() => pop.getByRole("button", { name: "Dismiss “Stand up”" }).focus());
    act(() => vi.advanceTimersByTime(5 * MIN));
    expect(document.activeElement).toBe(pop.getByRole("button", { name: "Dismiss “Stretch”" }));
    act(() => dismiss("b"));
    expect(document.activeElement).toBe(pill());
    expect(pop.getByText("Nothing is snoozed now.")).toBeTruthy();
  });

  it("stays, focused, while the window is away once nothing is snoozed", () => {
    act(() => snoozed(alarm("a", "Stand up")));
    render(<SnoozedPill />);
    fireEvent.click(open().getByRole("button", { name: "Dismiss “Stand up”" }));
    fireEvent.keyDown(document, { key: "Escape" });
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    act(() => pill()!.blur());
    expect(pill()?.textContent).toBe("Snoozed");
  });

  it("keeps focus on the row after the gone one, even with one snoozed above it since", () => {
    act(() => {
      snoozed(alarm("a", "Stand up", { snoozeMinutes: 10 }));
      snoozed(alarm("b", "Stretch", { snoozeMinutes: 15 }));
      snoozed(alarm("d", "Drink water", { snoozeMinutes: 20 }));
    });
    render(<SnoozedPill />);
    const pop = open();
    act(() => pop.getByRole("button", { name: "Dismiss “Stretch”" }).focus());
    act(() => snoozed(alarm("c", "Call back", { snoozeMinutes: 5 })));
    act(() => dismiss("b"));
    expect(document.activeElement).toBe(pop.getByRole("button", { name: "Dismiss “Drink water”" }));
  });

  it("keeps focus in the rows while the window is away as one goes", async () => {
    act(() => {
      snoozed(alarm("a", "Stand up"));
      snoozed(alarm("b", "Stretch", { snoozeMinutes: 10 }));
    });
    render(<SnoozedPill />);
    const pop = open();
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    await act(async () => pop.getByRole("button", { name: "Ring “Stand up” now" }).blur());
    act(() => vi.advanceTimersByTime(5 * MIN));
    expect(document.activeElement).toBe(pop.getByRole("button", { name: "Ring “Stretch” now" }));
  });

  it("forgets the rows once focus moved elsewhere in Desk, even while the window is away", async () => {
    act(() => snoozed(alarm("a", "Stand up")));
    const elsewhere = document.body.appendChild(document.createElement("button"));
    render(<SnoozedPill />);
    const pop = open();
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    await act(async () => elsewhere.focus());
    act(() => elsewhere.blur());
    act(() => ringNow("a"));
    expect(document.activeElement).toBe(document.body);
    expect(pop.getByText("Nothing is snoozed now.")).toBeTruthy();
    elsewhere.remove();
  });

  it("leaves focus be when it is elsewhere as a row goes", () => {
    act(() => {
      snoozed(alarm("a", "Stand up"));
      snoozed(alarm("b", "Stretch"));
    });
    render(<SnoozedPill />);
    const pop = open();
    act(() => pop.getByRole("button", { name: "Ring “Stand up” now" }).focus());
    act(() => pill()!.focus());
    act(() => ringNow("a"));
    expect(document.activeElement).toBe(pill());
  });

  it("opens closed when something is snoozed again after all was answered", () => {
    act(() => snoozed(alarm("a", "Stand up")));
    render(<SnoozedPill />);
    fireEvent.click(open().getByRole("button", { name: "Dismiss “Stand up”" }));
    fireEvent.keyDown(document, { key: "Escape" });
    act(() => snoozed(alarm("b", "Stretch")));
    expect(pill()?.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("an agent's snoozed reminders", () => {
  it("lists only that agent's, to ring now or dismiss, focus going on once the last is answered", () => {
    act(() => {
      snoozed(alarm("a", "Stand up"));
      snoozed(alarm("b", "Stretch", { agent: "Bo", agentKey: "dw/bo" }));
      snoozed(alarm("c", "Drink water", { snoozeMinutes: 10 }));
    });
    const emptied = vi.fn();
    render(<AgentSnoozed agentKey="dw/ada" onEmptied={emptied} />);
    expect(screen.getAllByRole("listitem").map((r) => r.textContent)).toEqual([
      `Stand upBack ${clock(NOW + 5 * MIN)}Ring nowDismiss`,
      `Drink waterBack ${clock(NOW + 10 * MIN)}Ring nowDismiss`,
    ]);
    const water = screen.getByRole("button", { name: "Dismiss “Drink water”" });
    act(() => water.focus());
    fireEvent.click(water);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Dismiss “Stand up”" }));
    act(() => screen.getByRole("button", { name: "Ring “Stand up” now" }).focus());
    fireEvent.click(screen.getByRole("button", { name: "Ring “Stand up” now" }));
    expect(emptied).toHaveBeenCalledOnce();
    expect(screen.queryByText("Snoozed")).toBeNull();
    expect(useAlarms.getState().ringing.map((r) => r.id)).toEqual(["a"]);
    expect(useAlarms.getState().snoozed.map((s) => s.alarm.id)).toEqual(["b"]);
  });

  it("leaves focus be when it left the rows before one went", async () => {
    act(() => snoozed(alarm("a", "Stand up")));
    const emptied = vi.fn();
    render(<AgentSnoozed agentKey="dw/ada" onEmptied={emptied} />);
    const ring = screen.getByRole("button", { name: "Ring “Stand up” now" });
    act(() => ring.focus());
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    await act(async () => ring.blur());
    act(() => vi.advanceTimersByTime(5 * MIN));
    expect(useAlarms.getState().ringing.map((r) => r.id)).toEqual(["a"]);
    expect(document.activeElement).toBe(document.body);
    expect(emptied).not.toHaveBeenCalled();
  });
});
