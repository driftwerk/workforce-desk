// An agent on a paired hub's way to boss one of the person's groups, from
// the agent's own settings: pick the group, and that group's Boss sheet
// opens with the agent picked (the sheet's own flow from there); and to
// stop bossing each group it runs, as that sheet's Stop does.

import { useEffect, useId, useRef, useState } from "react";
import { agentKey, type Agent, type HubAccount } from "../chat/types";
import { useChat } from "../chat/store";
import { splitKey } from "../chat/thread";
import { useOverview } from "../overview/store";
import { BossSheet } from "../groups/BossSheet";
import { bossNameOf, bossOfGroup, grantGroupsOf } from "../groups/bosses";
import { stopBoss } from "../groups/bossStop";
import { doneSaid, talkKey } from "../groups/remoteBoss";
import { below } from "../groups/rows";
import { newGroup, useLayout } from "../groups/store";
import { Menu, type MenuEntry } from "../ui/Menu";
import { plainError } from "../ui/plainError";
import { useGrantBosses } from "./grantBoss";
import { UpdatesSettings } from "./Updates";

const newId = (): string =>
  typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `g-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

/** The key of group `group`'s conversation with `party`, its boss: asked of
 *  its hub (asking opens it there) until found, then kept while Desk runs;
 *  none where the boss runs no conversation of its own. */
const conversations = new Map<string, Promise<string | null>>();
const conversationOf = (group: string, party: string, hubs: readonly HubAccount[]): Promise<string | null> => {
  const at = `${party} ${group}`;
  const known =
    conversations.get(at) ??
    talkKey(group, hubs).then((key) => (key && splitKey(key).agent === party && splitKey(key).boss ? key : null));
  conversations.set(at, known);
  known.then(
    (key) => key ?? conversations.delete(at),
    () => conversations.delete(at),
  );
  return known;
};

/** How `agent` tells you what happened in group `group` (`name`), which it
 *  runs as one conversation: through that conversation, on its hub. None
 *  for a classic boss, whose owner sets it. */
function GroupUpdates({ agent, group, name }: { agent: Agent; group: string; name: string }) {
  const hubs = useChat((s) => s.hubs);
  const [boss, setBoss] = useState<string | null>(null);
  const party = agentKey(agent);
  const reached = hubs.some((h) => h.id === agent.hubId);
  useEffect(() => {
    if (!reached) return;
    let live = true;
    conversationOf(group, party, useChat.getState().hubs).then(
      (key) => live && setBoss(key),
      (e: unknown) => console.warn(`couldn’t find ${agent.name}’s conversation over ${name}:`, e),
    );
    return () => {
      live = false;
    };
  }, [group, party, reached, agent.name, name]);
  return boss && <UpdatesSettings agent={agent} boss={boss} place={name} />;
}

export function BossOfAGroup({ agent, hub }: { agent: Agent; hub: HubAccount }) {
  const head = useId();
  const { groups } = useLayout();
  const byGroup = useGrantBosses((s) => s.byGroup);
  const named = useGrantBosses((s) => s.named);
  const roster = useChat((s) => s.roster);
  const local = useChat((s) => s.hubs.find((h) => h.local)?.id);
  const manager = useOverview((s) => s.manager);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [sheet, setSheet] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  // Which groups they run already, read as the settings open.
  const ids = groups.map((g) => g.id).join(",");
  useEffect(() => {
    for (const g of groups) useGrantBosses.getState().ensure(g.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids]);
  const party = agentKey(agent);
  const runs = groups.filter((g) => byGroup[g.id]?.id === party);
  // Paused or being stopped too, as the sidebar tags them.
  const grantNamed = grantGroupsOf(agent, named);
  const stoppable = groups.filter((g) => grantNamed.includes(g.id));
  const mainName = bossNameOf(roster, local, manager);
  /** A group of its own for them to run, when the person has none (or
   *  wants one): named for them, renamed in the sidebar. */
  const fresh = async () => {
    setProblem(null);
    setNotice(null);
    const id = newId();
    if (await newGroup(id, `${agent.name}’s group`)) setSheet(id);
    else setProblem("Desk couldn’t make the group. Try again in a moment.");
  };
  const stop = async (group: { id: string; name: string }) => {
    setBusy(true);
    setProblem(null);
    setNotice(null);
    try {
      const { done } = await stopBoss(group.id);
      if (done.cancelled) return;
      const failed = doneSaid(done);
      setProblem(failed);
      if (!failed) setNotice(`${agent.name} no longer bosses ${group.name}: ${bossNameOf(roster, local, manager, bossOfGroup(manager, group.id)?.agentId)} runs it.`);
    } catch (e) {
      setProblem(plainError(e));
    } finally {
      setBusy(false);
    }
  };
  const entries: MenuEntry[] = [
    ...groups.map((g): MenuEntry => ({ kind: "item", label: g.name, hint: runs.some((r) => r.id === g.id) ? "runs it" : undefined, onSelect: () => setSheet(g.id) })),
    ...(groups.length ? [{ kind: "separator" as const }] : []),
    { kind: "item", label: `New group for ${agent.name}`, onSelect: () => void fresh() },
  ];
  return (
    <section className="agent-section" aria-labelledby={head}>
      <h2 id={head}>Boss of a group</h2>
      <p className="small muted">
        {runs.length
          ? `${agent.name} runs ${runs.map((g) => g.name).join(", ")}, from ${hub.label}.`
          : `${agent.name} can run one of your groups’ sessions from ${hub.label}: you choose how much they may do and what they see.`}
      </p>
      <div className="agent-section-actions">
        <button
          ref={button}
          type="button"
          className="btn btn-sm"
          aria-haspopup="menu"
          aria-expanded={!!menu}
          disabled={busy}
          onClick={(e) => setMenu(below(e.currentTarget))}
        >
          Make {agent.name} a group’s boss…
        </button>
        {stoppable.map((g) => (
          <button key={g.id} type="button" className="btn btn-sm btn-danger" disabled={busy} onClick={() => void stop(g)}>
            Stop bossing {g.name}
          </button>
        ))}
      </div>
      {stoppable.length > 0 && (
        <p className="small muted">
          Stop ends {agent.name}’s links and grants on every engine, and the group goes back to {mainName}.
        </p>
      )}
      {problem && (
        <p className="small state-blocked" role="alert">
          {problem}
        </p>
      )}
      {notice && !problem && (
        <p className="small state-done" role="status">
          {notice}
        </p>
      )}
      {menu && (
        <Menu
          label={`Which group ${agent.name} runs`}
          at={menu}
          entries={entries}
          onClose={(refocus) => {
            if (refocus) button.current?.focus();
            setMenu(null);
          }}
        />
      )}
      {runs.map((g) => (
        <GroupUpdates key={g.id} agent={agent} group={g.id} name={g.name} />
      ))}
      {sheet && (
        <BossSheet
          group={sheet}
          preselect={agent}
          onClose={() => {
            setSheet(null);
            button.current?.focus();
          }}
        />
      )}
    </section>
  );
}
