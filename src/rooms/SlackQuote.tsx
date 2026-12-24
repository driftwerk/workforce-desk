import type { Directive } from "@workforce/rich";
import { useEffect, useState, type ReactNode } from "react";
import { useChat } from "../chat/store";
import { HubError } from "../hub/client";
import { postedAt, slackLink, slackOf, type SlackQuote } from "../hub/slack";
import { openUrl } from "../platform";
import { plainError } from "../ui/plainError";
import "../styles/slack.css";

// A Slack message an agent quotes in its reply (`::slack{id=…}`), drawn
// from what its hub read, never from the reply's words: who wrote it,
// where and when, what it says, and a way to open it in Slack. It's
// always the message of that id on the hub the conversation is on, kept
// for you there.

/** The directives an agent quotes a Slack message with. */
export const SLACK_DIRECTIVES = ["slack"] as const;

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** How a conversation on hub `hubId` draws a quoted Slack message: a leaf
 *  naming one is drawn from the hub; one that doesn't is its label. */
export const slackDirective =
  (hubId: string) =>
  (d: Directive): ReactNode => {
    if (d.kind !== "leaf") return null;
    const id = d.attributes.id?.trim().toLowerCase() ?? "";
    return ID.test(id) ? <QuoteCard hubId={hubId} id={id} label={d.labelText.trim()} /> : <p className="lib-inline-note">{d.label}</p>;
  };

type Shown = { quote: SlackQuote } | { gone: true } | { problem: string } | null;

/** "Mon 21 Dec, 16:40", or "Today, 10:02". */
export const whenPosted = (at: Date, now: Date = new Date()): string => {
  const time = at.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  if (at.toDateString() === now.toDateString()) return `Today, ${time}`;
  const day = at.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
  return `${day}, ${time}`;
};

/** Why an agent could read it: what the person let agents read. */
export const whyRead = (q: SlackQuote): string =>
  q.direct
    ? "Read from your direct messages, which you let agents read."
    : q.mentionsMe
      ? "Read because it mentions you, which you let agents read."
      : `Read from ${q.channelName ? `#${q.channelName}` : "a channel"}, one of the channels you let agents read.`;

export function QuoteCard({ hubId, id, label }: { hubId: string; id: string; label: string }) {
  const linked = useChat((s) => s.hubs.some((h) => h.id === hubId));
  const [shown, setShown] = useState<Shown>(null);

  useEffect(() => {
    const hub = useChat.getState().hubs.find((h) => h.id === hubId);
    if (!hub) return;
    let live = true;
    slackOf(hub)
      .quote(id)
      .then(
        (quote) => live && setShown({ quote }),
        (e: unknown) => live && setShown(e instanceof HubError && e.status === 404 ? { gone: true } : { problem: plainError(e) }),
      );
    return () => {
      live = false;
    };
  }, [hubId, id, linked]);

  if (!shown || !("quote" in shown)) {
    const said = !linked
      ? "This Slack message is on a hub that isn’t linked any more."
      : !shown
        ? "Fetching…"
        : "gone" in shown
          ? "This Slack message isn’t kept any more."
          : `Desk couldn’t show this Slack message. ${shown.problem}`;
    return (
      <section className="slack-quote slack-quote-note" aria-label={label || "A Slack message"}>
        <p className="small muted">{said}</p>
      </section>
    );
  }
  const q = shown.quote;
  const at = postedAt(q.ts);
  const where = q.direct ? "a direct message" : q.channelName ? `#${q.channelName}` : "a channel";
  const link = slackLink(q.permalink);
  return (
    <article className="slack-quote" aria-label={`Slack message from ${q.author}`}>
      <span className="slack-quote-mark" aria-hidden="true">
        {q.author.trim().charAt(0).toUpperCase() || "S"}
      </span>
      <div className="slack-quote-body">
        <header className="slack-quote-head">
          <b className="slack-quote-author">{q.author}</b>
          <span className="small muted">
            {where}
            {at && ` · ${whenPosted(at)}`}
          </span>
          {link && (
            <a
              className="slack-quote-open small"
              href={link}
              onClick={(e) => {
                e.preventDefault();
                openUrl(link);
              }}
            >
              Open in Slack ↗
            </a>
          )}
        </header>
        <p className="slack-quote-text">{q.text}</p>
        {q.replies > 0 && <span className="small muted">{q.replies === 1 ? "1 reply" : `${q.replies} replies`}</span>}
        <footer className="slack-quote-why small faint">{whyRead(q)}</footer>
      </div>
    </article>
  );
}
