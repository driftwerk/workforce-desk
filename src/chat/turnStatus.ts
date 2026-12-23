import { elapsed } from "../rooms/progress";
import { statusOf as lineOf, type ConversationState, type HeardProgress, type OwnDoing, type Turn, type Working } from "./conversation";
import { splitKey } from "./thread";
import { toolNameOf } from "./toolLine";
import type { PlanItem, ToolCall } from "./types";

// What a turn being worked on shows: one status vocabulary, the same on the
// turn's card, the agent's header and the agent list, and
// the card's heartbeat, plan, steps and footer, all worked out from the
// turn and the time it is now.

export type TurnStatus =
  | "queued"
  | "starting"
  | "thinking"
  | "working"
  | "writing"
  | "needs_you"
  | "rate_limited"
  | "stuck"
  | "paused"
  | "failed"
  | "done";

/** The theme token a status is drawn in. */
export type Tone = "working" | "blocked" | "done" | "idle" | "signal" | "failed";

export const STATUS: Record<TurnStatus, { label: string; tone: Tone }> = {
  queued: { label: "Queued", tone: "idle" },
  starting: { label: "Starting", tone: "working" },
  thinking: { label: "Thinking", tone: "working" },
  working: { label: "Working", tone: "working" },
  writing: { label: "Writing", tone: "signal" },
  needs_you: { label: "Needs you", tone: "blocked" },
  rate_limited: { label: "Rate limited", tone: "idle" },
  stuck: { label: "Looks stuck", tone: "blocked" },
  paused: { label: "Paused", tone: "idle" },
  failed: { label: "Failed", tone: "failed" },
  done: { label: "Done", tone: "done" },
};

/** The statuses that are under way: their dot pulses and the card's top
 *  bar sweeps. */
export const MOVING: ReadonlySet<TurnStatus> = new Set(["starting", "thinking", "working", "writing"]);

/** How long a turn may go with nothing from it or its session before it
 *  looks stuck. */
export const STALL_MS = 180_000;

/** How long a boss's turn its hub hears nothing of may go before it looks
 *  stuck: its hub stops it and starts again not long after. */
export const QUIET_STUCK_MS = 60_000;

/** A turn the person paused: when it started, and when they paused it. */
export interface PausedTurn {
  since: number;
  at: number;
  steps: number;
}

/** A turn as its card is drawn from: what it is doing, the turn itself
 *  where the hub names turns, how many questions it waits on you for, and
 *  whether you paused it. */
export interface Live {
  working: Working | null;
  turn?: Turn;
  prompts: number;
  paused?: PausedTurn;
  /** What a boss's own turn that has said nothing for a while is doing. */
  doing?: OwnDoing;
}

/** The turn a conversation's card is for: of the turns still going, the
 *  newest the hub sends a card for, else the newest it has said anything
 *  of, else the newest. */
export const currentTurn = (c: Pick<ConversationState, "turns">): Turn | undefined => {
  const going = Object.values(c.turns)
    .filter((t) => t.state === "live" || t.state === "stalled")
    .sort((a, b) => (a.since ?? 0) - (b.since ?? 0));
  return going.findLast((t) => t.progress) ?? going.findLast((t) => t.acked) ?? going.at(-1);
};

/** How long since the turn or its session last did anything; null where the
 *  hub sends no card, so a turn there never looks stuck. */
export const quietFor = (p: HeardProgress | undefined, now: number): number | null =>
  p ? p.card.quiet_ms + Math.max(0, now - p.at) : null;

/** How long until a rate-limited turn is tried again, if it says. */
export const resumesIn = (live: Live, now: number): number | null => {
  const p = live.turn?.progress;
  if (p?.card.resumes_in_ms !== undefined) return Math.max(0, p.card.resumes_in_ms - (now - p.at));
  const w = live.working;
  return w?.wait !== undefined ? Math.max(0, w.wait * 1000 - (now - w.at)) : null;
};

const isRateLimit = (w: Working): boolean => w.wait !== undefined || /rate limit/i.test(w.step);

export const turnStatus = (live: Live, now: number): TurnStatus => {
  if (live.paused) return "paused";
  if (live.turn?.state === "failed") return "failed";
  const w = live.working;
  if (!w) return live.prompts > 0 ? "needs_you" : "done";
  if (live.prompts > 0) return "needs_you";
  if (w.phase === "waiting") return isRateLimit(w) || resumesIn(live, now) ? "rate_limited" : "starting";
  if (w.phase === "sending") return "starting";
  if (w.phase === "writing") return "writing";
  const quiet = quietFor(live.turn?.progress, now);
  if (quiet !== null && quiet >= STALL_MS) return "stuck";
  const d = live.doing;
  if (d?.kind === "quiet" && now - d.since >= QUIET_STUCK_MS) return "stuck";
  if (d) return d.kind === "tool" ? "working" : "thinking";
  return w.phase === "thinking" ? "thinking" : "working";
};

/** When the turn started. */
export const turnSince = (live: Live, now: number): number => live.paused?.since ?? live.turn?.since ?? live.working?.since ?? now;

/** The time on the turn: it stops when it is paused. */
export const turnClock = (live: Live, now: number): number => Math.max(0, (live.paused?.at ?? now) - turnSince(live, now));

/** A step of the turn, by when it started on this computer's clock. */
export interface StepShown {
  name: string;
  detail: string;
  startedAt: number;
  tookMs?: number;
  ok?: boolean;
}

/** `ToolCall`s as an older hub tells them: `name: detail`, timed by when
 *  their frames came. */
const fromTools = (tools: readonly ToolCall[], now: number): StepShown[] =>
  tools.map((t) => {
    const detail = t.name.slice(toolNameOf(t.name).length).replace(/^: /, "").replace(/ · \d+s$/, "");
    return {
      name: toolNameOf(t.name),
      detail,
      startedAt: t.startedAt ?? now,
      ...(t.done ? { tookMs: t.endedAt !== undefined && t.startedAt !== undefined ? t.endedAt - t.startedAt : undefined, ok: true } : {}),
    };
  });

/** The turn's steps, oldest first, and how many came before them and what
 *  they took between them. */
export const stepsOf = (live: Live, tools: readonly ToolCall[], now: number): { steps: StepShown[]; earlier: number; earlierMs: number } => {
  const p = live.turn?.progress;
  if (!p) return { steps: fromTools(tools, now), earlier: 0, earlierMs: 0 };
  return {
    steps: p.card.steps.map((s) => ({
      name: s.tool,
      detail: s.detail ?? "",
      startedAt: p.at - s.age_ms,
      ...(s.took_ms !== undefined ? { tookMs: s.took_ms } : {}),
      ...(s.ok !== undefined ? { ok: s.ok } : {}),
    })),
    earlier: p.card.earlier,
    earlierMs: p.card.earlier_ms,
  };
};

/** A session's action, by when it happened on this computer's clock. */
export interface ActionShown {
  text: string;
  at: number;
  tookMs?: number;
  ok?: boolean;
}

export const sessionOf = (p: HeardProgress | undefined): { actions: ActionShown[]; total: number } | null => {
  const feed = p?.card.session;
  if (!p || !feed) return null;
  return {
    actions: feed.actions.map((a) => ({
      text: a.text,
      at: p.at - a.age_ms,
      ...(a.took_ms !== undefined ? { tookMs: a.took_ms } : {}),
      ...(a.ok !== undefined ? { ok: a.ok } : {}),
    })),
    total: feed.total,
  };
};

/** "19:12:40"; "19:08" without seconds. */
export const clockTime = (at: number, seconds = true): string =>
  new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", ...(seconds ? { second: "2-digit" } : {}) });

/** What went quiet, for a turn that looks stuck: the command a session is
 *  running, the step's tool, or the model. */
const quietOne = (steps: readonly StepShown[], actions: readonly ActionShown[]): string => {
  const running = actions.findLast((a) => a.tookMs === undefined);
  if (running) return running.text.replace(/^Ran /, "");
  const step = steps.findLast((s) => s.tookMs === undefined);
  return step ? step.name : "The model";
};

/** A turn at `now`: its status, its steps, and which step it is on. */
export const turnView = (live: Live, tools: readonly ToolCall[], now: number) => {
  const { steps, earlier, earlierMs } = stepsOf(live, tools, now);
  return { status: turnStatus(live, now), steps, earlier, earlierMs, count: live.paused?.steps ?? earlier + steps.length };
};


/** The last thing it did, in a few words. */
const lastDone = (steps: readonly StepShown[], actions: readonly ActionShown[], w: Working | null): string | null => {
  const action = actions.at(-1);
  if (action) return action.ok === false ? `${action.text} (failed)` : action.text;
  const step = steps.at(-1);
  if (step) return [step.name, step.detail].filter(Boolean).join(" — ");
  return w?.step ?? null;
};

/** What a boss's own turn is doing, in a few words, and for how long:
 *  "Running crew.sessions · 2m 14s". */
export const doingLine = (d: OwnDoing, now: number): string => {
  const what = d.kind === "tool" ? `Running ${toolNameOf(d.tool)}` : d.kind === "thinking" ? "Thinking" : "No word from the model";
  return `${what} · ${elapsed(now - d.since)}`;
};

/** "in about 3m", "in under a minute". */
const inAbout = (ms: number): string => (ms < 60_000 ? "in under a minute" : `in about ${Math.round(ms / 60_000)}m`);

/** The heartbeat line: how alive it is and what it last did. */
export const heartbeatOf = (
  status: TurnStatus,
  live: Live,
  steps: readonly StepShown[],
  actions: readonly ActionShown[],
  now: number,
): { headline: string; detail: string | null } => {
  const quiet = quietFor(live.turn?.progress, now);
  const d = live.doing;
  if (d && (status === "stuck" || MOVING.has(status)))
    return {
      headline: doingLine(d, now),
      detail: status === "stuck" ? "It stops and starts again by itself if it stays quiet" : null,
    };
  switch (status) {
    case "stuck":
      return {
        headline: `No activity for ${elapsed(quiet ?? 0)}`,
        detail: `${quietOne(steps, actions)} has given nothing since ${clockTime(now - (quiet ?? 0), false)}`,
      };
    case "rate_limited": {
      const resumes = resumesIn(live, now);
      return { headline: "Paused by the provider", detail: `${resumes === null ? "Resumes soon" : `Resumes ${inAbout(resumes)}`} · nothing is lost` };
    }
    case "paused":
      return { headline: "You paused it", detail: "Resume and it carries on from where it stopped" };
    case "needs_you":
      return { headline: "Waiting for you", detail: "Answer below and it carries on" };
    default: {
      const last = lastDone(steps, actions, live.working);
      const headline =
        quiet === null
          ? live.working
            ? lineOf(live.working, now)
            : STATUS[status].label
          : quiet < 2_000
            ? "Active just now"
            : `Active ${elapsed(quiet)} ago`;
      return { headline, detail: quiet === null || !last ? null : `Last: ${last}` };
    }
  }
};

/** The line beside the clock: where it has got to. */
export const summaryOf = (status: TurnStatus, live: Live, count: number, now: number): string => {
  const at = count ? `Step ${count}` : null;
  switch (status) {
    case "stuck":
      return at ? `${at} has gone quiet` : "It has gone quiet";
    case "rate_limited": {
      const resumes = resumesIn(live, now);
      return [at, resumes === null ? "waiting on the provider" : `resumes ~${clockTime(now + resumes, false)}`].filter(Boolean).join(" · ");
    }
    case "paused":
      return at ? `Paused at step ${count}` : "Paused";
    case "needs_you":
      return "Waiting on your answer";
    default:
      return at ?? live.working?.step ?? STATUS[status].label;
  }
};

/** How an item of the plan shows: its mark and the note beside it. */
export type PlanMark = "done" | "active" | "stuck" | "ask" | "todo";

export interface PlanShown {
  label: string;
  mark: PlanMark;
  note: string;
}

export const planOf = (status: TurnStatus, p: HeardProgress | undefined, now: number): { items: PlanShown[]; done: number } | null => {
  const plan = p?.card.plan;
  if (!p || !plan?.length) return null;
  const mark = (item: PlanItem): PlanMark =>
    item.state === "done" ? "done" : item.state === "todo" ? "todo" : status === "stuck" ? "stuck" : status === "needs_you" ? "ask" : "active";
  const items = plan.map((item) => {
    const m = mark(item);
    const took = item.took_ms === undefined ? null : item.took_ms + (item.state === "active" ? Math.max(0, now - p.at) : 0);
    return { label: item.label, mark: m, note: m === "ask" ? "needs you" : took === null ? "" : elapsed(took) };
  });
  return { items, done: plan.filter((i) => i.state === "done").length };
};

/** "58k", "1.2M". */
export const shortCount = (n: number): string =>
  n < 1_000 ? `${n}` : n < 1_000_000 ? `${Math.round(n / 1_000)}k` : `${(n / 1_000_000).toFixed(1)}M`;

/** "$0.31". */
export const dollars = (n: number): string => `$${n < 0.01 && n > 0 ? n.toFixed(3) : n.toFixed(2)}`;

/** The footer: when it started, its steps, what it has spent, and what's
 *  left of its budget today. */
export const footerOf = (live: Live, count: number, now: number): string[] => {
  const card = live.turn?.progress?.card;
  const usage = card?.usage;
  const spent = usage
    ? [`${shortCount(usage.input_tokens + usage.output_tokens)} tokens`, usage.cost_usd !== undefined ? `${dollars(usage.cost_usd)} so far` : null]
        .filter(Boolean)
        .join(" · ")
    : null;
  const left = card?.budget_left_usd !== undefined ? `Budget left: ${dollars(card.budget_left_usd)} today` : null;
  return [`Started ${clockTime(turnSince(live, now), false)}`, count ? `${count} step${count === 1 ? "" : "s"}` : null, spent, left].filter(
    (x): x is string => !!x,
  );
};

/** A conversation's turn as its card is drawn from, while one runs or
 *  waits on you or paused; null while it's idle. */
export const liveOf = (c: ConversationState, paused?: PausedTurn): Live | null =>
  c.working || paused || c.prompts.length
    ? { working: c.working, turn: currentTurn(c), prompts: c.prompts.length, paused, ...(c.ownDoing ? { doing: c.ownDoing } : {}) }
    : null;

/** What an agent is doing, for its row in the agent list: its turn's
 *  status while one runs, Queued while messages wait for it, nothing while
 *  it's idle. */
export const agentStatus = (
  c: ConversationState | undefined,
  opts: { paused?: PausedTurn; queued?: boolean; now: number },
): TurnStatus | null => {
  const live = c && liveOf(c, opts.paused);
  return live ? turnStatus(live, opts.now) : opts.queued ? "queued" : null;
};

/** How many agents are under way, look stuck, and wait on you: each once, by
 *  the most pressing status across its DM and its threads. */
export interface AgentTally {
  needsYou: number;
  stuck: number;
  working: number;
}

/** How pressing each of the tally's statuses is: an agent is counted under
 *  its most pressing one. */
const RANK: Record<keyof AgentTally, number> = { working: 0, stuck: 1, needsYou: 2 };

/** Where a status is counted: a rate-limited turn is still under way. */
const talliedAs = (status: TurnStatus | null): keyof AgentTally | null =>
  status === "needs_you" ? "needsYou" : status === "stuck" ? "stuck" : status && (MOVING.has(status) || status === "rate_limited") ? "working" : null;

export const agentTally = (
  conversations: Readonly<Record<string, ConversationState>>,
  paused: Readonly<Record<string, PausedTurn>>,
  now: number,
): AgentTally => {
  const byAgent = Object.entries(conversations).reduce((agents, [key, c]) => {
    const agent = splitKey(key).agent;
    const status = talliedAs(agentStatus(c, { paused: paused[key], now }));
    const had = agents.get(agent);
    return status && (!had || RANK[status] > RANK[had]) ? agents.set(agent, status) : agents;
  }, new Map<string, keyof AgentTally>());
  return [...byAgent.values()].reduce<AgentTally>((tally, status) => ({ ...tally, [status]: tally[status] + 1 }), {
    needsYou: 0,
    stuck: 0,
    working: 0,
  });
};
