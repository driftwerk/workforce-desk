import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { PlanReading } from "../hub/types";
import type { TopBarUi } from "./topBar";

const NOW = Date.parse("2026-12-16T12:00:00Z");

let ui: TopBarUi = { items: [], percent: true };
let cards: unknown[] = [];

vi.mock("./store", () => ({
  useBoard: () => ({ cards, unmatched: [] }),
  useFloorTick: () => {},
}));
vi.mock("./PlanCards", async (orig) => ({
  ...(await orig<typeof import("./PlanCards")>()),
  useTitle: () => (c: { name: string }) => c.name,
  useNow: () => NOW,
}));
vi.mock("./topBar", async (orig) => ({
  ...(await orig<typeof import("./topBar")>()),
  useTopBarUi: () => ui,
}));

const { TitleRow } = await import("./TopBarUsage");

const reading = (windows: [number, number][]): PlanReading => ({
  kind: "claude",
  where: "mac",
  account: null,
  plan: "max",
  observedAt: new Date(NOW - 60_000).toISOString(),
  windows: windows.map(([minutes, usedPercent]) => ({ minutes, usedPercent, resetsAt: new Date(NOW + 3_600_000).toISOString() })),
});

const card = (key: string, name: string, windows: [number, number][]) => ({ key, name, kind: "claude", plan: "max", state: "reading", reading: reading(windows) });

beforeEach(() => {
  cards = [card("claude:a", "Kingsley Apple", [[10_080, 71]]), card("claude:b", "Kingsley Starmoire", [[10_080, 92]]), card("chatgpt:c", "Kingsley Gmail", [[300, 12], [10_080, 48]])];
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("TitleRow", () => {
  it("shows only the centre until an account is put in the strip", () => {
    ui = { items: [], percent: true };
    render(
      <TitleRow left={288}>
        <span>talk</span>
      </TitleRow>,
    );
    expect(screen.getByText("talk")).toBeTruthy();
    expect(screen.queryByRole("group", { name: /Plan usage/ })).toBeNull();
  });

  it("puts each account on its side, named, with its limits' bars", () => {
    ui = {
      items: [
        { key: "claude:a", side: "left", hidden: [] },
        { key: "chatgpt:c", side: "right", hidden: [] },
      ],
      percent: true,
    };
    render(<TitleRow left={288}>{null}</TitleRow>);
    const left = screen.getByRole("group", { name: "Plan usage, left" });
    const right = screen.getByRole("group", { name: "Plan usage, right" });
    expect(within(left).getByText("Kingsley Apple")).toBeTruthy();
    expect(within(left).getByText("71%")).toBeTruthy();
    expect(left.querySelector(".plan-fill-high")).toBeTruthy();
    expect(within(right).getByText("5h")).toBeTruthy();
    expect(within(right).getByText("wk")).toBeTruthy();
    expect(within(right).getByRole("button").getAttribute("aria-label")).toMatch(/^Kingsley Gmail: 12% of the 5-hour limit used, resets .*; 48% of the weekly limit used/);
  });

  it("opens the details of a widget", () => {
    ui = { items: [{ key: "claude:b", side: "left", hidden: [] }], percent: false };
    render(<TitleRow left={288}>{null}</TitleRow>);
    expect(screen.queryByText("92%")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Kingsley Starmoire/ }));
    expect(screen.getByText(/92% of the weekly limit used/)).toBeTruthy();
  });

  it("folds the widgets that don't fit into +N, in order", () => {
    // Past the second widget, each wraps onto the hidden line.
    vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) {
      const box = this.parentElement;
      return box?.classList.contains("title-usage") && [...box.children].indexOf(this) >= 2 ? 40 : 0;
    });
    ui = {
      items: [
        { key: "claude:a", side: "left", hidden: [] },
        { key: "claude:b", side: "left", hidden: [] },
        { key: "chatgpt:c", side: "left", hidden: [] },
      ],
      percent: true,
    };
    render(<TitleRow left={288}>{null}</TitleRow>);
    const more = screen.getByRole("button", { name: "1 more: Kingsley Gmail" });
    expect(more.textContent).toBe("+1");
    fireEvent.click(more);
    expect(screen.getByRole("dialog", { name: "More plan usage" })).toBeTruthy();
  });
});
