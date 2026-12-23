import { describe, expect, it } from "vitest";
import { emptyConversation, type Turn, type Working } from "./conversation";
import { agentStatus, agentTally, footerOf, heartbeatOf, liveOf, planOf, QUIET_STUCK_MS, sessionOf, stepsOf, STALL_MS, summaryOf, turnClock, turnStatus, type Live } from "./turnStatus";
import type { TurnProgress } from "./types";

const T0 = Date.parse("2026-12-07T19:00:00Z");
const working = (more: Partial<Working> = {}): Working => ({ since: T0, at: T0, phase: "working", step: "Running coding.claude", ...more });
const card = (more: Partial<TurnProgress> = {}): TurnProgress => ({ steps: [], earlier: 0, earlier_ms: 0, quiet_ms: 0, ...more });
const turn = (progress?: TurnProgress, at = T0, more: Partial<Turn> = {}): Turn => ({
  ref: "t1",
  replyId: null,
  text: "",
  working: working(),
  tools: [],
  attachments: [],
  state: "live",
  acked: true,
  since: T0,
  ...(progress ? { progress: { card: progress, at } } : {}),
  ...more,
});
const live = (more: Partial<Live> = {}): Live => ({ working: working(), turn: turn(card()), prompts: 0, ...more });

describe("a turn's status", () => {
  it("says what the turn is doing in one word", () => {
    expect(turnStatus(live({ working: working({ phase: "sending" }) }), T0)).toBe("starting");
    expect(turnStatus(live({ working: working({ phase: "thinking" }) }), T0)).toBe("thinking");
    expect(turnStatus(live(), T0)).toBe("working");
    expect(turnStatus(live({ working: working({ phase: "writing" }) }), T0)).toBe("writing");
    expect(turnStatus(live({ prompts: 1 }), T0)).toBe("needs_you");
    expect(turnStatus(live({ paused: { since: T0, at: T0, steps: 2 } }), T0)).toBe("paused");
    expect(turnStatus(live({ turn: turn(card(), T0, { state: "failed" }) }), T0)).toBe("failed");
    expect(turnStatus(live({ working: null }), T0)).toBe("done");
  });

  it("looks stuck after three quiet minutes counted on from the card, and recovers when it is heard from", () => {
    const quiet = live({ turn: turn(card({ quiet_ms: 60_000 }), T0) });
    expect(turnStatus(quiet, T0 + STALL_MS - 60_001)).toBe("working");
    expect(turnStatus(quiet, T0 + STALL_MS - 60_000)).toBe("stuck");
    const heard = live({ turn: turn(card({ quiet_ms: 0 }), T0 + STALL_MS) });
    expect(turnStatus(heard, T0 + STALL_MS + 1_000)).toBe("working");
  });

  it("says what a boss's silent turn is doing and for how long, and looks stuck once nothing is heard of it", () => {
    const own = (doing: Live["doing"]) => live({ working: working({ phase: "thinking", step: "Thinking" }), turn: undefined, doing });
    const tool = own({ kind: "tool", tool: "crew.sessions: open", since: T0 });
    expect(turnStatus(tool, T0 + 134_000)).toBe("working");
    expect(heartbeatOf("working", tool, [], [], T0 + 134_000)).toEqual({ headline: "Running crew.sessions · 2m 14s", detail: null });
    const thinking = own({ kind: "thinking", since: T0 });
    expect(turnStatus(thinking, T0 + 150_000)).toBe("thinking");
    expect(heartbeatOf("thinking", thinking, [], [], T0 + 150_000).headline).toBe("Thinking · 2m 30s");
    const quiet = own({ kind: "quiet", since: T0 });
    expect(turnStatus(quiet, T0 + QUIET_STUCK_MS - 1)).toBe("thinking");
    expect(turnStatus(quiet, T0 + QUIET_STUCK_MS)).toBe("stuck");
    expect(heartbeatOf("stuck", quiet, [], [], T0 + 90_000)).toEqual({
      headline: "No word from the model · 1m 30s",
      detail: "It stops and starts again by itself if it stays quiet",
    });
    const c = { ...emptyConversation(), working: working(), ownDoing: { kind: "quiet" as const, since: T0 } };
    expect(liveOf(c)?.doing).toEqual({ kind: "quiet", since: T0 });
    expect(liveOf({ ...c, ownDoing: undefined })?.doing).toBeUndefined();
  });

  it("never looks stuck on a hub that sends no card", () => {
    expect(turnStatus(live({ turn: turn() }), T0 + 60 * 60_000)).toBe("working");
    expect(heartbeatOf("working", live({ turn: turn() }), [], [], T0 + 5_000)).toEqual({ headline: "Running coding.claude · 5s", detail: null });
  });

  it("is rate limited while the provider holds it, and says when it goes on", () => {
    const held = live({ working: working({ phase: "waiting", step: "Retrying (rate limited)" }), turn: turn(card({ resumes_in_ms: 180_000, steps: [{ tool: "web.search", age_ms: 1, took_ms: 1, ok: true }] })) });
    expect(turnStatus(held, T0)).toBe("rate_limited");
    expect(heartbeatOf("rate_limited", held, [], [], T0 + 60_000)).toEqual({ headline: "Paused by the provider", detail: "Resumes in about 2m · nothing is lost" });
    expect(summaryOf("rate_limited", held, 1, T0)).toMatch(/^Step 1 · resumes ~/);
  });

  it("stops its clock when you pause it", () => {
    const paused = live({ paused: { since: T0, at: T0 + 90_000, steps: 3 } });
    expect(turnClock(paused, T0 + 10 * 60_000)).toBe(90_000);
    expect(summaryOf("paused", paused, 3, T0)).toBe("Paused at step 3");
  });
});

describe("a turn's card", () => {
  const progress = card({
    steps: [
      { tool: "web.search", detail: "tower bridge history", age_ms: 120_000, took_ms: 4_000, ok: true },
      { tool: "coding.claude", detail: "Build the page", age_ms: 60_000 },
    ],
    earlier: 3,
    earlier_ms: 30_000,
    session: {
      actions: [
        { text: "Edited src/TowerBridge.tsx (+12 −3)", age_ms: 50_000, took_ms: 200, ok: true },
        { text: "Ran npm test", age_ms: 20_000 },
      ],
      total: 9,
      quiet_ms: 20_000,
    },
    plan: [
      { label: "Gather images", state: "done", took_ms: 40_000 },
      { label: "Build the page", state: "active", took_ms: 10_000 },
      { label: "Render", state: "todo" },
    ],
    usage: { input_tokens: 52_000, output_tokens: 6_400, cost_usd: 0.31 },
    quiet_ms: 20_000,
  });
  const l = live({ turn: turn(progress, T0 + 200_000) });

  it("times its steps and the session's actions on this computer's clock", () => {
    const { steps, earlier, earlierMs } = stepsOf(l, [], T0);
    expect(steps.map((s) => [s.name, s.startedAt, s.tookMs])).toEqual([
      ["web.search", T0 + 80_000, 4_000],
      ["coding.claude", T0 + 140_000, undefined],
    ]);
    expect([earlier, earlierMs]).toEqual([3, 30_000]);
    expect(sessionOf(l.turn?.progress)).toEqual({
      actions: [
        { text: "Edited src/TowerBridge.tsx (+12 −3)", at: T0 + 150_000, tookMs: 200, ok: true },
        { text: "Ran npm test", at: T0 + 180_000 },
      ],
      total: 9,
    });
  });

  it("says how lately it was active and what it last did, and what went quiet once it is stuck", () => {
    const { steps } = stepsOf(l, [], T0);
    const actions = sessionOf(l.turn?.progress)!.actions;
    expect(heartbeatOf("working", l, steps, actions, T0 + 210_000)).toEqual({ headline: "Active 30s ago", detail: "Last: Ran npm test" });
    const stuck = heartbeatOf("stuck", l, steps, actions, T0 + 200_000 + STALL_MS);
    expect(stuck.headline).toBe("No activity for 3m 20s");
    expect(stuck.detail).toMatch(/^npm test has given nothing since /);
  });

  it("marks the plan's item under way as stuck or waiting on you, and counts on its time", () => {
    expect(planOf("working", l.turn?.progress, T0 + 205_000)).toEqual({
      items: [
        { label: "Gather images", mark: "done", note: "40s" },
        { label: "Build the page", mark: "active", note: "15s" },
        { label: "Render", mark: "todo", note: "" },
      ],
      done: 1,
    });
    expect(planOf("stuck", l.turn?.progress, T0 + 200_000)!.items[1]!.mark).toBe("stuck");
    expect(planOf("needs_you", l.turn?.progress, T0 + 200_000)!.items[1]).toMatchObject({ mark: "ask", note: "needs you" });
    expect(planOf("working", turn(card()).progress, T0)).toBeNull();
  });

  it("says in its footer when it started, its steps and what it has spent", () => {
    const [started, ...rest] = footerOf(l, 5, T0);
    expect(started).toMatch(/^Started /);
    expect(rest).toEqual(["5 steps", "58k tokens · $0.31 so far"]);
    const onPlan = live({ turn: turn(card({ usage: { input_tokens: 900, output_tokens: 10 } })) });
    expect(footerOf(onPlan, 0, T0).slice(1)).toEqual(["910 tokens"]);
  });

  it("says in its footer what's left of its budget today, where one applies", () => {
    const budgeted = (left: number) => live({ turn: turn(card({ budget_left_usd: left })) });
    expect(footerOf(budgeted(4.2), 0, T0).slice(1)).toEqual(["Budget left: $4.20 today"]);
    expect(footerOf(budgeted(0), 2, T0).slice(1)).toEqual(["2 steps", "Budget left: $0.00 today"]);
    expect(footerOf(live(), 0, T0)).toHaveLength(1);
  });

  it("falls back to the tools an older hub names", () => {
    const tools = [{ name: "web.search: tower bridge · 4s", done: true, startedAt: T0, endedAt: T0 + 4_000 }];
    expect(stepsOf(live({ turn: turn() }), tools, T0).steps).toEqual([{ name: "web.search", detail: "tower bridge", startedAt: T0, tookMs: 4_000, ok: true }]);
  });
});

describe("an agent's status", () => {
  it("is its turn's while one runs, Queued while messages wait, nothing while idle", () => {
    const idle = emptyConversation();
    expect(agentStatus(idle, { now: T0 })).toBeNull();
    expect(agentStatus(idle, { now: T0, queued: true })).toBe("queued");
    expect(agentStatus(undefined, { now: T0, queued: true })).toBe("queued");
    const busy = { ...idle, working: working({ phase: "thinking" }), turns: { t1: turn(card({ quiet_ms: STALL_MS })) } };
    expect(agentStatus(busy, { now: T0 })).toBe("stuck");
    expect(agentStatus(idle, { now: T0, paused: { since: T0, at: T0, steps: 0 } })).toBe("paused");
  });
});

describe("the agents' tally", () => {
  const idle = emptyConversation();
  const busy = { ...idle, working: working({ phase: "thinking" }), turns: { t1: turn(card()) } };
  const stuck = { ...busy, turns: { t1: turn(card({ quiet_ms: STALL_MS })) } };
  const options = { allow_once: true, deny_once: true, allow_always: false, deny_always: false };
  const asking = { ...busy, prompts: [{ requestId: "r1", content: "Run the tests", tool: "shell", options, turnRef: "t1" }] };

  it("counts each agent once, by its most pressing status across its DM and its threads", () => {
    expect(
      agentTally(
        {
          "local/atlas": busy,
          "local/atlas#m1": stuck,
          "local/scout": asking,
          "local/scout#m2": busy,
          "local/nova": busy,
          "local/idle": idle,
          "remote/atlas": busy,
        },
        {},
        T0,
      ),
    ).toEqual({ needsYou: 1, stuck: 1, working: 2 });
  });

  it("leaves out paused and idle agents, and sees an agent go quiet as time passes", () => {
    const quiet = { ...busy, turns: { t1: turn(card({ quiet_ms: STALL_MS - 1_000 })) } };
    expect(agentTally({ "local/atlas": busy }, { "local/atlas": { since: T0, at: T0, steps: 0 } }, T0)).toEqual({ needsYou: 0, stuck: 0, working: 0 });
    expect(agentTally({ "local/atlas": quiet }, {}, T0)).toEqual({ needsYou: 0, stuck: 0, working: 1 });
    expect(agentTally({ "local/atlas": quiet }, {}, T0 + 1_000)).toEqual({ needsYou: 0, stuck: 1, working: 0 });
  });

  it("counts an agent held by a rate limit as at work", () => {
    const held = { ...busy, working: working({ phase: "waiting", wait: 30 }) };
    expect(agentTally({ "local/atlas": held }, {}, T0)).toEqual({ needsYou: 0, stuck: 0, working: 1 });
  });
});
