import { useEffect, useState } from "react";
import { create } from "zustand";
import { useChat } from "../chat/store";
import { HubError } from "../hub/client";
import { DraftSettled, slackLink, slackOf, type SlackApi, type SlackDraft } from "../hub/slack";
import { openUrl } from "../platform";
import { plainError } from "../ui/plainError";
import { QuoteCard } from "./SlackQuote";
import "../styles/slack.css";

/** How often each hub said its person's Slack drafts moved: a card reads
 *  its draft again as it does. */
export const useDraftsMoved = create<{ moved: Record<string, number> }>(() => ({ moved: {} }));

/** Hub `hubId` said its person's drafts moved (on another Desk, or by a
 *  send at once). */
export const draftsMoved = (hubId: string): void =>
  useDraftsMoved.setState((s) => ({ moved: { ...s.moved, [hubId]: (s.moved[hubId] ?? 0) + 1 } }));

/** The sign-off the hub puts under the message, as Slack shows it. */
export const signedAs = (d: Pick<SlackDraft, "voice">, you: string | null): string =>
  d.voice === "agent"
    ? you
      ? `For ${you}, from Desk`
      : "Sent from Desk"
    : you
      ? `Desk, on ${you}'s behalf`
      : "Desk, on behalf of the person it works for";

/** What the person is asked: "Desk wants to reply to Sam in #ops". */
export const asking = (d: Pick<SlackDraft, "voice" | "direct" | "targetName" | "threadTs">, agent: string): string => {
  const who = d.voice === "agent" ? agent : "Desk";
  if (d.direct) return `${who} wants to message ${d.targetName}`;
  return d.threadTs ? `${who} wants to reply in ${d.targetName}` : `${who} wants to post in ${d.targetName}`;
};

/** Where it goes, said under the sign-off. */
export const whereItGoes = (d: Pick<SlackDraft, "voice" | "direct" | "targetName" | "threadTs">, agent: string): string => {
  const as = d.voice === "agent" ? `posted by ${agent}’s own Slack bot` : "posted with your Slack sign-in";
  if (d.direct) return `${as} · a direct message to ${d.targetName}`;
  return d.threadTs ? `${as} · a reply in the thread` : `${as} · in ${d.targetName}`;
};

/** What came of an answered draft. */
export const doneLine = (d: SlackDraft, always: boolean): string => {
  if (d.state === "sent")
    return always
      ? `Sent. Desk won’t ask again for ${d.targetName}. Change that in Settings › Connections › Slack.`
      : d.direct
        ? `Sent to ${d.targetName}.`
        : `Sent to ${d.targetName}${d.threadTs ? ", in the thread" : ""}.`;
  if (d.state === "discarded")
    return always ? `Not sent. Agents won’t post to ${d.targetName} for you. Change that in Settings › Connections › Slack.` : "Not sent. Desk kept the draft in case you want it later.";
  if (d.state === "sending") return "Sending…";
  return d.why ?? "Slack didn’t say whether it went. Check Slack before sending it again.";
};

type Shown = { draft: SlackDraft } | { gone: true } | { problem: string } | null;

/** A message an agent asked to post in Slack, shown in its DM for the
 *  person to send, edit or not send; nothing posts until they say. */
export function SlackDraftCard({ hubId, id, agent }: { hubId: string; id: string; agent: string }) {
  const hub = useChat((s) => s.hubs.find((h) => h.id === hubId));
  const you = useChat((s) => s.me[hubId]?.name ?? null);
  const moved = useDraftsMoved((s) => s.moved[hubId] ?? 0);
  const [shown, setShown] = useState<Shown>(null);
  const [text, setText] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [always, setAlways] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const api: SlackApi | null = hub ? slackOf(hub) : null;

  useEffect(() => {
    if (!hub) return;
    let live = true;
    slackOf(hub)
      .draft(id)
      .then(
        (draft) => live && setShown({ draft }),
        (e: unknown) => live && setShown(e instanceof HubError && e.status === 404 ? { gone: true } : { problem: plainError(e) }),
      );
    return () => {
      live = false;
    };
  }, [hub, id, moved]);

  if (!api || !shown || !("draft" in shown)) {
    const said = !api
      ? "This Slack draft is on a hub that isn’t linked any more."
      : !shown
        ? "Fetching…"
        : "problem" in shown
          ? `Desk couldn’t show this Slack draft. ${shown.problem}`
          : "This Slack draft isn’t kept any more.";
    return (
      <section className="slack-draft slack-draft-note" aria-label="A Slack draft">
        <p className="small muted">{said}</p>
      </section>
    );
  }

  const d = shown.draft;
  const move = async (how: (api: SlackApi) => Promise<SlackDraft>, keptAlways = false) => {
    setBusy(true);
    setProblem(null);
    try {
      const draft = await how(api);
      setShown({ draft });
      setAlways(keptAlways && (draft.state === "sent" || draft.state === "discarded"));
      setEditing(false);
      setText(null);
    } catch (e) {
      if (e instanceof DraftSettled) setShown({ draft: e.draft });
      else setProblem(plainError(e));
    } finally {
      setBusy(false);
    }
  };
  const written = text ?? d.text;
  const edited = text !== null && text !== d.text ? text : undefined;
  const send = (keep: boolean) => void move((a) => a.send(d.id, edited, keep), keep);
  const never = () =>
    void move(async (a) => {
      await a.keepRule({ team: d.team, target: d.target, targetName: d.targetName, voice: d.voice, rule: "never" });
      return a.discard(d.id);
    }, true);

  if (d.state !== "held") {
    const link = d.permalink ? slackLink(d.permalink) : null;
    const tone = d.state === "sent" ? "slack-draft-done-sent" : d.state === "discarded" ? "slack-draft-done-kept" : "slack-draft-done-unsure";
    return (
      <div className={`slack-draft-done ${tone}`} role="status">
        <span className="slack-draft-done-line">{doneLine(d, always)}</span>
        {d.state === "sent" && link && (
          <a
            className="link small"
            href={link}
            onClick={(e) => {
              e.preventDefault();
              openUrl(link);
            }}
          >
            Open in Slack ↗
          </a>
        )}
        {d.state === "discarded" && (
          <button type="button" className="btn btn-sm btn-ghost" disabled={busy} onClick={() => void move((a) => a.restore(d.id))}>
            Show it again
          </button>
        )}
        {problem && (
          <span className="state-blocked small" role="alert">
            {problem}
          </span>
        )}
      </div>
    );
  }

  return (
    <section className="slack-draft" role="group" aria-label={`${asking(d, agent)}: waits for your OK`}>
      <div className="slack-draft-kicker">
        <span className="slack-draft-pill">Needs your OK</span>
        <span className="small muted">sending to Slack · {d.workspace}</span>
      </div>
      <b className="slack-draft-title">{asking(d, agent)}</b>
      {d.quote && <QuoteCard hubId={hubId} id={d.quote} label="The message it answers" />}
      <label className="slack-draft-field">
        <span className="slack-draft-label small">
          The message, in full{editing ? " · editing" : ""}
        </span>
        <textarea
          className={editing ? "slack-draft-text slack-draft-text-editing" : "slack-draft-text"}
          rows={5}
          value={written}
          readOnly={!editing}
          aria-label={`Message to ${d.targetName}`}
          onChange={(e) => setText(e.target.value)}
        />
      </label>
      <span className="small muted">
        Signed <b className="slack-draft-sign">{signedAs(d, you)}</b> · {whereItGoes(d, agent)}
      </span>
      {d.why && (
        <span className="state-blocked small" role="alert">
          {d.why}
        </span>
      )}
      {problem && (
        <span className="state-blocked small" role="alert">
          {problem}
        </span>
      )}
      <div className="slack-draft-actions">
        <button type="button" className="btn btn-sm btn-signal" disabled={busy || !written.trim()} onClick={() => send(false)}>
          {busy ? "Sending…" : "Send"}
        </button>
        <button type="button" className="btn btn-sm" disabled={busy} aria-pressed={editing} onClick={() => setEditing(!editing)}>
          {editing ? "Done editing" : "Edit"}
        </button>
        <button type="button" className="btn btn-sm btn-ghost" disabled={busy} onClick={() => void move((a) => a.discard(d.id))}>
          Don’t send
        </button>
        <span className="slack-draft-gap" />
        <button type="button" className="link small" disabled={busy || !written.trim()} onClick={() => send(true)}>
          Send, and don’t ask again for {d.targetName}
        </button>
        <button type="button" className="link small" disabled={busy} onClick={never}>
          Never post to {d.targetName}
        </button>
      </div>
      <details className="slack-draft-preview">
        <summary className="small muted">How it looks in Slack</summary>
        <div className="slack-draft-shown" aria-label="Slack preview">
          <span className="slack-draft-from">
            <b>{d.voice === "agent" ? agent : (you ?? "You")}</b>
          </span>
          <span className="small muted">{signedAs(d, you)}</span>
          <span className="slack-draft-shown-text">{written}</span>
        </div>
        <span className="small faint">Desk adds this sign-off to every message it posts; agents can’t remove it.</span>
      </details>
    </section>
  );
}
