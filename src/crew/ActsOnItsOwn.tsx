import { useCallback, useEffect, useRef, useState } from "react";
import type { Agent, HubAccount } from "../chat/types";
import { HubError } from "../hub/client";
import { plainError } from "../ui/plainError";
import { actsOnItsOwn, setActsOnItsOwn, type Asks, type ActsOnItsOwn as Answer } from "../hub/asks";

const CHOICES: { asks: Asks; label: string }[] = [
  { asks: "dangerous", label: "Acts on its own" },
  { asks: "risky", label: "Asks first" },
];

/** A refusal of the switch in the person's words. */
const said = (e: unknown): string => (e instanceof HubError && (e.status === 401 || e.status === 403) ? "Only its owner or an admin can change this." : plainError(e));

/** What the agent's hub said: its answer, that it has no such switch (an
 *  older hub: 404), or why it couldn't be read. */
type Read = { state: "reading" } | { state: "read"; answer: Answer } | { state: "unknown" } | { state: "failed"; problem: string };

/** Whether `agent` acts on its own or asks you first, on its own hub: what
 *  it still asks about either way, and the rules someone set that make it
 *  ask. */
export function ActsOnItsOwn({ agent, hub }: { agent: Agent; hub: HubAccount }) {
  const [read, setRead] = useState<Read>({ state: "reading" });
  const [saving, setSaving] = useState<Asks | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const shownFor = useRef(0);

  const load = useCallback(async () => {
    const shown = shownFor.current;
    const next: Read = await actsOnItsOwn(hub, agent.id).then(
      (answer): Read => ({ state: "read", answer }),
      (e): Read => (e instanceof HubError && e.status === 404 ? { state: "unknown" } : { state: "failed", problem: plainError(e) }),
    );
    if (shown === shownFor.current) setRead(next);
  }, [hub, agent.id]);

  useEffect(() => {
    setRead({ state: "reading" });
    setProblem(null);
    void load();
    return () => {
      shownFor.current++;
    };
  }, [load]);

  if (read.state !== "read") {
    return (
      <section id="own" className="agent-section" aria-labelledby="own-head">
        <h2 id="own-head">Acts on its own</h2>
        {read.state === "unknown" && (
          <p className="small faint">{hub.local ? "This version of Desk can’t do that yet. Update Desk to use it." : `${agent.name}’s hub doesn’t have this setting yet.`}</p>
        )}
        {read.state === "failed" && (
          <p className="small state-blocked" role="alert">
            {read.problem}{" "}
            <button type="button" className="link small" onClick={() => void load()}>
              Try again
            </button>
          </p>
        )}
      </section>
    );
  }
  const { answer } = read;

  const choose = async (asks: Asks) => {
    if (saving || asks === answer.asks) return;
    const shown = shownFor.current;
    setSaving(asks);
    setProblem(null);
    try {
      await setActsOnItsOwn(hub, agent.id, asks);
      if (shown === shownFor.current) setRead({ state: "read", answer: { ...answer, asks } });
    } catch (e) {
      if (shown === shownFor.current) setProblem(said(e));
    }
    if (shown === shownFor.current) setSaving(null);
  };

  return (
    <section id="own" className="agent-section" aria-labelledby="own-head">
      <div className="ability-head">
        <h2 id="own-head">Acts on its own</h2>
        <div className="seg" role="radiogroup" aria-label={`Whether ${agent.name} acts on its own`}>
          {CHOICES.map((c) => (
            <button key={c.asks} type="button" role="radio" aria-checked={answer.asks === c.asks} disabled={!!saving || !answer.canChange} onClick={() => void choose(c.asks)}>
              {c.label}
            </button>
          ))}
        </div>
      </div>
      <div className="ability-card">
        <div className="ability-row">
          <div className="ability-text">
            {answer.asks === "dangerous" ? (
              <>
                <span className="ability-sub">
                  {agent.name} does its work without stopping to ask you. Everything it does is in the audit, and Stop still stops it. It still asks you before anything that:
                </span>
                <ul className="own-asks" aria-label="What it still asks you about">
                  {answer.never.map((n) => (
                    <li key={n}>{n}</li>
                  ))}
                </ul>
              </>
            ) : (
              <span className="ability-sub">{agent.name} asks you first before anything risky.</span>
            )}
          </div>
        </div>
        {answer.stillAskedBy.length > 0 && (
          <div className="ability-row">
            <div className="ability-text">
              <b>Still asks because you or an admin set it</b>
              <ul className="own-asks" aria-label="Rules that make it ask">
                {answer.stillAskedBy.map((r) => (
                  <li key={`${r.by}:${r.name}:${r.tool}`}>
                    <span className="mono">{r.tool}</span> · {r.by === "policy" ? `the policy rule ${r.name}` : "a permission rule on this agent"}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}
        {!answer.canChange && <p className="ability-note small faint">Only its owner or an admin can change this.</p>}
      </div>
      {problem && (
        <p className="small state-blocked" role="alert">
          {problem}
        </p>
      )}
    </section>
  );
}
