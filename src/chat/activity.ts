import { elapsed } from "../rooms/progress";
import type { TurnDone } from "./conversation";
import type { Queue } from "./queue";
import type { ChatMessage } from "./types";
import { toolNameOf } from "./toolLine";
import { heartbeatOf, turnClock, type Live, type StepShown, type TurnStatus } from "./turnStatus";

// What a chat shows of its agent's work: the one still line above the
// composer, the chip on an answer, and how much room a turn holds on to.

/** What the line says a turn is doing, without its clock: what changes
 *  here is worth hearing. */
export const lineWords = (status: TurnStatus, live: Live, steps: readonly StepShown[], now: number): string => {
  switch (status) {
    case "paused":
      return "Paused";
    case "needs_you":
      return "Waiting for your answer";
    case "stuck":
    case "rate_limited":
      return heartbeatOf(status, live, steps, [], now).headline;
    case "writing":
      return "Writing the answer";
    case "queued":
    case "starting":
      return "Starting";
    case "failed":
      return "Failed";
    case "done":
      return "Finishing";
    default: {
      const running = steps.findLast((s) => s.tookMs === undefined);
      if (running) return running.detail || running.name;
      const d = live.doing;
      if (d?.kind === "tool") return `Running ${toolNameOf(d.tool)}`;
      return status === "working" ? "Working" : "Thinking";
    }
  }
};

/** Beside the words: the turn's time and the step it is on. */
export const lineMeta = (live: Live, count: number, now: number): string =>
  [elapsed(turnClock(live, now)), count ? `Step ${count}` : null].filter(Boolean).join(" · ");

const stepsWord = (n: number): string => `${n} step${n === 1 ? "" : "s"}`;

/** How many steps an answer's turn ran: as its hub kept them, else as
 *  they were heard. */
export const stepCount = (m: ChatMessage): number => m.steps?.length || m.tools.length;

/** The chip on an answer: what its turn took, as far as it's known. */
export const thoughtLabel = (done: TurnDone | undefined, steps: number): string | null => {
  const n = Math.max(done?.steps ?? 0, steps);
  if (done) return [`Thought for ${elapsed(done.ms)}`, n ? stepsWord(n) : null].filter(Boolean).join(" · ");
  return n ? stepsWord(n) : null;
};

/** The latest answer in `shown`, and its chip where it has one. */
export const lastTurn = (shown: readonly ChatMessage[], done: Readonly<Record<string, TurnDone>> | undefined): { id: string; label: string } | null => {
  const m = shown.findLast((x) => x.role === "assistant" && !x.note);
  const label = m ? thoughtLabel(done?.[m.id], stepCount(m)) : null;
  return m && label ? { id: m.id, label } : null;
};

/** What's waiting to go, in a word: queued, or held after a Stop. */
export const queueLabel = (queue: Queue | undefined): string | null =>
  queue?.items.length ? `${queue.items.length} ${queue.paused ? "waiting" : "queued"}` : null;

/** The least room a turn holds on to: enough for its answer to start
 *  without moving anything, never most of a short pane. */
export const RESERVE_PX = 160;
export const reserveFloor = (paneHeight: number): number => Math.min(RESERVE_PX, Math.round(paneHeight * 0.4));

/** A turn's room once its tail measures `tail`: as tall as the most it has
 *  held, and the spacer that makes up the difference. */
export const reserveOf = (reserved: number, tail: number): { reserved: number; pad: number } => {
  const next = Math.max(reserved, tail);
  return { reserved: next, pad: next - tail };
};
