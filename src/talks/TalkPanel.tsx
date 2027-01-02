import { Mentions } from "../mentions/Mentions";
import { useLayoutEffect, useState } from "react";
import { dayText } from "../board/ticketRich";
import { SidePanel } from "../panels/Stage";
import { useFollowLatest } from "../restore/follow";
import { time } from "../rooms/Message";
import { Mark } from "../ui/Mark";
import { plainError } from "../ui/plainError";
import type { Talk } from "./api";
import { closeTalk, resumeTalk, stepIn, stopTalk, useTalks, type TalkRef } from "./store";
import { PairMarks, pairTitle, TalkActivity } from "./TalkCard";
import { useTalk } from "./useTalk";
import { activity, passingNote, resumable, speakerName, STATE_CHIP, type Names } from "./words";
import "../styles/talks.css";

/** How the talk came to be allowed, and what about. */
export const allowedWords = (talk: Pick<Talk, "scope" | "until" | "purpose">): string => {
  const how = talk.scope === "once" ? "Allowed once" : talk.scope === "always" ? "Allowed for this pair" : talk.scope === "until" && talk.until ? `Allowed until ${dayText(talk.until)}` : "Allowed";
  return `${how} · about ${talk.purpose}`;
};

/** The box to step in: what you write goes to both agents, marked as from
 *  you. Only while they talk. */
function StepIn({ talkRef, names, open }: { talkRef: TalkRef; names: Names; open: boolean }) {
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text || busy || !open) return;
    setBusy(true);
    setProblem(null);
    try {
      await stepIn(talkRef, text);
      setDraft("");
    } catch (err) {
      setProblem(plainError(err));
    }
    setBusy(false);
  };
  return (
    <form className="talk-step-in" onSubmit={(e) => void send(e)}>
      <div className="talk-step-in-row">
        <input
          type="text"
          className="talk-step-in-box"
          aria-label="Step in"
          placeholder={open ? "Step in: write to both agents…" : "They aren’t talking now"}
          value={draft}
          disabled={!open}
          onChange={(e) => setDraft(e.target.value)}
        />
        <button type="submit" className="btn btn-signal" aria-disabled={busy || !open || !draft.trim()}>
          Send
        </button>
      </div>
      <span className="small faint">
        What you write here goes to both {names.agent} and {names.peer}, marked as from you.
      </span>
      {problem && (
        <span className="small state-blocked" role="alert">
          {problem}
        </span>
      )}
    </form>
  );
}

/** The talk `talkRef` in full: both sides, every message, what was shared,
 *  what it is doing, Stop or Let them carry on, and the box to step in. */
function TalkView({ talkRef }: { talkRef: TalkRef }) {
  const { talk, messages, last, names, held } = useTalk(talkRef);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const { pane, list, keep } = useFollowLatest();
  useLayoutEffect(() => keep(), [keep, messages?.length]);
  if (!talk || !names)
    return (
      <SidePanel label="Conversation between agents" noun="the conversation" onClose={closeTalk}>
        <p className="small faint talk-full-empty">Reading the conversation…</p>
      </SidePanel>
    );
  const act = async (go: (r: TalkRef) => Promise<void>) => {
    setBusy(true);
    setProblem(null);
    await go(talkRef).catch((e: unknown) => setProblem(plainError(e)));
    setBusy(false);
  };
  const chip = STATE_CHIP[talk.state];
  const live = talk.state === "open";
  return (
    <SidePanel
      className="talk-full"
      label={`${pairTitle(names)}, in full`}
      noun="the conversation"
      onClose={closeTalk}
      title={
        <span className="talk-full-title">
          <PairMarks names={names} />
          <span className="talk-card-title">
            <b className="display rpanel-name">{pairTitle(names)}</b>
            <span className="small faint">{allowedWords(talk)}</span>
          </span>
        </span>
      }
      actions={
        <>
          <span className={`status-chip tone-${chip.tone}`}>{chip.label}</span>
          {live && (
            <button type="button" className="btn btn-sm" aria-disabled={busy} onClick={() => void act(stopTalk)}>
              Stop
            </button>
          )}
          {held && resumable(talk) && (
            <button type="button" className="btn btn-sm" aria-disabled={busy} onClick={() => void act(resumeTalk)}>
              Let them carry on
            </button>
          )}
        </>
      }
    >
      <div className="talk-full-sides small faint">
        <span>
          <b className="talk-who-agent">{names.agent}</b> · this hub
        </span>
        <span>
          <b className="talk-who-peer">{names.peer}</b> · {names.hub}
        </span>
        {talk.shares.length > 0 && (
          <details className="talk-full-shared">
            <summary>
              Shared: {talk.shares.length} item{talk.shares.length === 1 ? "" : "s"}, as the card you allowed said
            </summary>
            <ul>
              {talk.shares.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ul>
          </details>
        )}
      </div>
      {problem && (
        <p className="small state-blocked talk-full-problem" role="alert">
          {problem}
        </p>
      )}
      <div ref={pane} className="talk-full-messages">
        <ol ref={list} className="talk-full-list" aria-label="Messages">
          {(messages ?? []).map((m) => {
            const note = passingNote(m, names);
            const who = speakerName(m.speaker, names);
            return (
              <li key={m.seq} className={`talk-msg talk-msg-${m.speaker}${m.passing === "dropped" ? " talk-msg-dropped" : ""}`}>
                {m.speaker === "hub" ? (
                  <span className="talk-msg-hub small muted">{m.text}</span>
                ) : (
                  <>
                    <Mark name={m.speaker === "person" ? "You" : who} size="sm" person={m.speaker === "person"} />
                    <div className="talk-msg-body">
                      <div className="talk-msg-head">
                        <b className={`talk-who talk-who-${m.speaker}`}>{who}</b>
                        {note && <span className="small faint">{note}</span>}
                        <span className="small faint talk-msg-time">{time(m.at)}</span>
                      </div>
                      <p className="talk-msg-text">
                        <Mentions text={m.text} />
                      </p>
                    </div>
                  </>
                )}
              </li>
            );
          })}
        </ol>
      </div>
      <TalkActivity words={activity(talk, last, names)} live={live} className="talk-full-activity" announce />
      <StepIn talkRef={talkRef} names={names} open={live} />
    </SidePanel>
  );
}

/** The talk open in full beside the chat, if any. */
export function TalkPanel() {
  const open = useTalks((s) => s.open);
  return open ? <TalkView key={`${open.hubId}/${open.id}`} talkRef={open} /> : null;
}
