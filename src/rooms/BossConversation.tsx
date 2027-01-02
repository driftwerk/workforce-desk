import { AgentMarkdown } from "../mentions/AgentMarkdown";
import { Mentions } from "../mentions/Mentions";
import { memo, useState, type ReactNode } from "react";
import { carriesCard } from "../chat/cards";
import { isWorkingNote } from "../chat/notes";
import { splitKey } from "../chat/thread";
import type { Agent, ChatMessage } from "../chat/types";
import { BossWorkLists } from "../floor/BossWork";
import { clock, useMinute } from "../floor/time";
import { bossOf } from "../hub/client";
import type { HubRef } from "../hub/net";
import { useDesk } from "../hub/store";
import type { BossStanding } from "../hub/types";
import { UUID } from "../shell/hubLinks";
import { ImageBudget } from "../shell/RemoteImage";
import { plainError } from "../ui/plainError";
import { firstLine } from "../ui/plain";
import { readBossState, resumable, useBossWork } from "./bossState";
import { overseerShown } from "./Overseer";
import { OpenSession } from "./Said";

/** Under the DM's header: working or what it waits on, in a quiet line; or
 *  paused, why and what ends it, with Resume where Resume lifts it. */
export function BossBanner({ chatKey, hub, agent, name, standing }: { chatKey: string; hub: HubRef; agent: string; name: string; standing: BossStanding }) {
  const [resuming, setResuming] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  if (!standing.paused)
    return (
      <p className="boss-banner small" role="status" aria-label={`Where ${name} is`}>
        <span className={standing.doing === "running" ? "dot dot-working" : "dot"} aria-hidden="true" />
        <span className="muted">{standing.said}</span>
      </p>
    );
  const resume = () => {
    setResuming(true);
    setProblem(null);
    bossOf(hub, agent, splitKey(chatKey).boss?.scope)
      .resume()
      .then(({ lifted, stays }) => {
        if (stays.length) setProblem(stays[0]!);
        else if (!lifted.length) setProblem(`${name} isn’t paused any more.`);
        return readBossState(chatKey, hub, agent);
      })
      .catch((e: unknown) => setProblem(plainError(e)))
      .finally(() => setResuming(false));
  };
  return (
    <div className="breaker-banner boss-banner" role="status" aria-label={`${name} is paused`}>
      <span className="dot dot-blocked" aria-hidden="true" />
      <span className="breaker-text">
        {standing.said}
        {problem && (
          <span className="small state-blocked breaker-why" role="alert">
            {problem}
          </span>
        )}
      </span>
      {resumable(standing) && (
        <span className="breaker-buttons">
          <button type="button" className="btn btn-blocked" disabled={resuming} onClick={resume}>
            {resuming ? "Resuming…" : "Resume"}
          </button>
        </span>
      )}
    </div>
  );
}

/** Above a boss's conversation, folded: its work list and watches there
 *  (over a group, that group's), read while `shown`. */
export function BossConversationWork({ chatKey, hub, boss, shown }: { chatKey: string; hub: HubRef; boss: Agent; shown: boolean }) {
  const { state, work } = useBossWork(chatKey, hub, boss.id, shown);
  const now = useMinute();
  const open = state?.conversations.reduce((n, c) => n + c.openWork, 0) ?? 0;
  return (
    <details className="boss-conversation-work">
      <summary className="small">{`${boss.name}’s work here${open > 0 ? ` · ${open} open` : ""}`}</summary>
      <BossWorkLists work={work} open={open} boss={boss} now={now} />
    </details>
  );
}

/** `summary`, opening to `text` in markdown (in `body`), which is rendered
 *  only once it is open. */
function Fold({ className, body, summary, text }: { className: string; body: string; summary: (open: boolean) => ReactNode; text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <details className={className} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{summary(open)}</summary>
      {open && (
        <div className={`${body} rich`}>
          <ImageBudget>
            <AgentMarkdown text={text} />
          </ImageBudget>
        </div>
      )}
    </details>
  );
}

/** How each kind of notice a boss's conversation is given shows in its
 *  DM: what it is, and its dot. A kind Desk doesn't know shows as a plain
 *  notice. */
const NOTICE_KINDS: Readonly<Record<string, { label: string; dot: string }>> = {
  turn_end: { label: "Finished", dot: "ev-done" },
  asked: { label: "Asks", dot: "ev-blocked" },
  request: { label: "Request", dot: "ev-blocked" },
  failed: { label: "Failed", dot: "ev-failed" },
  delivery: { label: "Delivered", dot: "ev-manager" },
  person_elsewhere: { label: "You wrote elsewhere", dot: "ev-you" },
  watch_end: { label: "Watch ended", dot: "ev-done" },
  limit: { label: "Plan limit", dot: "ev-blocked" },
  handed: { label: "Handed over", dot: "ev-manager" },
  preference: { label: "Preference", dot: "ev-manager" },
  due: { label: "Due", dot: "ev-manager" },
  quiet: { label: "Gone quiet", dot: "ev-quiet" },
  plan: { label: "Desk plan", dot: "ev-manager" },
};

/** Whether `m` shows as a notice row: a notice its conversation was given,
 *  or, in a boss's conversation (`conversation`), any plain notice. */
export const noticeRow = (m: ChatMessage, conversation: boolean): boolean =>
  !!m.notice || (conversation && m.delivery === "notice" && !overseerShown(m.desk));

/** Whether `m` is a notice row of a boss's conversation its hub weighed
 *  routine, which never shows; one that carries a card always does. */
export const routineNotice = (m: ChatMessage): boolean => m.weight === "routine" && noticeRow(m, true) && !carriesCard(m);

/** Whether `m` shows in a boss's DM and its threads: never a working note
 *  nor a routine notice row. */
export const shownInConversation = (m: ChatMessage): boolean => !isWorkingNote(m) && !routineNotice(m);

const WHOLE_REPLY = /^Whole reply: [\d,]+ characters/m;
const SESSION_OF = new RegExp(`\\(session (${UUID})\\)`, "i");

/** The session whose whole reply `text`, a turn's notice, says is kept
 *  beside it; null when it says none is. */
export const wholeReplyOf = (text: string): string | null =>
  WHOLE_REPLY.test(text) ? (SESSION_OF.exec(text)?.[1]?.toLowerCase() ?? null) : null;

/** A notice in the conversation: one compact row, its kind and first
 *  line, opening to all it says, which is rendered only once it is open;
 *  a turn's whole reply kept beside it opens its session, when it's here. */
export const NoticeRow = memo(function NoticeRow({ message }: { message: ChatMessage }) {
  const kind = message.notice ? NOTICE_KINDS[message.notice] : undefined;
  const text = message.content.trim();
  const head = firstLine(text);
  const whole = wholeReplyOf(text);
  const opens = useDesk((s) => !!whole && !!s.sessions[whole]);
  const label = kind && <span className="dm-notice-kind">{kind.label} · </span>;
  return (
    <div className="ev dm-notice" data-message-id={message.id}>
      <time className="ev-time" dateTime={message.at}>
        {clock(message.at)}
      </time>
      <span className={`ev-dot ${kind?.dot ?? "ev-manager"}`} aria-hidden="true" />
      {text === head ? (
        <span className="ev-text">
          {label}
          <Mentions text={head} />
        </span>
      ) : (
        <Fold
          className="ev-text"
          body="dm-notice-more"
          summary={(open) => (
            <>
              {label}
              {open ? "Show less" : head}
            </>
          )}
          text={text}
        />
      )}
      {opens && whole && <OpenSession link={{ sessionId: whole, name: "Whole reply" }} short />}
    </div>
  );
});
