import { useCallback, useEffect, useRef, useState } from "react";
import { Steps } from "../rooms/ProgressCard";
import { stepsOf, toolSteps } from "../rooms/progress";
import { time } from "../rooms/Message";
import { doneParts, TurnDetails } from "./TurnCard";
import { stepCount } from "./activity";
import type { ConversationState } from "./conversation";
import { useChat } from "./store";
import { liveOf } from "./turnStatus";
import type { ChatMessage, ToolCall } from "./types";

/** What the drawer beside a chat shows: the turn under way, or what the
 *  turn behind an answer did. */
export type DrawerTarget = { kind: "live" } | { kind: "message"; id: string };

/** A chat's drawer: what it shows, opened `from` a control that gets the
 *  focus back when it closes from inside, or the chat's box once that
 *  control has gone; `shows` is the answer it's open on. `opened` counts
 *  the times it was asked for, which take the focus to it; the drawer
 *  turning to an answer by itself (`setTarget`) doesn't. */
export function useStepsDrawer() {
  const [target, setTarget] = useState<DrawerTarget | null>(null);
  const [opened, setOpened] = useState(0);
  const opener = useRef<HTMLElement | null>(null);
  const open = useCallback((next: DrawerTarget, from: HTMLElement) => {
    opener.current = from;
    setTarget(next);
    setOpened((n) => n + 1);
  }, []);
  const openMessage = useCallback((id: string, from: HTMLElement) => open({ kind: "message", id }, from), [open]);
  const close = useCallback((refocus: HTMLElement | null) => {
    setTarget(null);
    if (refocus) (opener.current?.isConnected ? opener.current : refocus).focus();
  }, []);
  const shows = target?.kind === "message" ? target.id : undefined;
  return { target, shows, opened, open, openMessage, close, setTarget };
}

/** The box a chat's drawer `el` is beside, to type in. */
const boxBeside = (el: HTMLElement | null): HTMLElement | null =>
  el?.closest(".thread-body, .room")?.querySelector<HTMLElement>("[data-composer] textarea") ?? null;

/** What an answer's turn ran: as its hub kept it, else as it was heard. */
const stepsShownOf = (m: ChatMessage) => (m.steps?.length ? stepsOf(m.steps) : toolSteps(m.tools, 0, true));

/** The steps of a chat's turn, beside it and over it: opening it never
 *  changes the chat's width, so nothing in it moves. The turn under way
 *  closes it when it ends, unless you've used it since it opened: then it
 *  shows what the turn's answer did, where that's known. */
export function StepsDrawer({
  chatKey,
  name,
  target,
  opened,
  convo,
  tools,
  shown,
  onTarget,
  onClose,
}: {
  /** The conversation the turn under way runs in. */
  chatKey: string;
  name: string;
  target: DrawerTarget;
  /** How many times it has been asked for: each takes the focus to it. */
  opened: number;
  convo: ConversationState | undefined;
  tools?: ToolCall[];
  /** The chat's messages as shown: the answers a target can be. */
  shown: readonly ChatMessage[];
  onTarget: (target: DrawerTarget) => void;
  /** Closes it, the focus going back if it was in it (else `refocus` is
   *  null). */
  onClose: (refocus: HTMLElement | null) => void;
}) {
  const paused = useChat((s) => s.paused[chatKey]);
  const live = convo ? liveOf(convo, paused) : null;
  const message = target.kind === "message" ? shown.find((m) => m.id === target.id) : undefined;
  const done = message ? convo?.done?.[message.id] : undefined;
  const answer = shown.findLast((m) => m.role === "assistant" && !m.note);
  const box = useRef<HTMLElement>(null);
  const head = useRef<HTMLHeadingElement>(null);
  const used = useRef(false);
  const close = useCallback(() => onClose(box.current?.contains(document.activeElement) ? boxBeside(box.current) : null), [onClose]);
  const ended = target.kind === "live" && !live;
  const gone = target.kind === "message" && !message;
  useEffect(() => {
    head.current?.focus();
  }, [opened]);
  useEffect(() => {
    if (!ended && !gone) return;
    if (ended && used.current && answer && stepCount(answer)) onTarget({ kind: "message", id: answer.id });
    else close();
  }, [ended, gone, answer, onTarget, close]);
  const { nudge, restartStep } = useChat.getState();
  const steps = message ? stepsShownOf(message) : [];
  const title = target.kind === "live" ? `What ${name} is doing` : `What ${name} did`;
  return (
    <aside
      ref={box}
      className="steps-drawer"
      role="dialog"
      aria-label={title}
      onPointerDown={() => (used.current = true)}
      onKeyDown={(e) => {
        used.current = true;
        if (e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        onClose(boxBeside(box.current));
      }}
    >
      <header className="steps-drawer-head">
        <span className="steps-drawer-title">
          <h2 ref={head} tabIndex={-1} className="display">
            {title}
          </h2>
          {message && <span className="faint small">For the {time(message.at)} answer</span>}
        </span>
        <button type="button" className="icon-btn-sm" aria-label="Close the steps" onClick={() => onClose(boxBeside(box.current))}>
          <svg width="11" height="11" viewBox="0 0 14 14" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <path d="M3 3l8 8M11 3l-8 8" />
          </svg>
        </button>
      </header>
      <div className="steps-drawer-body">
        {target.kind === "live" && live ? (
          <TurnDetails live={live} tools={tools} onNudge={() => nudge(chatKey)} onRestart={() => restartStep(chatKey)} />
        ) : steps.length ? (
          <Steps steps={steps} />
        ) : (
          <p className="faint small">No steps were kept for this answer.</p>
        )}
      </div>
      {target.kind === "message" && done && (
        <footer className="turn-foot steps-drawer-foot">
          {doneParts(done).map((f) => (
            <span key={f}>{f}</span>
          ))}
        </footer>
      )}
    </aside>
  );
}
