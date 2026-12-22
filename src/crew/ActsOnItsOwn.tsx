import { useCallback, useEffect, useRef, useState } from "react";
import { useChat } from "../chat/store";
import type { Agent, HubAccount } from "../chat/types";
import { unticked } from "../ui/plain";
import { SegRadios } from "../ui/Segmented";
import { ACTS_ON_ITS_OWN_FEATURE, ranOnItsOwn, setActsOnItsOwn, type Asks, type RanOnItsOwn } from "../hub/asks";
import { unread, useSentinelSwitch } from "./sentinelSwitch";
import { whenText } from "../computer/access";
import "../styles/computer.css";

const CHOICES: readonly (readonly [Asks, string])[] = [
  ["dangerous", "Acts on its own"],
  ["risky", "Asks first"],
];

/** Whether `hub` says it shows the switch to everyone its agent is listed
 *  to, so that its 404 means the agent isn't shown to you. */
const useOffered = (hub: HubAccount): boolean => useChat((s) => s.hubFeatures[hub.id]?.has(ACTS_ON_ITS_OWN_FEATURE) ?? false);

/** Why the hub answered 404: on one that offers the switch, the agent isn't
 *  listed to you; any other is older, or shows it to its owner alone. */
const unshown = (agent: Agent, hub: HubAccount, offered: boolean): string =>
  offered
    ? `${agent.name} isn’t shared with you on its hub.`
    : hub.local
      ? "This version of Desk can’t do that yet. Update Desk to use it."
      : `${agent.name}’s hub needs an update to show this here.`;

/** Whether `agent` acts on its own or asks you first, on its own hub: what
 *  it still asks about either way, and the rules someone set that make it
 *  ask. */
export function ActsOnItsOwn({ agent, hub }: { agent: Agent; hub: HubAccount }) {
  const offered = useOffered(hub);
  const { read, load, saving, problem, change } = useSentinelSwitch(hub, agent.id);

  if (read.state !== "read") {
    return (
      <section id="own" className="agent-section" aria-labelledby="own-head">
        <h2 id="own-head">Acts on its own</h2>
        {read.state === "unshown" && <p className="small faint">{unshown(agent, hub, offered)}</p>}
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

  const choose = (asks: Asks) => {
    if (asks !== answer.asks) void change({ asks }, () => setActsOnItsOwn(hub, agent.id, asks));
  };

  return (
    <section id="own" className="agent-section" aria-labelledby="own-head">
      <div className="ability-head">
        <h2 id="own-head">Acts on its own</h2>
        <SegRadios label={`Whether ${agent.name} acts on its own`} options={CHOICES} value={answer.asks} disabled={saving || !answer.canChange} onPick={choose} />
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
        {answer.canChange ? <DoneOnItsOwn agent={agent} hub={hub} /> : <p className="ability-note small faint">Only its owner or an admin can change this.</p>}
      </div>
      {problem && (
        <p className="small state-blocked" role="alert">
          {problem}
        </p>
      )}
    </section>
  );
}

/** What was read of what the agent did on its own: the pages so far and
 *  where the next begins, 404 (`unshown`), or why not. */
type Done = { state: "reading" } | Shown | { state: "unshown" } | { state: "failed"; problem: string };
type Shown = { state: "read"; rows: RanOnItsOwn[]; next: string | null };

/** What `agent` did on its own that it would have asked you about first,
 *  newest first, a page at a time, from its own hub's audit: for whoever
 *  may flip its switch. */
function DoneOnItsOwn({ agent, hub }: { agent: Agent; hub: HubAccount }) {
  const offered = useOffered(hub);
  const [done, setDone] = useState<Done>({ state: "reading" });
  const [more, setMore] = useState<"idle" | "reading" | { problem: string }>("idle");
  const shownFor = useRef(0);

  const read = useCallback(
    async (after: Shown | null) => {
      const shown = shownFor.current;
      const next: Done = await ranOnItsOwn(hub, agent.id, after?.next ?? undefined).then(
        (page): Done => ({ state: "read", rows: [...(after?.rows ?? []), ...page.rows], next: page.next }),
        unread,
      );
      if (shown !== shownFor.current) return;
      if (after && next.state !== "read") {
        setMore({ problem: next.state === "failed" ? next.problem : "Couldn’t read more just now." });
        return;
      }
      setMore("idle");
      setDone(next);
    },
    [hub, agent.id],
  );

  useEffect(() => {
    setDone({ state: "reading" });
    setMore("idle");
    void read(null);
    return () => {
      shownFor.current++;
    };
  }, [read]);

  const again = () => {
    setDone({ state: "reading" });
    void read(null);
  };
  const showMore = () => {
    if (done.state !== "read" || more === "reading") return;
    setMore("reading");
    void read(done);
  };

  return (
    <div className="ability-row">
      <div className="ability-text own-done">
        <b>What it did on its own</b>
        <span className="ability-sub">Each of these is something it would have asked you about first.</span>
        {done.state === "reading" ? (
          <span className="small faint">Reading…</span>
        ) : done.state === "unshown" ? (
          <span className="small faint">{unshown(agent, hub, offered)}</span>
        ) : done.state === "failed" ? (
          <span className="small state-blocked" role="alert">
            {done.problem}{" "}
            <button type="button" className="link small" onClick={again}>
              Try again
            </button>
          </span>
        ) : done.rows.length === 0 ? (
          <span className="small faint">Nothing yet. What {agent.name} does without asking you shows here.</span>
        ) : (
          <>
            <ul className="computer-list" aria-label={`What ${agent.name} did on its own`}>
              {done.rows.map((r) => (
                <li key={r.id} className="computer-row">
                  <span className="computer-row-text">
                    <span className="small faint">
                      {whenText(r.at)}
                      {r.read ? ` · after reading ${r.read}` : ""}
                    </span>
                    <span className="mono small" title={r.tool}>
                      {r.tool}
                    </span>
                    {r.signal && <span className="small">{unticked(r.signal)}</span>}
                  </span>
                </li>
              ))}
            </ul>
            {typeof more === "object" && (
              <span className="small state-blocked" role="alert">
                {more.problem}
              </span>
            )}
            {done.next && (
              <button type="button" className="link small" disabled={more === "reading"} onClick={showMore}>
                {more === "reading" ? "Reading…" : typeof more === "object" ? "Try again" : "Show more"}
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
