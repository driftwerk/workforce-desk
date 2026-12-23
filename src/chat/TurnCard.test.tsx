import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentListChip, TurnCard, TurnOutcome } from "./TurnCard";
import { emptyConversation } from "./conversation";
import { useChat } from "./store";
import { useSettings } from "../settings/store";
import type { Turn } from "./conversation";
import type { Live } from "./turnStatus";
import type { ChatMessage, TurnProgress } from "./types";

const T0 = Date.parse("2026-12-07T19:00:00Z");
beforeEach(() => void vi.useFakeTimers({ now: T0 }));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const progress: TurnProgress = {
  steps: [
    { tool: "web.search", detail: "tower bridge", age_ms: 90_000, took_ms: 3_000, ok: true },
    { tool: "coding.claude", detail: "Build the page", age_ms: 60_000 },
  ],
  earlier: 0,
  earlier_ms: 0,
  session: {
    actions: Array.from({ length: 6 }, (_, i) => ({ text: `Ran step ${i + 1}`, age_ms: 60_000 - i * 5_000, took_ms: 1_000, ok: true })),
    total: 6,
    quiet_ms: 20_000,
  },
  plan: [
    { label: "Gather images", state: "done", took_ms: 30_000 },
    { label: "Build the page", state: "active", took_ms: 10_000 },
  ],
  quiet_ms: 20_000,
};
const turn = (card?: TurnProgress): Turn => ({
  ref: "t1",
  replyId: null,
  text: "",
  working: null,
  tools: [],
  attachments: [],
  state: "live",
  acked: true,
  since: T0 - 120_000,
  ...(card ? { progress: { card, at: T0 } } : {}),
});
const live = (more: Partial<Live> = {}): Live => ({
  working: { since: T0 - 120_000, at: T0 - 60_000, phase: "working", step: "Running coding.claude" },
  turn: turn(progress),
  prompts: 0,
  ...more,
});

describe("a turn's card", () => {
  it("shows its status, clock, heartbeat, plan and the step it is on with its session", () => {
    render(<TurnCard agent="allan" name="Allan" live={live()} />);
    expect(screen.getByText("Working")).toBeTruthy();
    expect(screen.getByText("2m 00s")).toBeTruthy();
    expect(screen.getByText("Active 20s ago")).toBeTruthy();
    expect(screen.getByText("Last: Ran step 6")).toBeTruthy();
    expect(screen.getByText("1 of 2 done")).toBeTruthy();
    expect(screen.getByText("Build the page", { selector: ".turn-current-title" })).toBeTruthy();
    expect(screen.queryByText("Ran step 2")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open session" }));
    expect(screen.getByText("Ran step 1")).toBeTruthy();
    expect(screen.getByRole("button", { name: "1 earlier step · 3s ▸" })).toBeTruthy();
  });

  it("turns amber with Nudge and Restart step once it has been quiet three minutes, and recovers by itself", () => {
    const nudge = vi.fn();
    const restart = vi.fn();
    const { rerender } = render(<TurnCard agent="allan" name="Allan" live={live()} onNudge={nudge} onRestart={restart} />);
    expect(screen.queryByRole("button", { name: "Nudge it" })).toBeNull();
    vi.advanceTimersByTime(161_000);
    rerender(<TurnCard agent="allan" name="Allan" live={live()} onNudge={nudge} onRestart={restart} />);
    expect(document.querySelector(".turn-card")!.getAttribute("data-status")).toBe("stuck");
    expect(screen.getByText("Looks stuck")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Nudge it" }));
    fireEvent.click(screen.getByRole("button", { name: "Restart step" }));
    expect([nudge.mock.calls.length, restart.mock.calls.length]).toEqual([1, 1]);
    const heard = { ...live(), turn: { ...turn(progress), progress: { card: { ...progress, quiet_ms: 0 }, at: Date.now() } } };
    rerender(<TurnCard agent="allan" name="Allan" live={heard} onNudge={nudge} onRestart={restart} />);
    expect(document.querySelector(".turn-card")!.getAttribute("data-status")).toBe("working");
  });

  it("says where a paused turn stopped, leaving Pause, Stop and Resume to the activity line", () => {
    render(<TurnCard agent="allan" name="Allan" live={live({ working: null, paused: { since: T0 - 120_000, at: T0, steps: 2 } })} />);
    expect(screen.getByText("Paused at step 2")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Pause|Stop|Resume/ })).toBeNull();
    expect(document.querySelector(".turn-card [aria-live]")).toBeNull();
  });

  it("shows what an older hub tells, without a heartbeat it can't know", () => {
    render(<TurnCard agent="allan" name="Allan" live={live({ turn: turn() })} tools={[{ name: "web.search: tower bridge", done: false, startedAt: T0 - 5_000 }]} />);
    expect(screen.getByText("Running coding.claude · 1m 0s")).toBeTruthy();
    expect(screen.getByText("tower bridge", { selector: ".turn-current-title" })).toBeTruthy();
    expect(screen.queryByText(/^Active/)).toBeNull();
  });
});

describe("how a turn ended", () => {
  const answer = (more: Partial<ChatMessage>): ChatMessage => ({ id: "r1", role: "assistant", content: "x", at: "2026-12-07T19:00:00Z", status: "complete", tools: [], ...more });

  it("folds what it took into a chip that opens its steps", () => {
    const onSteps = vi.fn();
    render(<TurnOutcome chatKey="allan" message={answer({})} done={{ ms: 65_000, steps: 3, tokens: 42_000, cost: 0.31 }} latest onSteps={onSteps} />);
    fireEvent.click(screen.getByRole("button", { name: "Thought for 1m 05s · 3 steps" }));
    expect(onSteps).toHaveBeenCalledWith("r1", expect.any(HTMLButtonElement));
    expect(screen.queryByText("Done")).toBeNull();
  });

  it("counts a kept answer's steps where its time isn't known, and shows nothing for an answer still being written", () => {
    const steps = [
      { tool: "web.search", ok: true, ms: 1_200 },
      { tool: "fs.read", ok: true, ms: 300 },
    ];
    const { rerender } = render(<TurnOutcome chatKey="allan" message={answer({ steps })} latest onSteps={vi.fn()} />);
    expect(screen.getByRole("button", { name: "2 steps" })).toBeTruthy();
    rerender(<TurnOutcome chatKey="allan" message={answer({ steps, status: "streaming" })} latest onSteps={vi.fn()} />);
    expect(screen.queryByRole("button")).toBeNull();
    rerender(<TurnOutcome chatKey="allan" message={answer({})} latest onSteps={vi.fn()} />);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("keeps the chip's row while the answer is written, so the chip moves nothing as it comes", () => {
    const { rerender } = render(<TurnOutcome chatKey="allan" message={answer({ status: "streaming" })} latest onSteps={vi.fn()} />);
    const held = document.querySelector(".thought-chip-held")!;
    expect(held.getAttribute("aria-hidden")).toBe("true");
    expect(screen.queryByRole("button")).toBeNull();
    rerender(<TurnOutcome chatKey="allan" message={answer({})} done={{ ms: 65_000, steps: 3 }} latest onSteps={vi.fn()} />);
    expect(document.querySelector(".thought-chip-held")).toBeNull();
    expect(screen.getByRole("button", { name: "Thought for 1m 05s · 3 steps" }).className).toBe("thought-chip");
    rerender(<TurnOutcome chatKey="allan" message={answer({ status: "streaming", note: true })} latest onSteps={vi.fn()} />);
    expect(document.querySelector(".thought-chip")).toBeNull();
  });

  it("in a quiet chat, keeps no row for the chip, which shows over its answer pointed at or focused", () => {
    useSettings.setState({ chatActivity: "quiet" });
    const { rerender } = render(<TurnOutcome chatKey="allan" message={answer({ status: "streaming" })} latest onSteps={vi.fn()} />);
    expect(document.querySelector(".thought-chip")).toBeNull();
    rerender(<TurnOutcome chatKey="allan" message={answer({})} done={{ ms: 65_000, steps: 3 }} latest onSteps={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Thought for 1m 05s · 3 steps" }).className).toBe("thought-chip thought-chip-quiet");
    useSettings.setState({ chatActivity: "normal" });
  });

  it("is Failed, with Retry on the latest answer", () => {
    const asked = answer({ id: "u1", role: "user", content: "build it" });
    const { rerender } = render(<TurnOutcome chatKey="allan" message={answer({ status: "error" })} asked={asked} latest onSteps={vi.fn()} />);
    expect(screen.getByText("Failed")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    rerender(<TurnOutcome chatKey="allan" message={answer({ status: "error" })} asked={asked} latest={false} onSteps={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });
});

describe("an agent's row in the list", () => {
  it("shows its turn's status while one runs, Queued while messages wait, and nothing while idle", () => {
    const idle = emptyConversation();
    useChat.setState({ conversations: { "dw/allan": idle }, paused: {}, queues: {} });
    const { container, rerender } = render(<AgentListChip chatKey="dw/allan" />);
    expect(container.textContent).toBe("");
    useChat.setState({ queues: { "dw/allan": { items: [{ id: "q1", text: "and staging" }], paused: false } } });
    rerender(<AgentListChip chatKey="dw/allan" />);
    expect(screen.getByText("Queued")).toBeTruthy();
    useChat.setState({ conversations: { "dw/allan": { ...idle, working: live().working, turns: { t1: turn(progress) } } } });
    rerender(<AgentListChip chatKey="dw/allan" />);
    expect(screen.getByText("Working")).toBeTruthy();
  });
});
