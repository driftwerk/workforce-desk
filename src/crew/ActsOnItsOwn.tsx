import { useCallback, useEffect, useRef, useState } from "react";
import type { Agent, HubAccount } from "../chat/types";
import { HubError } from "../hub/client";
import { plainError } from "../ui/plainError";
import { actsOnItsOwn, setActsOnItsOwn, type Asks, type ActsOnItsOwn as Answer } from "./asksFirst";

const CHOICES: { asks: Asks; label: string }[] = [
  { asks: "dangerous", label: "Acts on its own" },
  { asks: "risky", label: "Asks first" },
];

/** A refusal of the switch in the person's words. */
const said = (e: unknown): string =>
  e instanceof HubError && (e.status === 401 || e.status === 403) ? "Only its owner or an admin can change this." : plainError(e);

/** Whether `agent` acts on its own or asks you first, on its own hub: what
 *  it still asks about either way, and the rules someone set that make it
 *  ask. Hidden where its hub doesn't say, or you can't see it. */
export function ActsOnItsOwn({ agent, hub }: { agent: Agent; hub: HubAccount | undefined }) {
  const [answer, setAnswer] = useState<Answer | null | "hidden">(null);
  const [saving, setSaving] = useState<Asks | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const shownFor = useRef(0);

  const read = useCallback(async () => {
    if (!hub) return setAnswer("hidden");
    const shown = shownFor.current;
    try {
      const a = await actsOnItsOwn(hub, agent.id);
      if (shown === shownFor.current) setAnswer(a);
    } catch {
      if (shown === shownFor.current) setAnswer("hidden");
    }
  }, [hub, agent.id]);

  useEffect(() => {
    setAnswer(null);
    setProblem(null);
    void read();
    return () => {
      shownFor.current++;
    };
  }, [read]);

  if (answer === null || answer === "hidden" || !hub) return null;

  const choose = async (asks: Asks) => {
    if (saving || asks === answer.asks) return;
    setSaving(asks);
    setProblem(null);
    try {
      await setActsOnItsOwn(hub, agent.id, asks);
      setAnswer({ ...answer, asks });
    } catch (e) {
      setProblem(said(e));
    }
    setSaving(null);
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
      {answer.asks === "dangerous" ? (
        <>
          <p className="small faint">
            {agent.name} does its work without stopping to ask you. Everything it does is in the audit, and Stop still stops it. It still asks you before anything that:
          </p>
          <ul className="small faint" aria-label="What it still asks you about">
            {answer.never.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        </>
      ) : (
        <p className="small faint">{agent.name} asks you first before anything risky.</p>
      )}
      {!answer.canChange && <p className="ability-note small">Only its owner or an admin can change this.</p>}
      {answer.stillAskedBy.length > 0 && (
        <>
          <p className="small">Still asks because you or an admin set it</p>
          <ul className="small faint" aria-label="Rules that make it ask">
            {answer.stillAskedBy.map((r) => (
              <li key={`${r.by}:${r.name}:${r.tool}`}>
                <span className="mono">{r.tool}</span> · {r.by === "policy" ? `the policy rule ${r.name}` : "a permission rule on this agent"}
              </li>
            ))}
          </ul>
        </>
      )}
      {problem && (
        <p className="small state-blocked" role="alert">
          {problem}
        </p>
      )}
    </section>
  );
}
