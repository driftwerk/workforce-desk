import { useEffect, useId, useRef, useState } from "react";
import { QueuedMessages } from "../rooms/QueuedMessages";
import { lineMeta, lineWords, queueLabel } from "./activity";
import type { ConversationState } from "./conversation";
import type { DrawerTarget } from "./StepsDrawer";
import { useChat } from "./store";
import { liveOf, MOVING, STATUS, turnView } from "./turnStatus";
import type { ToolCall } from "./types";
import { useNow } from "../ui/useNow";

/** How often the line's words are said again to a screen reader at most. */
const SAID_EVERY_MS = 4000;

/** `value`, changing at most once every `ms`: the latest always comes. */
export function useThrottled<T>(value: T, ms: number): T {
  const [shown, setShown] = useState(value);
  const last = useRef(0);
  useEffect(() => {
    if (Object.is(value, shown)) return;
    const t = setTimeout(
      () => {
        last.current = Date.now();
        setShown(value);
      },
      Math.max(0, last.current + ms - Date.now()),
    );
    return () => clearTimeout(t);
  }, [value, shown, ms]);
  return shown;
}

/** The pause and stop icons, as the turn's card drew them. */
const PAUSE = (
  <svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
    <path d="M9 5v14M15 5v14" />
  </svg>
);
const STOP = (
  <svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
    <rect x="6" y="6" width="12" height="12" rx="2" />
  </svg>
);

/** What a chat's agent is doing, in one still line above its composer: the
 *  same height whatever it does, its words changing in place. It holds
 *  Pause and Stop, what's queued for the agent, and opens the turn's steps
 *  (or the last answer's) beside the chat. */
export function ActivityLine({
  turnKey,
  queueKey,
  name,
  convo,
  tools,
  connected,
  elsewhere,
  last,
  open,
  shows,
  onOpen,
}: {
  /** The conversation the turn runs in: where Pause and Stop reach it. */
  turnKey: string;
  /** The conversation what you send waits for, in its queue. */
  queueKey: string;
  name: string;
  convo: ConversationState | undefined;
  tools?: ToolCall[];
  connected: boolean;
  /** The turn answers you somewhere else (a thread), and is stopped there. */
  elsewhere?: string;
  /** The last answer, and what its chip would say. */
  last?: { id: string; label: string } | null;
  /** The drawer is open on the turn under way. */
  open: boolean;
  /** The answer the drawer is open on, if it is. */
  shows?: string;
  onOpen: (target: DrawerTarget, from: HTMLElement) => void;
}) {
  const paused = useChat((s) => s.paused[turnKey]);
  const queue = useChat((s) => s.queues[queueKey]);
  const live = convo ? liveOf(convo, paused) : null;
  const now = useNow(!!live);
  const view = live ? turnView(live, tools ?? [], now) : null;
  const here = !!live && !elsewhere;
  const words = elsewhere
    ? `${name} is answering in a thread`
    : live && view
      ? lineWords(view.status, live, view.steps, now)
      : connected
        ? `${name} is ready`
        : `${name} is reconnecting…`;
  const said = useThrottled(here ? `${name}: ${words}` : words, SAID_EVERY_MS);
  const status = elsewhere ? "working" : view?.status;
  const tone = status ? STATUS[status].tone : connected ? "done" : "idle";
  const waiting = !!queue?.items.length && !queue.paused;
  const { pause, resume, cancel } = useChat.getState();
  return (
    <div className={`activity-line tone-${tone}`} role="group" aria-label={`${name}’s activity`} data-busy={live ? "" : undefined}>
      <span className="sr-only" aria-live="polite">
        {said}
      </span>
      {here && view ? (
        <button type="button" className="activity-open" aria-expanded={open} aria-haspopup="dialog" onClick={(e) => onOpen({ kind: "live" }, e.currentTarget)}>
          <span className={`status-dot${MOVING.has(view.status) ? " status-dot-live" : ""}`} aria-hidden="true" />
          <span key={words} className="activity-words">
            {words}
          </span>
          <span className="activity-meta" aria-hidden="true">
            {lineMeta(live, view.count, now)}
          </span>
          <span className="activity-more">
            Details<span aria-hidden="true"> ›</span>
          </span>
        </button>
      ) : (
        <span className="activity-open activity-idle">
          <span className="status-dot" aria-hidden="true" />
          <span key={words} className="activity-words">
            {words}
          </span>
          {last && !elsewhere && (
            <button
              type="button"
              className="link small activity-last"
              aria-haspopup="dialog"
              aria-expanded={shows === last.id}
              onClick={(e) => onOpen({ kind: "message", id: last.id }, e.currentTarget)}
            >
              Last turn: {last.label} ›
            </button>
          )}
        </span>
      )}
      <QueuedOnLine queueKey={queueKey} name={name} busy={!!live} />
      {here &&
        (view?.status === "paused" ? (
          <button type="button" className="btn turn-btn" onClick={() => resume(turnKey)}>
            Resume
          </button>
        ) : (
          <button type="button" className="btn turn-btn" aria-label={`Pause ${name}`} onClick={() => pause(turnKey)}>
            {PAUSE}
            Pause
          </button>
        ))}
      {((here && view?.status !== "paused") || waiting) && (
        <button type="button" className="btn turn-btn turn-stop" aria-label={`Stop ${name}`} title={`Stop ${name} (Esc)`} onClick={() => cancel(here ? turnKey : queueKey)}>
          {STOP}
          Stop
        </button>
      )}
    </div>
  );
}

/** "2 queued" on the line, opening what's queued above it, over the chat:
 *  each message there can be edited, taken out or sent at once. ↑ in the
 *  composer asking to edit one opens it. */
function QueuedOnLine({ queueKey, name, busy }: { queueKey: string; name: string; busy: boolean }) {
  const queue = useChat((s) => s.queues[queueKey]);
  const [open, setOpen] = useState(false);
  const id = useId();
  const opener = useRef<HTMLButtonElement>(null);
  const editing = !!queue?.editing;
  const label = queueLabel(queue);
  useEffect(() => {
    if (editing) setOpen(true);
  }, [editing]);
  useEffect(() => {
    if (!label) setOpen(false);
  }, [label]);
  if (!label) return null;
  return (
    <span className="activity-queued">
      <button
        ref={opener}
        type="button"
        className="chip activity-queued-btn"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen((o) => !o)}
      >
        {label}
      </button>
      {open && (
        <div
          id={id}
          className="activity-queue"
          onKeyDown={(e) => {
            if (e.key !== "Escape" || e.defaultPrevented) return;
            e.preventDefault();
            e.stopPropagation();
            setOpen(false);
            opener.current?.focus();
          }}
        >
          <QueuedMessages to={queueKey} name={name} busy={busy} />
        </div>
      )}
    </span>
  );
}
