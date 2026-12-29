import { useCallback, useEffect, useState } from "react";
import { useChat } from "../chat/store";
import { useDraftsMoved } from "../rooms/SlackDraft";
import { calledThere, setUpAgainRequest, type ConnectionsApi, type Connector } from "../hub/connections";
import { HubError } from "../hub/client";
import type { AgentBot, SendRule, SendRuleKind, SlackApi, SlackWorkspace } from "../hub/slack";
import { ApproveAgain } from "../connections/ApproveAgain";
import { useSetUpAgent } from "../connections/flow";
import { plainError } from "../ui/plainError";
import "../styles/slack.css";

/** Whether agents may post for the person in each workspace, and where
 *  they said Desk needn't ask, or must never post. */
export function SlackSending({
  api,
  workspaces,
  connections,
  onApproved,
  ask,
}: {
  api: SlackApi;
  workspaces: SlackWorkspace[];
  /** The Slack sign-ins, approved again to let Desk send. */
  connections: { api: ConnectionsApi; connector: Connector } | null;
  onApproved: () => void | Promise<void>;
  /** Asks agent `id` to do `text`; whether it could be asked. */
  ask: (id: string, text: string) => boolean;
}) {
  const manager = useSetUpAgent();
  const local = useChat((s) => s.hubs.find((h) => h.local)?.id);
  const moved = useDraftsMoved((s) => (local ? (s.moved[local] ?? 0) : 0));
  const [rules, setRules] = useState<SendRule[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(async () => {
    setProblem(null);
    try {
      setRules(await api.rules());
    } catch (e) {
      if (e instanceof HubError && e.status === 404) setRules([]);
      else setProblem(`Desk couldn’t read where agents may post. ${plainError(e)}`);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load, moved]);

  const keep = async (rule: SendRule, to: SendRuleKind) => {
    setProblem(null);
    try {
      await api.keepRule({ ...rule, rule: to });
      await load();
    } catch (e) {
      setProblem(`Desk couldn’t keep that. ${plainError(e)}`);
    }
  };

  const closed = workspaces.filter((w) => !w.sends);
  return (
    <section className="slack-reading" aria-label="Posting to Slack for you">
      <h3 className="slack-reading-title">Posting for you</h3>
      <p className="small muted">Agents draft; you send. Every post is signed as from Desk on your behalf.</p>
      {closed.map((w) => (
        <div key={w.team} className="slack-workspace" role="group" aria-label={`Let Desk send in ${w.name}`}>
          <span className="small">Desk can’t post for you in {w.name} yet.</span>
          {connections && (
            <ApproveAgain
              api={connections.api}
              connector={connections.connector}
              connection={{ id: w.connection, name: w.name }}
              onDone={onApproved}
              onAsk={(agent) => ask(agent.id, setUpAgainRequest(connections.connector, { id: w.connection, name: w.name }, agent.id))}
            />
          )}
          {manager && (
            <button
              type="button"
              className="link small"
              onClick={() => {
                const there = connections ? calledThere(connections.connector, { id: w.connection, name: w.name }) : w.name;
                if (!ask(manager.id, updateRequest(there))) setProblem(`${manager.name} isn’t on this computer to ask.`);
              }}
            >
              Approved and still can’t? Ask {manager.name} to update the Slack app
            </button>
          )}
        </div>
      ))}
      {rules && rules.length > 0 && (
        <ul className="slack-rules" aria-label="Where agents post without asking, or never post">
          {rules.map((r) => (
            <li key={`${r.team}/${r.target}/${r.voice}`} className="slack-rule">
              <span className="slack-rule-where">
                {r.targetName}
                <span className="small muted">
                  {" "}
                  · {workspaces.find((w) => w.team === r.team)?.name ?? r.team} · {r.voice === "agent" ? "as the agent" : "as you"}
                </span>
              </span>
              <select
                aria-label={`Posting to ${r.targetName}`}
                value={r.rule}
                onChange={(e) => void keep(r, e.target.value as SendRuleKind)}
              >
                <option value="ask">Ask me</option>
                <option value="send">Don’t ask</option>
                <option value="never">Never post</option>
              </select>
            </li>
          ))}
        </ul>
      )}
      {problem && (
        <span className="state-blocked small" role="alert">
          {problem}
        </span>
      )}
    </section>
  );
}

/** The words Desk's agent is asked to let Slack's app send with. */
export const updateRequest = (workspace: string) =>
  `Update my Slack app in ${workspace} so Desk can post for me there: add the chat:write and im:write user scopes to its manifest in my browser, then I’ll approve it again in Connections.`;

/** The words an agent is asked to set its own Slack bot up with. */
export const botRequest = "Set up your own Slack bot so you can post in Slack as yourself: make the Slack app with slack.app_scaffold, walk me through installing it in my browser, then connect it with slack.connect.";

/** Each agent's own Slack bot, which posts as the agent: shared by
 *  everyone the agent works for, unlike their own sign-ins. */
export function SlackBots({ api, ask }: { api: SlackApi; ask: (id: string, text: string) => boolean }) {
  const [bots, setBots] = useState<AgentBot[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(async () => {
    setProblem(null);
    try {
      setBots((await api.bots()).agents);
    } catch (e) {
      if (e instanceof HubError && e.status === 404) setBots([]);
      else setProblem(`Desk couldn’t read the agents’ Slack bots. ${plainError(e)}`);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  if (problem)
    return (
      <div className="slack-reading" role="alert">
        <span className="state-blocked small">{problem}</span>{" "}
        <button type="button" className="btn btn-sm" onClick={() => void load()}>
          Try again
        </button>
      </div>
    );
  if (!bots || bots.length === 0) return null;
  return (
    <section className="slack-reading" aria-label="Agents’ Slack bots">
      <h3 className="slack-reading-title">Agents’ Slack bots</h3>
      <p className="small muted">An agent’s own bot posts as the agent, never as you.</p>
      {bots.map((b) => (
        <AgentBotRow key={b.agent} bot={b} ask={ask} />
      ))}
    </section>
  );
}

/** What an agent's bot is connected to, in words. */
export const botState = (b: AgentBot): string => {
  const on = b.workspaces.filter((w) => w.connected);
  if (on.length > 0) return `Connected · ${on.map((w) => (w.bot_name ? `${w.bot_name} in ${w.workspace_id}` : w.workspace_id)).join(", ")}`;
  const off = b.workspaces.find((w) => w.reason);
  if (off) return `Not connected · ${off.reason}`;
  return b.pasted ? "Connected · with the bot token kept for it" : "No Slack bot yet";
};

function AgentBotRow({ bot: b, ask }: { bot: AgentBot; ask: (id: string, text: string) => boolean }) {
  const [asked, setAsked] = useState<string | null>(null);
  const connected = b.workspaces.some((w) => w.connected) || (b.pasted && b.workspaces.length === 0);
  return (
    <div className="slack-workspace slack-bot" role="group" aria-label={`${b.name}’s Slack bot`}>
      <span className="slack-bot-head">
        <b>{b.name}</b>
        <span className={connected ? "small state-done" : "small muted"}>{botState(b)}</span>
        {!connected && (
          <button
            type="button"
            className="btn btn-sm btn-signal-outline"
            onClick={() => setAsked(ask(b.agent, botRequest) ? null : `${b.name} isn’t on this computer to ask.`)}
          >
            Ask {b.name} to set it up
          </button>
        )}
      </span>
      {asked && (
        <span className="state-blocked small" role="alert">
          {asked}
        </span>
      )}
    </div>
  );
}
