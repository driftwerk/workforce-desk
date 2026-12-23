import { describe, expect, it } from "vitest";
import { activityOf } from "../settings/chatActivity";
import { lastTurn, lineMeta, lineWords, queueLabel, reserveFloor, reserveOf, RESERVE_PX, thoughtLabel } from "./activity";
import type { Turn } from "./conversation";
import { turnView, type Live } from "./turnStatus";
import type { ChatMessage, TurnProgress } from "./types";

const T0 = Date.parse("2026-12-23T10:00:00Z");

const turn = (card?: TurnProgress): Turn => ({
  ref: "t1",
  replyId: null,
  text: "",
  working: null,
  tools: [],
  attachments: [],
  state: "live",
  acked: true,
  since: T0 - 33_000,
  ...(card ? { progress: { card, at: T0 } } : {}),
});

const card = (more: Partial<TurnProgress> = {}): TurnProgress => ({
  steps: [
    { tool: "web.search", detail: "nightly run", age_ms: 20_000, took_ms: 2_000, ok: true },
    { tool: "exec.run", detail: "Running the 3 failing tests", age_ms: 5_000 },
  ],
  earlier: 3,
  earlier_ms: 9_000,
  quiet_ms: 0,
  ...more,
});

const live = (more: Partial<Live> = {}): Live => ({
  working: { since: T0 - 33_000, at: T0 - 1_000, phase: "working", step: "Running exec.run" },
  turn: turn(card()),
  prompts: 0,
  ...more,
});

const wordsOf = (l: Live, now = T0) => {
  const v = turnView(l, [], now);
  return lineWords(v.status, l, v.steps, now);
};

describe("the activity line's words", () => {
  it("say the step under way, never its clock", () => {
    expect(wordsOf(live())).toBe("Running the 3 failing tests");
    expect(wordsOf(live(), T0 + 7_000)).toBe("Running the 3 failing tests");
  });

  it("say what the turn waits on, how it stopped, or that it writes", () => {
    expect(wordsOf(live({ paused: { since: T0 - 33_000, at: T0, steps: 5 } }))).toBe("Paused");
    expect(wordsOf(live({ prompts: 1 }))).toBe("Waiting for your answer");
    expect(wordsOf(live({ working: { since: T0 - 33_000, at: T0, phase: "writing", step: "" } }))).toBe("Writing the answer");
    expect(wordsOf(live({ working: { since: T0 - 1_000, at: T0, phase: "sending", step: "" }, turn: undefined }))).toBe("Starting");
    expect(wordsOf(live({ turn: turn(card({ quiet_ms: 200_000 })) }))).toBe("No activity for 3m 20s");
  });

  it("fall back to what a boss's own turn runs, or to thinking", () => {
    expect(wordsOf(live({ turn: undefined, doing: { kind: "tool", tool: "crew.sessions: list", since: T0 - 2_000 } }))).toBe("Running crew.sessions");
    expect(wordsOf(live({ turn: undefined, working: { since: T0 - 2_000, at: T0, phase: "thinking", step: "" } }))).toBe("Thinking");
  });

  it("put the clock and the step beside them", () => {
    expect(lineMeta(live(), 5, T0)).toBe("33s · Step 5");
    expect(lineMeta(live(), 0, T0 + 30_000)).toBe("1m 03s");
  });
});

describe("an answer's chip", () => {
  it("says what its turn took, as far as it's known", () => {
    expect(thoughtLabel({ ms: 41_000, steps: 6 }, 0)).toBe("Thought for 41s · 6 steps");
    expect(thoughtLabel({ ms: 3_000, steps: 0 }, 0)).toBe("Thought for 3s");
    expect(thoughtLabel(undefined, 1)).toBe("1 step");
    expect(thoughtLabel(undefined, 0)).toBeNull();
  });

  it("is the latest answer's, for the line once the agent is ready", () => {
    const m = (id: string, more: Partial<ChatMessage> = {}): ChatMessage => ({ id, role: "assistant", content: id, at: "2026-12-23T10:00:00Z", status: "complete", tools: [], ...more });
    const steps = [{ tool: "fs.read", ok: true, ms: 10 }];
    expect(lastTurn([m("a1", { steps }), m("u1", { role: "user" })], undefined)).toEqual({ id: "a1", label: "1 step" });
    expect(lastTurn([m("a1", { steps }), m("a2")], undefined)).toBeNull();
    expect(lastTurn([m("a1"), m("n1", { note: true, steps })], { a1: { ms: 6_000, steps: 2 } })).toEqual({ id: "a1", label: "Thought for 6s · 2 steps" });
  });
});

describe("what's queued, on the line", () => {
  it("counts it, and says when it waits for you after a Stop", () => {
    expect(queueLabel(undefined)).toBeNull();
    expect(queueLabel({ items: [], paused: false })).toBeNull();
    expect(queueLabel({ items: [{ id: "q1", text: "a" }, { id: "q2", text: "b" }], paused: false })).toBe("2 queued");
    expect(queueLabel({ items: [{ id: "q1", text: "a" }], paused: true })).toBe("1 waiting");
  });
});

describe("the room a turn holds", () => {
  it("never gets shorter while held, its spacer making up what the turn's tail lost", () => {
    const start = reserveOf(reserveFloor(800), 0);
    expect(start).toEqual({ reserved: RESERVE_PX, pad: RESERVE_PX });
    const card = reserveOf(start.reserved, 420);
    expect(card).toEqual({ reserved: 420, pad: 0 });
    const answer = reserveOf(card.reserved, 120);
    expect(answer).toEqual({ reserved: 420, pad: 300 });
    expect(120 + answer.pad).toBe(card.reserved);
    expect(reserveOf(answer.reserved, 600)).toEqual({ reserved: 600, pad: 0 });
  });

  it("starts at most at 40% of a short pane", () => {
    expect(reserveFloor(200)).toBe(80);
    expect(reserveFloor(2000)).toBe(RESERVE_PX);
  });
});

describe("the choice of how much shows", () => {
  it("reads anything unknown as Normal", () => {
    expect(activityOf("quiet")).toBe("quiet");
    expect(activityOf("everything")).toBe("everything");
    expect(activityOf(undefined)).toBe("normal");
    expect(activityOf("loud")).toBe("normal");
  });
});
