import { useChat } from "../chat/store";
import type { Agent, HubAccount } from "../chat/types";
import { APPROVALS_PLACE_FEATURE, setAsksIn, type AsksIn } from "../hub/asks";
import { SegRadios } from "../ui/Segmented";
import { useSentinelSwitch } from "./sentinelSwitch";

const CHOICES: readonly (readonly [AsksIn, string])[] = [
  ["boss", "Your boss’s chat"],
  ["agent", "This agent’s chat"],
];

/** What each choice does, in the person's words. */
const said = (asksIn: AsksIn, name: string): string =>
  asksIn === "boss"
    ? `When ${name}’s jobs, monitors or webhooks need your say, the request appears in your boss’s chat, saying which job and why. With no boss, it appears in ${name}’s chat. Your boss shows it to you and never decides it for you.`
    : `When ${name}’s jobs, monitors or webhooks need your say, the request appears in ${name}’s chat, saying which job and why.`;

/** Where what `agent`'s jobs and monitors ask you appears, as its own hub
 *  keeps it (`[sentinel] asks_in`): your boss's chat or the agent's own.
 *  What a conversation with it asks always stays in that conversation. */
export function ApprovalsPlace({ agent, hub }: { agent: Agent; hub: HubAccount }) {
  const offered = useChat((s) => s.hubFeatures[hub.id]?.has(APPROVALS_PLACE_FEATURE) ?? false);
  const { read, load, saving, problem, change } = useSentinelSwitch(hub, agent.id, offered);

  if (!offered) return null;
  const answer = read.state === "read" ? read.answer : null;
  const asksIn = answer?.asksIn ?? "boss";
  const choose = (next: AsksIn) => {
    if (next !== asksIn) void change({ asksIn: next }, () => setAsksIn(hub, agent.id, next));
  };

  return (
    <section id="approvals" className="agent-section" aria-labelledby="approvals-head">
      <div className="ability-head">
        <h2 id="approvals-head">Approvals from its jobs and monitors</h2>
        {answer && (
          <SegRadios
            label={`Where ${agent.name}’s jobs and monitors ask you`}
            options={CHOICES}
            value={asksIn}
            disabled={saving || !answer.canChange}
            onPick={choose}
          />
        )}
      </div>
      {read.state === "reading" && <p className="small faint">Reading…</p>}
      {read.state === "unshown" && <p className="small faint">{agent.name} isn’t shared with you on its hub.</p>}
      {read.state === "failed" && (
        <p className="small state-blocked" role="alert">
          {read.problem}{" "}
          <button type="button" className="link small" onClick={() => void load()}>
            Try again
          </button>
        </p>
      )}
      {answer && (
        <div className="ability-card">
          <div className="ability-row">
            <div className="ability-text">
              <span className="ability-sub">{said(asksIn, agent.name)}</span>
            </div>
          </div>
          {!answer.canChange && <p className="ability-note small faint">Only its owner or an admin can change this.</p>}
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
