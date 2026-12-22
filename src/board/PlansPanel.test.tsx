import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePlans } from "../crew/planStore";
import { BOARD, PlanHub } from "../crew/planTesting";
import type { BossPlan } from "../hub/types";
import { PlansPanel } from "./PlansPanel";
import { useBoard } from "./store";

const plan = (id: string, over: Partial<BossPlan>): BossPlan => ({ ...new PlanHub().summary(), id, state: "running", approvedRevision: 1, ...over });

const shown = (plans: BossPlan[], over: Partial<Parameters<typeof PlansPanel>[0]> = {}) => {
  const props = { id: "plans", board: BOARD, plans, shown: null, finished: false, onFinished: vi.fn(), onNew: vi.fn(), newWhy: null, overlay: false, onClose: vi.fn(), ...over };
  render(<PlansPanel {...props} />);
  return props;
};

beforeEach(() => {
  usePlans.setState({ plans: {}, details: {}, refusals: {} });
  useBoard.setState({ tickets: {}, plan: null });
});
afterEach(cleanup);

describe("a board's Plans panel, with no plan chosen", () => {
  it("makes a new plan, or says why it can't", () => {
    const props = shown([]);
    expect(screen.getByText("No plans on this board yet. New plan picks tickets for its boss to plan.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "New plan" }));
    expect(props.onNew).toHaveBeenCalledOnce();
    cleanup();
    const refused = shown([], { newWhy: "This board’s group has no boss to plan it" });
    const button = screen.getByRole("button", { name: "New plan" });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.getAttribute("title")).toBe("This board’s group has no boss to plan it");
    fireEvent.click(button);
    expect(refused.onNew).not.toHaveBeenCalled();
  });

  it("shows each plan going as a card that chooses it, the finished folded with the day each finished", () => {
    const going = plan("p1", { goal: "Refunds", state: "paused", paused: "person" });
    const done = plan("p2", { goal: "Agency queues", state: "done", updatedAt: "2026-12-03T10:00:00.000Z" });
    const ended = plan("p3", { goal: "Old idea", state: "dropped", updatedAt: "2026-12-12T10:00:00.000Z" });
    const props = shown([going, done, ended]);
    expect(screen.getByText("1 active · 2 finished")).toBeTruthy();
    const card = screen.getByRole("button", { name: "Plan: Refunds" });
    expect(within(card).getByText("Paused: you paused it")).toBeTruthy();
    expect(screen.queryByText("Agency queues")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show 2 finished plans" }));
    expect(props.onFinished).toHaveBeenCalledWith(true);
    fireEvent.click(card);
    expect(useBoard.getState().plan).toBe("p1");
    cleanup();
    shown([going, done, ended], { finished: true });
    const day = (at: string) => new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });
    expect(screen.getByRole("button", { name: `Agency queues: Done, ${day(done.updatedAt)}` })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: `Old idea: Dropped, ${day(ended.updatedAt)}` }));
    expect(useBoard.getState().plan).toBe("p3");
  });

  it("describes each card by where it stands, what it needs, and the hub's refusal", () => {
    usePlans.setState({ refusals: { p1: { text: "The hub refused to pause it" } } });
    shown([plan("p1", { goal: "Refunds", state: "paused", paused: "person" })]);
    const card = screen.getByRole("button", { name: "Plan: Refunds" });
    const described = card
      .getAttribute("aria-describedby")!
      .split(" ")
      .map((id) => document.getElementById(id)!.textContent);
    expect(described).toEqual(["Paused", "0 of 4 done", "Paused: you paused it", "The hub refused to pause it"]);
  });

  it("turns finished plans off again once none is left", () => {
    const props = shown([plan("p1", { goal: "Refunds" })], { finished: true });
    expect(props.onFinished).toHaveBeenCalledWith(false);
  });
});
