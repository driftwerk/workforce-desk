import { useState } from "react";
import { machineOf, sessionKey } from "../hub/machines";
import { useDesk, useHubOf } from "../hub/store";
import type { Choice, Decision, Denied, Session } from "../hub/types";
import { requestFocus } from "../shell/focus";
import { hubsOwnWords } from "../ui/hubSaid";
import { OptionChips } from "../ui/OptionChips";
import { HoldActions } from "./ModelHeld";
import { dialogStatus, isCliDialog, isQuestion, terminalAsk } from "./pending";
import { one, useUnderWay } from "./underWay";
import { handledText } from "../floor/background";

/** "Bash(cargo test)" → "Bash". */
export const toolName = (tool: string): string => tool.split("(")[0]?.trim() || tool;

/** What allowing a refused tool allows, as its button says: one command,
 *  file or URL where the tool has one (the hub allows just that), else the
 *  whole tool. */
export const allowLabel = (denied: Denied): string => {
  const name = toolName(denied.tool);
  const what = !denied.detail
    ? name
    : ["Bash", "PowerShell", "Monitor"].includes(name)
      ? "this command"
      : ["Edit", "Write", "MultiEdit", "Read", "NotebookEdit"].includes(name)
        ? "this file"
        : name === "WebFetch"
          ? "this URL"
          : name;
  return `Allow ${what} for this session and continue`;
};

/** What a session's turn ended asking the person, with what answers it here:
 *  allowing the tool auto mode refused and carrying on, replying in its
 *  terminal, or leaving it be. */
export function Asked({ session, compact = false }: { session: Session; compact?: boolean }) {
  const fail = useDesk((s) => s.fail);
  const hub = useHubOf(machineOf(session));
  const [dismissing, setDismissing] = useState(false);
  const key = sessionKey(session);
  const doing = useUnderWay((s) => s.doing[key]);
  const refused = useUnderWay((s) => s.allow[key]);
  const busy = dismissing || doing === "allow";
  const asked = session.asked;
  if (session.state !== "asking" || !asked) return null;
  const denied = asked.denied;
  const dismiss = () => {
    if (busy || !hub) return;
    setDismissing(true);
    hub
      .dismissAsked(session.id)
      .catch(fail)
      .finally(() => setDismissing(false));
  };
  const allow = () => {
    if (busy || !hub) return;
    // The hub's own refusal is said here, beside the button.
    one(key, "allow", () => hub.allowAsked(session.id)).catch((e: unknown) => {
      if (!hubsOwnWords(e)) fail(e);
    });
  };
  return (
    <div className={compact ? "approval approval-compact" : "approval"} role="group" aria-label={`${session.name} asked`}>
      <span className="approval-text">
        <b>Needs you · asked</b>
        <span>{asked.ask}</span>
        {!compact && (denied?.detail || asked.why) && <span className="faint">{denied?.detail ? `${denied.detail} · ${denied.reason}` : asked.why}</span>}
      </span>
      <button type="button" className="btn btn-ghost" disabled={busy} onClick={dismiss}>
        Dismiss
      </button>
      {!compact && (
        <button type="button" className="btn btn-ghost" onClick={() => requestFocus(`session:${session.id}`)}>
          Reply…
        </button>
      )}
      {denied?.allowable && (
        <button
          type="button"
          className="btn btn-blocked"
          disabled={busy || !!doing}
          title={denied.detail ? `Only ${denied.detail}, until the session ends` : "Until the session ends"}
          onClick={allow}
        >
          {doing === "allow" ? "Allowing…" : allowLabel(denied)}
        </button>
      )}
      {refused?.own && (
        <p className="approval-refused small state-blocked" role="alert">
          {refused.said}
        </p>
      )}
      {refused?.turnedDown && <HoldActions session={session} />}
    </div>
  );
}

const CODEX_ORDER: Choice[] = ["allow", "allow_for_session", "deny", "cancel"];
const CODEX_LABEL: Record<Choice, string> = {
  allow: "Allow",
  allow_for_session: "Allow for this session",
  deny: "Deny",
  cancel: "Deny and stop",
};

/** The modes Devin's own prompt offers beside Allow and Deny. */
const DEVIN_MODES = ["Accept edits mode", "Bypass mode"] as const;
const DEVIN_MODE_TITLE = "Devin switches modes only in its own prompt: this opens it there, where you choose";

/** What a session its boss has waits on, said calmly: the boss deals with
 *  it, and what it can't it brings to the person as its own card. */
function Handled({ session, compact }: { session: Session; compact: boolean }) {
  return (
    <div className={compact ? "approval approval-compact approval-handled" : "approval approval-handled"} role="status">
      <span className="approval-text">
        <b>{handledText(session)}</b>
        {!compact && <span className="faint">It deals with this first; what it can’t, it brings to you.</span>}
      </span>
    </div>
  );
}

export function Approval({ session, compact = false }: { session: Session; compact?: boolean }) {
  const { fail, open } = useDesk();
  const hub = useHubOf(machineOf(session));
  const pending = session.pending;
  if (session.bossHas && (pending || session.state === "asking")) return <Handled session={session} compact={compact} />;
  if (!pending) return <Asked session={session} compact={compact} />;
  if (!pending.answerable) {
    return (
      <div className={compact ? "approval approval-compact" : "approval"}>
        <span className="approval-text">
          <b>{isCliDialog(pending) ? dialogStatus(pending) : "Needs you in the terminal"}</b>
          <span>{terminalAsk(pending)}</span>
          {!compact && <OptionChips options={pending.options} />}
        </span>
        {compact && (
          <button type="button" className="btn btn-blocked" onClick={() => open(sessionKey(session))}>
            Open
          </button>
        )}
      </div>
    );
  }
  const decide = (d: Decision) => hub?.decide(session.id, pending.id, d).catch(fail);
  if (pending.choices?.length) {
    // Codex's own answers; its terminal asks too, and whichever answers first wins.
    const offered = CODEX_ORDER.filter((c) => pending.choices!.includes(c));
    return (
      <div className={compact ? "approval approval-compact" : "approval"}>
        {!compact && (
          <span className="approval-text">
            <b>Needs you</b>
            <span>
              {pending.tool}
              {pending.detail ? ` · ${pending.detail}` : ""}
              {pending.why ? ` · ${pending.why}` : ""}
            </span>
          </span>
        )}
        {offered.map((c) => (
          <button key={c} type="button" className={c === "allow" ? "btn btn-blocked" : "btn btn-ghost"} onClick={() => decide(c)}>
            {CODEX_LABEL[c]}
          </button>
        ))}
      </div>
    );
  }
  if (session.engine === "devin" && !isQuestion(pending)) {
    // Devin's own prompt's answers, in its words and order. Its hook can only
    // allow (once) or deny: a mode is switched in its own prompt, which Desk
    // leaves up and opens.
    const inDevin = () => {
      decide("terminal");
      open(sessionKey(session));
    };
    return (
      <div className={compact ? "approval approval-compact" : "approval"}>
        {!compact && (
          <span className="approval-text">
            <b>Needs you</b>
            <span>
              {pending.tool}
              {pending.detail ? ` · ${pending.detail}` : ""}
            </span>
          </span>
        )}
        <button type="button" className="btn btn-blocked" title="Just this once" onClick={() => decide("allow")}>
          Allow
        </button>
        {!compact &&
          DEVIN_MODES.map((m) => (
            <button key={m} type="button" className="btn btn-ghost" title={DEVIN_MODE_TITLE} onClick={inDevin}>
              {m}
            </button>
          ))}
        <button type="button" className="btn btn-ghost" onClick={() => decide("deny")}>
          Deny
        </button>
      </div>
    );
  }
  return (
    <div className={compact ? "approval approval-compact" : "approval"}>
      {!compact && (
        <span className="approval-text">
          <b>Needs you</b>
          <span>
            {pending.tool}
            {pending.detail ? ` · ${pending.detail}` : ""}
          </span>
        </span>
      )}
      <button type="button" className="btn btn-ghost" onClick={() => decide("deny")}>
        Deny
      </button>
      {!compact && (
        <button type="button" className="btn btn-ghost" onClick={() => decide("terminal")}>
          Ask in terminal
        </button>
      )}
      <button type="button" className="btn btn-blocked" onClick={() => decide("allow")}>
        Allow once
      </button>
    </div>
  );
}
