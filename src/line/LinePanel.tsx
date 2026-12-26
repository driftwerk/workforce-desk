import { useEffect, useRef, useState } from "react";
import { LOCAL, machineOf, sessionKey, type MachineId } from "../hub/machines";
import { hubFor, hubOf } from "../hub/store";
import type { LineMessage, Session } from "../hub/types";
import { plainError } from "../ui/plainError";
import { useNow } from "../ui/useNow";
import { PANEL_HEIGHT, PANEL_MIN, useLinePanel } from "./panel";
import { anyOpen, barText, discussText, headlineOf, openOf, statusOf } from "./questions";
import { QuestionDetails } from "./QuestionDetails";
import { useLine } from "./store";
import { Thread, useThread } from "./Thread";
import { WaitingMessages } from "./Waiting";

/** Why Discuss in terminal can't put the questions in its prompt now. */
export const discussBlocked = (s: Session): string | null => {
  if (!s.live) return "It isn't running; resume it first.";
  if (s.state === "blocked") return "It's showing a dialog in its terminal; answer that first.";
  return null;
};

/** Sets questions aside unanswered: each leaves Needs you, the bar and the
 *  panel, and nothing is sent to the session. */
export const dismissQuestions = async (ids: readonly string[], machine: MachineId = LOCAL): Promise<void> => {
  const hub = hubOf(machine);
  if (!hub) throw new Error("Desk isn’t connected to its computer just now.");
  for (const id of ids) useLine.getState().heard(await hub.dismissLine(id), false, machine);
};

/** What sits under a session's terminal for its line. Nothing at all while
 *  nothing on it is open; a slim bar saying what is (its questions to you,
 *  messages waiting to go in), with Show; shown, a panel you can drag
 *  taller or shorter that shows them in full: its questions, and each
 *  message waiting with why and what can be done with it. Messages with
 *  Desk… (its menu) shows the whole line in the same place. Desk's own view
 *  of a session keeps the thread with its composer. */
export function LinePanel({ session }: { session: Session }) {
  if (session.view === "desk") return <Thread session={session} />;
  return <TerminalLine session={session} />;
}

function TerminalLine({ session }: { session: Session }) {
  const { thread, loaded } = useThread(session);
  const open = openOf(thread, session.id);
  const mode = useLinePanel((s) => s.shown[sessionKey(session)]);
  const nothing = loaded && !anyOpen(open);
  // Once nothing is open its questions panel goes down, so the next
  // question comes as the slim bar again (its height is kept).
  useEffect(() => {
    if (nothing && mode === "questions") useLinePanel.getState().hide(sessionKey(session));
  }, [nothing, mode, session]);
  if (mode === "history") {
    return (
      <Panel session={session} title="Messages with Desk">
        <Thread session={session} history />
      </Panel>
    );
  }
  if (!anyOpen(open)) return null;
  if (!mode) return <Bar session={session} text={barText(open, session.id)} />;
  return (
    <Panel session={session} title={panelTitle(open.questions.length, open.waiting.length)} questions={open.questions}>
      <Questions session={session} questions={open.questions} waiting={open.waiting} />
    </Panel>
  );
}

/** What the panel shows, as its title says it. */
export const panelTitle = (questions: number, waiting: number): string =>
  !waiting ? "Questions from this session" : !questions ? "Waiting to go in" : "Questions and messages waiting to go in";

function Bar({ session, text }: { session: Session; text: string }) {
  return (
    <div className="line-bar" role="status">
      <span className="dot dot-blocked" aria-hidden="true" />
      <span className="line-bar-text small" title={text}>
        {text}
      </span>
      <button type="button" className="btn btn-sm line-bar-show" aria-label={`Show: ${text}`} onClick={() => useLinePanel.getState().show(sessionKey(session))}>
        Show
      </button>
    </div>
  );
}

/** The panel's frame: a handle to drag it taller or shorter (or the arrow
 *  keys on it), its header with what acts on every question, and what it
 *  holds, scrolling. */
function Panel({ session, title, questions, children }: { session: Session; title: string; questions?: LineMessage[]; children: React.ReactNode }) {
  const height = useLinePanel((s) => s.heights[sessionKey(session)]) ?? PANEL_HEIGHT;
  const ref = useRef<HTMLElement>(null);
  const drag = useRef<{ y: number; h: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => () => document.body.classList.remove("line-resizing"), []);
  const act = async (f: () => Promise<void>) => {
    setBusy(true);
    setProblem(null);
    setNote(null);
    try {
      await f();
    } catch (e) {
      setProblem(plainError(e));
    }
    setBusy(false);
  };
  const blocked = discussBlocked(session);
  const text = questions?.length ? discussText(questions) : "";
  const shownHeight = () => ref.current?.getBoundingClientRect().height ?? height;
  return (
    <section ref={ref} className="line-panel" style={{ height }} aria-label={title}>
      <div
        className="line-panel-handle"
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize this panel"
        aria-valuenow={Math.round(height)}
        aria-valuemin={PANEL_MIN}
        tabIndex={0}
        onPointerDown={(e) => {
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { y: e.clientY, h: shownHeight() };
          document.body.classList.add("line-resizing");
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (d && e.currentTarget.hasPointerCapture(e.pointerId)) useLinePanel.getState().setHeight(sessionKey(session), d.h + (d.y - e.clientY));
        }}
        onPointerUp={(e) => {
          e.currentTarget.releasePointerCapture(e.pointerId);
          drag.current = null;
          document.body.classList.remove("line-resizing");
        }}
        onLostPointerCapture={() => {
          drag.current = null;
          document.body.classList.remove("line-resizing");
        }}
        onKeyDown={(e) => {
          if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
          e.preventDefault();
          useLinePanel.getState().setHeight(sessionKey(session), shownHeight() + (e.key === "ArrowUp" ? 24 : -24));
        }}
      />
      <header className="line-panel-head">
        <span className="line-panel-title strong">{title}</span>
        <span className="line-panel-actions">
          {!!questions?.length && (
            <>
              <button
                type="button"
                className="btn btn-signal btn-sm"
                disabled={busy || !!blocked}
                title={blocked ?? "Put these questions, with what it chose, in its prompt without sending"}
                onClick={() =>
                  void act(async () => {
                    await hubFor(session)?.draftLine(session.id, text);
                    setNote("In its prompt: add your words and send them in the terminal.");
                  })
                }
              >
                Discuss in terminal
              </button>
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    await navigator.clipboard.writeText(text);
                    setNote("Copied.");
                  })
                }
              >
                Copy all
              </button>
              <button type="button" className="link small" disabled={busy} onClick={() => void act(() => dismissQuestions(questions.map((m) => m.id), machineOf(session)))}>
                Dismiss all
              </button>
            </>
          )}
          <button type="button" className="link small" onClick={() => useLinePanel.getState().hide(sessionKey(session))}>
            Hide
          </button>
        </span>
      </header>
      {(problem || note) && (
        <p className={`small line-note ${problem ? "state-blocked" : "muted"}`} role={problem ? "alert" : "status"}>
          {problem ?? note}
        </p>
      )}
      <div className="line-panel-body">{children}</div>
    </section>
  );
}

/** Its questions, then what waits to go in: each under its own heading
 *  when both are there. */
function Questions({ session, questions, waiting }: { session: Session; questions: LineMessage[]; waiting: LineMessage[] }) {
  const now = useNow();
  const both = questions.length > 0 && waiting.length > 0;
  return (
    <>
      {questions.length > 0 && (
        <section className="line-section" aria-label={both ? "Its questions to you" : undefined}>
          {both && <h3 className="line-section-title small strong">Its questions to you</h3>}
          <ol className="line-questions">
            {questions.map((m) => (
              <Question key={m.id} m={m} now={now} machine={machineOf(session)} />
            ))}
          </ol>
          <p className="small faint line-note">
            Discuss in terminal puts these questions, with what it chose, into the session’s prompt without sending, so you can add your own words.
          </p>
        </section>
      )}
      {waiting.length > 0 && (
        <section className="line-section" aria-label={both ? "Waiting to go in" : undefined}>
          {both && <h3 className="line-section-title small strong">Waiting to go in</h3>}
          <WaitingMessages session={session} waiting={waiting} now={now} />
        </section>
      )}
    </>
  );
}

/** One question as a card: its work item and where it stands, with Dismiss;
 *  its one line; what it chose; and its details, folded. */
function Question({ m, now, machine }: { m: LineMessage; now: number; machine: MachineId }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const headline = headlineOf(m);
  return (
    <li className="line-question">
      <span className="line-question-head">
        <span className="small state-blocked line-question-status">
          {m.about && <span className="mono">{m.about} · </span>}
          {statusOf(m, now)}
        </span>
        <button
          type="button"
          className="btn btn-sm"
          aria-label={`Dismiss “${headline}”`}
          disabled={busy}
          onClick={() => {
            setBusy(true);
            setProblem(null);
            dismissQuestions([m.id], machine)
              .catch((e: unknown) => setProblem(plainError(e)))
              .finally(() => setBusy(false));
          }}
        >
          Dismiss
        </button>
      </span>
      <span className="line-question-text">{headline}</span>
      {m.chose && <span className="small muted line-question-chose">It chose: {m.chose}</span>}
      <QuestionDetails m={m} />
      {problem && (
        <span className="small state-blocked" role="alert">
          {problem}
        </span>
      )}
    </li>
  );
}
