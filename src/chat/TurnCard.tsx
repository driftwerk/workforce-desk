import { useState, type ReactNode } from "react";
import { AgentMark } from "../ui/Mark";
import { elapsed, stepsLabel } from "../rooms/progress";
import { useNow } from "./WorkingRow";
import {
  agentStatus,
  clockTime,
  dollars,
  footerOf,
  heartbeatOf,
  liveOf,
  MOVING,
  planOf,
  sessionOf,
  shortCount,
  STATUS,
  summaryOf,
  turnClock,
  turnStatus,
  turnView,
  type ActionShown,
  type Live,
  type PlanMark,
  type PlanShown,
  type StepShown,
  type TurnStatus,
} from "./turnStatus";
import type { ConversationState, TurnDone } from "./conversation";
import { useChat } from "./store";
import { stepCount, thoughtLabel } from "./activity";
import { useSettings } from "../settings/store";
import type { ChatMessage, ToolCall } from "./types";

/** A turn's status: its word in its colour, a dot, and the time on it. The
 *  same chip everywhere a turn's status shows. */
export function StatusChip({ status, clock, size = "md" }: { status: TurnStatus; clock?: string | null; size?: "sm" | "md" }) {
  const { label, tone } = STATUS[status];
  return (
    <span className={`status-chip status-chip-${size} tone-${tone}`} data-status={status}>
      <span className={`status-dot${MOVING.has(status) ? " status-dot-live" : ""}`} aria-hidden="true" />
      {label}
      {clock && (
        <span className="status-clock" aria-hidden="true">
          {clock}
        </span>
      )}
    </span>
  );
}

/** The chip for a live turn, its clock running. */
export function LiveChip({ live, size }: { live: Live; size?: "sm" | "md" }) {
  const now = useNow();
  return <StatusChip status={turnStatus(live, now)} clock={elapsed(turnClock(live, now))} size={size} />;
}

const PLAN_MARKS: Record<PlanMark, string> = { done: "✓", active: "•", stuck: "!", ask: "?", todo: "" };

function Plan({ items, done }: { items: PlanShown[]; done: number }) {
  return (
    <div className="turn-plan">
      <div className="turn-sec-head">
        <span className="display">The plan</span>
        <span className="faint small">
          {done} of {items.length} done
        </span>
      </div>
      <div className="turn-meter" aria-hidden="true">
        <i style={{ width: `${(done / items.length) * 100}%` }} />
      </div>
      <ol className="turn-plan-items">
        {items.map((item, i) => (
          <li key={i} className={`plan-item plan-${item.mark}`}>
            <span className="plan-mark" aria-hidden="true">
              {PLAN_MARKS[item.mark]}
            </span>
            <span className="plan-label">{item.label}</span>
            <span className="sr-only">{item.mark === "ask" ? "needs you" : item.mark}</span>
            <span className="plan-note">{item.note}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

/** How long an action took, or how long it has been running. */
const tookLabel = (a: ActionShown, last: boolean, now: number): string => {
  if (a.tookMs !== undefined) return elapsed(a.tookMs);
  if (!last) return "";
  const running = now - a.at;
  return running < 5_000 ? "now" : `running ${elapsed(running)}`;
};

/** The actions of the coding session the step drives, newest last. */
function Feed({ actions, stuck, now }: { actions: ActionShown[]; stuck: boolean; now: number }) {
  return (
    <ol className="turn-feed">
      {actions.map((a, i) => {
        const last = i === actions.length - 1;
        const state = a.ok === false ? " feed-failed" : last && a.tookMs === undefined ? (stuck ? " feed-quiet" : " feed-now") : "";
        return (
          <li key={i} className={`feed-line${state}`}>
            <span className="feed-at">{clockTime(a.at)}</span>
            <span className="feed-text" title={a.text}>
              {a.text}
            </span>
            <span className="feed-took">{tookLabel(a, last, now)}</span>
          </li>
        );
      })}
    </ol>
  );
}

/** How many of a session's latest actions show until it is opened. */
const FEED_SHOWN = 4;

function CurrentStep({
  step,
  count,
  session,
  stuck,
  now,
}: {
  step: StepShown;
  count: number;
  session: { actions: ActionShown[]; total: number } | null;
  stuck: boolean;
  now: number;
}) {
  const [open, setOpen] = useState(false);
  const running = step.tookMs === undefined;
  const actions = session ? (open ? session.actions : session.actions.slice(-FEED_SHOWN)) : [];
  return (
    <div className="turn-current">
      <div className="turn-current-head">
        <span className="turn-current-icon" aria-hidden="true">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M8 9l-4 3 4 3M16 9l4 3-4 3M14 5l-4 14" />
          </svg>
        </span>
        <span className="turn-current-what">
          <span className="strong turn-current-title">{step.detail || step.name}</span>
          <span className="turn-current-meta">
            {[step.name, `step ${count}`, running ? elapsed(now - step.startedAt) : step.tookMs !== undefined ? elapsed(step.tookMs) : null]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </span>
        {session && session.actions.length > FEED_SHOWN && (
          <button type="button" className="link small strong turn-open" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            {open ? "Close session" : "Open session"}
          </button>
        )}
      </div>
      {session && actions.length > 0 && <Feed actions={actions} stuck={stuck} now={now} />}
      {session && (
        <div className="turn-current-foot">
          <span>
            {session.total} action{session.total === 1 ? "" : "s"} in the session
          </span>
        </div>
      )}
    </div>
  );
}

/** How many finished steps show until the earlier ones are opened. */
const EARLIER_SHOWN = 3;

function Earlier({ steps, before, beforeMs }: { steps: StepShown[]; before: number; beforeMs: number }) {
  const [open, setOpen] = useState(false);
  const total = before + steps.length;
  if (!total) return null;
  const ms = beforeMs + steps.reduce((sum, s) => sum + (s.tookMs ?? 0), 0);
  const shown = open ? steps : steps.slice(-EARLIER_SHOWN);
  return (
    <div className="turn-earlier">
      <button type="button" className="link small" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {total} earlier step{total === 1 ? "" : "s"} · {elapsed(ms)} {open ? "▾" : "▸"}
      </button>
      <ol>
        {open && before > 0 && (
          <li className="earlier-step faint">
            {before} step{before === 1 ? "" : "s"} before these
          </li>
        )}
        {shown.map((s, i) => (
          <li key={i} className={`earlier-step${s.ok === false ? " earlier-failed" : ""}`}>
            <span className="earlier-mark" aria-hidden="true">
              {s.ok === false ? "×" : "✓"}
            </span>
            <span className="earlier-text">{[s.name, s.detail].filter(Boolean).join(" — ")}</span>
            <span className="earlier-took">{s.tookMs !== undefined ? elapsed(s.tookMs) : ""}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

/** What a turn being worked on is doing: a heartbeat that says how alive
 *  it is, its plan, the step it is on with what the session that step
 *  drives is doing, its earlier steps, and what it has spent. */
export function TurnDetails({
  live,
  tools = [],
  children,
  onNudge,
  onRestart,
}: {
  live: Live;
  tools?: ToolCall[];
  /** What the turn shows the person while it runs: the cards of the setups
   *  it started, waiting on them. */
  children?: ReactNode;
  onNudge?: () => void;
  onRestart?: () => void;
}) {
  const now = useNow();
  const { status, steps, earlier, earlierMs, count } = turnView(live, tools, now);
  const session = sessionOf(live.turn?.progress);
  const beat = heartbeatOf(status, live, steps, session?.actions ?? [], now);
  const plan = planOf(status, live.turn?.progress, now);
  const running = steps.findLast((s) => s.tookMs === undefined);
  const current = running ?? (session ? steps.at(-1) : undefined);
  const finished = steps.filter((s) => s !== current);
  const stuck = status === "stuck";
  return (
    <>
      <div className="turn-pulse">
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3 12h4l2-6 4 12 2-6h6" />
        </svg>
        <span className="turn-pulse-text">
          <span className="strong">{beat.headline}</span>
          {beat.detail && <span className="turn-pulse-detail">{beat.detail}</span>}
        </span>
        {stuck && (
          <span className="turn-pulse-acts">
            {onNudge && (
              <button type="button" className="btn btn-blocked turn-btn" onClick={onNudge}>
                Nudge it
              </button>
            )}
            {onRestart && (
              <button type="button" className="btn turn-btn" onClick={onRestart}>
                Restart step
              </button>
            )}
          </span>
        )}
      </div>
      {(plan || current || finished.length > 0 || earlier > 0) && (
        <div className={`turn-body${plan ? " turn-body-plan" : ""}`}>
          {plan && <Plan items={plan.items} done={plan.done} />}
          <div className="turn-steps">
            <div className="turn-sec-head">
              <span className="display">Steps</span>
            </div>
            {current && <CurrentStep step={current} count={count} session={session} stuck={stuck} now={now} />}
            <Earlier steps={finished} before={earlier} beforeMs={earlierMs} />
          </div>
        </div>
      )}
      {children}
      <footer className="turn-foot">
        {footerOf(live, count, now).map((f) => (
          <span key={f}>{f}</span>
        ))}
      </footer>
    </>
  );
}

/** What a turn being worked on shows in the chat, for those who choose to
 *  see everything: its status and time over its details. It turns amber
 *  when it has gone quiet. Pausing and stopping it are the activity line's. */
export function TurnCard({
  agent,
  name,
  live,
  tools = [],
  children,
  onNudge,
  onRestart,
}: {
  agent: string;
  name: string;
  live: Live;
  tools?: ToolCall[];
  children?: ReactNode;
  onNudge?: () => void;
  onRestart?: () => void;
}) {
  const now = useNow();
  const { status, count } = turnView(live, tools, now);
  return (
    <article className="msg turn-row" aria-label={`${name}’s turn`}>
      <AgentMark agent={agent} name={name} state="working" />
      <section className={`turn-card tone-${STATUS[status].tone}`} data-status={status}>
        <div className="turn-bar" aria-hidden="true">
          {MOVING.has(status) && <i />}
        </div>
        <header className="turn-head">
          <span className="turn-head-main">
            <StatusChip status={status} />
            <span className="turn-clock" aria-hidden="true">
              {elapsed(turnClock(live, now))}
            </span>
            <span className="turn-summary">{summaryOf(status, live, count, now)}</span>
          </span>
        </header>
        <TurnDetails live={live} tools={tools} onNudge={onNudge} onRestart={onRestart}>
          {children}
        </TurnDetails>
      </section>
    </article>
  );
}

/** What a finished turn came to, in a few words: its time, steps, tokens
 *  and cost. */
export const doneParts = (done: TurnDone): string[] =>
  [
    elapsed(done.ms),
    done.steps ? stepsLabel(done.steps) : null,
    done.tokens !== undefined ? `${shortCount(done.tokens)} tokens` : null,
    done.cost !== undefined ? dollars(done.cost) : null,
  ].filter((x): x is string => !!x);

/** Whether `chatKey`'s turn shows in the chat as it runs: its card, for
 *  those who chose to see everything, while it runs or waits paused and
 *  until its answer starts showing itself. */
const useTurnShown = (chatKey: string, convo: ConversationState, answering: boolean): Live | null => {
  const paused = useChat((s) => s.paused[chatKey]);
  const everything = useSettings((s) => s.chatActivity === "everything");
  const live = liveOf(convo, paused);
  return everything && live && ((convo.working && !answering) || paused) ? live : null;
};

/** The card of `chatKey`'s turn in the chat, wired to the conversation,
 *  where it shows (see `useTurnShown`): what shows in its place otherwise
 *  is `children` alone. */
export function AgentTurn({
  chatKey,
  agent,
  name,
  convo,
  answering,
  tools,
  children,
}: {
  chatKey: string;
  agent: string;
  name: string;
  convo: ConversationState;
  answering: boolean;
  tools?: ToolCall[];
  children?: ReactNode;
}) {
  const live = useTurnShown(chatKey, convo, answering);
  if (!live) return <>{children}</>;
  const { nudge, restartStep } = useChat.getState();
  return (
    <TurnCard agent={agent} name={name} live={live} tools={tools} onNudge={() => nudge(chatKey)} onRestart={() => restartStep(chatKey)}>
      {children}
    </TurnCard>
  );
}

/** Your message `m` (at `i`) answered: the one it says it replied to, else
 *  your last before it. */
export const askedBy = (shown: readonly ChatMessage[], m: ChatMessage, i: number): ChatMessage | undefined =>
  (m.replyTo ? shown.find((x) => x.role === "user" && x.clientId === m.replyTo) : undefined) ??
  shown.slice(0, i).findLast((x) => x.role === "user");

/** Below an agent's answer, how its turn ended: Failed, with Retry on the
 *  latest, which asks what it answered again; or what it took, which opens
 *  its steps (`onSteps`). Its row is held while the answer is written, so
 *  it moves nothing as it comes; a quiet chat shows it only over the
 *  answer's row pointed at or focused, taking no room. */
export function TurnOutcome({
  chatKey,
  message,
  asked,
  done,
  latest,
  stepsOpen = false,
  onSteps,
}: {
  chatKey: string;
  message: ChatMessage;
  asked?: ChatMessage;
  done?: TurnDone;
  latest: boolean;
  /** Its steps are open beside the chat. */
  stepsOpen?: boolean;
  onSteps: (id: string, from: HTMLElement) => void;
}) {
  const quiet = useSettings((s) => s.chatActivity === "quiet");
  if (message.status === "error" && !message.superseded)
    return (
      <span className="turn-outcome">
        <StatusChip status="failed" size="sm" />
        {latest && asked && (
          <button
            type="button"
            className="link small strong"
            onClick={() => useChat.getState().send(chatKey, asked.content, asked.attachments?.length ? { attachments: asked.attachments } : {})}
          >
            Retry
          </button>
        )}
      </span>
    );
  if (message.status === "streaming") return quiet || message.note ? null : <span className="thought-chip thought-chip-held" aria-hidden="true" />;
  const label = thoughtLabel(done, stepCount(message));
  return (
    label && (
      <button
        type="button"
        className={`thought-chip${quiet ? " thought-chip-quiet" : ""}`}
        aria-haspopup="dialog"
        aria-expanded={stepsOpen}
        onClick={(e) => onSteps(message.id, e.currentTarget)}
      >
        {label}
        <span aria-hidden="true"> ›</span>
      </button>
    )
  );
}

/** The agent's status beside its name while a turn runs or waits paused. */
export function AgentChip({ chatKey, convo }: { chatKey: string; convo: ConversationState }) {
  const paused = useChat((s) => s.paused[chatKey]);
  const live = liveOf(convo, paused);
  return live && <LiveChip live={live} size="sm" />;
}

/** The agent's status in its row of the agent list, while it has one. */
export function AgentListChip({ chatKey }: { chatKey: string }) {
  const convo = useChat((s) => s.conversations[chatKey]);
  const paused = useChat((s) => s.paused[chatKey]);
  const queued = useChat((s) => (s.queues[chatKey]?.items.length ?? 0) > 0);
  const now = useNow();
  const status = agentStatus(convo, { paused, queued, now });
  return status && <StatusChip status={status} size="sm" />;
}
