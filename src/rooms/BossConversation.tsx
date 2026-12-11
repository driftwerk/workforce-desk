import { RichHostProvider, RichMarkdown, type RichHost } from "@workforce/rich";
import { memo, useState, type ReactNode } from "react";
import type { ChatMessage } from "../chat/types";
import { clock } from "../floor/time";
import { bossOf } from "../hub/client";
import type { HubRef } from "../hub/net";
import type { BossStanding } from "../hub/types";
import { ImageBudget } from "../shell/RemoteImage";
import { plainError } from "../ui/plainError";
import { firstLine } from "../unread/notices";
import { readBossState, resumable } from "./bossState";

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
    bossOf(hub, agent)
      .resume()
      .then((lifted) => {
        if (!lifted.length) setProblem(`${name} isn’t stopped any more.`);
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

/** `summary` (in `head`), opening to `text` in markdown (in `body`),
 *  which is rendered only once it is open. */
function Fold({ className, head, body, summary, text }: { className: string; head?: string; body: string; summary: (open: boolean) => ReactNode; text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <details className={className} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className={head}>{summary(open)}</summary>
      {open && (
        <div className={`${body} rich`}>
          <ImageBudget>
            <RichMarkdown text={text} />
          </ImageBudget>
        </div>
      )}
    </details>
  );
}

/** A notice the hub posted in the conversation: one compact row, opening
 *  to the rest of what it says. */
export const NoticeRow = memo(function NoticeRow({ message }: { message: ChatMessage }) {
  const [head = "", ...rest] = message.content.trim().split("\n");
  const more = rest.join("\n").trim();
  return (
    <div className="ev dm-notice" data-message-id={message.id}>
      <time className="ev-time" dateTime={message.at}>
        {clock(message.at)}
      </time>
      <span className="ev-dot ev-manager" aria-hidden="true" />
      {more ? <Fold className="ev-text" body="dm-notice-more" summary={() => head} text={more} /> : <span className="ev-text">{head}</span>}
    </div>
  );
});

/** A boss's working note, said between what it tells you: one muted line,
 *  opening to all of it. */
export function WorkingNote({ text, host }: { text: string; host: RichHost }) {
  return (
    <RichHostProvider host={host}>
      <Fold className="msg-note-fold" head="msg-text" body="msg-text" summary={(open) => (open ? "Show less" : firstLine(text))} text={text} />
    </RichHostProvider>
  );
}
