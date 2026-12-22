import { useCallback, useEffect, useRef, useState } from "react";
import { useChat } from "../chat/store";
import type { Agent, HubAccount } from "../chat/types";
import { HubError } from "../hub/client";
import { APPROVALS_PLACE_FEATURE, actsOnItsOwn, setAsksIn, type AsksIn } from "../hub/asks";
import { plainError } from "../ui/plainError";

const CHOICES: { asksIn: AsksIn; label: string }[] = [
  { asksIn: "boss", label: "Your boss's chat" },
  { asksIn: "agent", label: "This agent's chat" },
];

/** What each choice does, in the person's words. */
const said = (asksIn: AsksIn, name: string): string =>
  asksIn === "boss"
    ? `When ${name}'s jobs, monitors or webhooks need your say, the request appears in your boss's chat, saying which job and why. With no boss, it appears in ${name}'s chat. Your boss shows it to you and never decides it for you.`
    : `When ${name}'s jobs, monitors or webhooks need your say, the request appears in ${name}'s chat, saying which job and why.`;

/** A refusal of the choice in the person's words. */
const refused = (e: unknown): string => (e instanceof HubError && (e.status === 401 || e.status === 403) ? "Only its owner or an admin can change this." : plainError(e));

type Read = { state: "reading" } | { state: "read"; asksIn: AsksIn; canChange: boolean } | { state: "failed"; problem: string };

/** Where what `agent`'s jobs and monitors ask you appears, as its own hub
 *  keeps it (`[sentinel] asks_in`): your boss's chat or the agent's own.
 *  What a conversation with it asks always stays in that conversation. */
export function ApprovalsPlace({ agent, hub }: { agent: Agent; hub: HubAccount }) {
  const offered = useChat((s) => s.hubFeatures[hub.id]?.has(APPROVALS_PLACE_FEATURE) ?? false);
  const [read, setRead] = useState<Read>({ state: "reading" });
  const [saving, setSaving] = useState<AsksIn | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const shownFor = useRef(0);

  const load = useCallback(async () => {
    const shown = shownFor.current;
    const next: Read = await actsOnItsOwn(hub, agent.id).then(
      (answer): Read => ({ state: "read", asksIn: answer.asksIn ?? "boss", canChange: answer.canChange }),
      (e): Read => ({ state: "failed", problem: plainError(e) }),
    );
    if (shown === shownFor.current) setRead(next);
  }, [hub, agent.id]);

  useEffect(() => {
    if (!offered) return;
    setRead({ state: "reading" });
    setProblem(null);
    void load();
    return () => {
      shownFor.current++;
    };
  }, [load, offered]);

  if (!offered) return null;

  const choose = async (asksIn: AsksIn) => {
    if (read.state !== "read" || saving || asksIn === read.asksIn) return;
    const shown = shownFor.current;
    setSaving(asksIn);
    setProblem(null);
    try {
      await setAsksIn(hub, agent.id, asksIn);
      if (shown === shownFor.current) setRead({ ...read, asksIn });
    } catch (e) {
      if (shown === shownFor.current) setProblem(refused(e));
    }
    if (shown === shownFor.current) setSaving(null);
  };

  return (
    <section id="approvals" className="agent-section" aria-labelledby="approvals-head">
      <div className="ability-head">
        <h2 id="approvals-head">Approvals from its jobs and monitors</h2>
        {read.state === "read" && (
          <div className="seg" role="radiogroup" aria-label={`Where ${agent.name}'s jobs and monitors ask you`}>
            {CHOICES.map((c) => (
              <button key={c.asksIn} type="button" role="radio" aria-checked={read.asksIn === c.asksIn} disabled={!!saving || !read.canChange} onClick={() => void choose(c.asksIn)}>
                {c.label}
              </button>
            ))}
          </div>
        )}
      </div>
      {read.state === "reading" && <p className="small faint">Reading…</p>}
      {read.state === "failed" && (
        <p className="small state-blocked" role="alert">
          {read.problem}{" "}
          <button type="button" className="link small" onClick={() => void load()}>
            Try again
          </button>
        </p>
      )}
      {read.state === "read" && (
        <div className="ability-card">
          <div className="ability-row">
            <div className="ability-text">
              <span className="ability-sub">{said(read.asksIn, agent.name)}</span>
            </div>
          </div>
          {!read.canChange && <p className="ability-note small faint">Only its owner or an admin can change this.</p>}
        </div>
      )}
      {problem && (
        <p className="small state-blocked" role="alert">
          {problem}
        </p>
      )}
    </section>
  );
}
