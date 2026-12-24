import { useCallback, useEffect, useState } from "react";
import { HubError } from "../hub/client";
import type { ConnectionsApi, Connector } from "../hub/connections";
import type { SlackApi, SlackChannel, SlackJoined, SlackReading as Reading, SlackWorkspace } from "../hub/slack";
import { SlackSending } from "./SlackSending";
import { SwitchRow } from "../ui/SwitchRow";
import { plainError } from "../ui/plainError";
import "../styles/slack.css";

/** What agents may read in each Slack workspace the person signed in to:
 *  their direct messages, the messages that mention them, and the channels
 *  they choose. Nothing is read until they say; any other channel stays
 *  closed, even one they can see. `signedIn` changes as workspaces are
 *  signed in to or out of. With `sending`, where agents may post for them
 *  follows. */
export function SlackReading({
  api,
  signedIn,
  sending,
}: {
  api: SlackApi;
  signedIn: number;
  sending?: { connections: { api: ConnectionsApi; connector: Connector } | null; ask: (id: string, text: string) => boolean };
}) {
  const [workspaces, setWorkspaces] = useState<SlackWorkspace[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(async () => {
    setProblem(null);
    try {
      setWorkspaces(await api.workspaces());
    } catch (e) {
      // A hub from before Slack reading has nothing to choose.
      if (e instanceof HubError && e.status === 404) setWorkspaces([]);
      else setProblem(`Desk couldn’t read what agents may read in Slack. ${plainError(e)}`);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load, signedIn]);

  if (problem)
    return (
      <div className="slack-reading" role="alert">
        <span className="state-blocked small">{problem}</span>{" "}
        <button type="button" className="btn btn-sm" onClick={() => void load()}>
          Try again
        </button>
      </div>
    );
  if (!workspaces) return <p className="small faint">Looking…</p>;
  if (workspaces.length === 0) return null;
  return (
    <>
      <section className="slack-reading" aria-label="What agents may read in Slack">
        <h3 className="slack-reading-title">What agents may read</h3>
        {workspaces.map((ws) => (
          <WorkspaceReading key={ws.team} api={api} workspace={ws} titled={workspaces.length > 1} />
        ))}
        <p className="small muted">Other channels stay closed to agents, even ones you can see.</p>
      </section>
      {sending && <SlackSending api={api} workspaces={workspaces} connections={sending.connections} onApproved={load} ask={sending.ask} />}
    </>
  );
}

function WorkspaceReading({ api, workspace: ws, titled }: { api: SlackApi; workspace: SlackWorkspace; titled: boolean }) {
  const [reading, setReading] = useState<Reading>(ws.reading);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [choosing, setChoosing] = useState(false);

  const keep = async (next: Reading) => {
    const before = reading;
    setReading(next);
    setSaving(true);
    setProblem(null);
    try {
      setReading(await api.keepReading(ws.team, next));
    } catch (e) {
      setReading(before);
      setProblem(`Desk couldn’t keep that. ${plainError(e)}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="slack-workspace" role="group" aria-label={ws.name}>
      {titled && (
        <b className="slack-workspace-name">
          {ws.name} <span className="small muted">· signed in as {ws.user}</span>
        </b>
      )}
      <SwitchRow
        label="Direct messages to you"
        sub="Only yours, never other people’s"
        on={reading.dms}
        saving={saving}
        onChange={(dms) => void keep({ ...reading, dms })}
      />
      <SwitchRow
        label="Mentions of you"
        sub="In any channel you are in"
        on={reading.mentions}
        saving={saving}
        onChange={(mentions) => void keep({ ...reading, mentions })}
      />
      <div className="ability-row slack-channels">
        <span className="ability-text">
          <b>These channels</b>
          <span className="ability-sub">Everything posted in them</span>
        </span>
        <div className="chip-row" role="list" aria-label={`Channels agents read in ${ws.name}`}>
          {reading.channels.map((c) => (
            <span key={c.id} className="chip slack-chip" role="listitem">
              #{c.name}
              <button
                type="button"
                className="slack-chip-remove"
                aria-label={`Stop reading #${c.name}`}
                disabled={saving}
                onClick={() => void keep({ ...reading, channels: reading.channels.filter((x) => x.id !== c.id) })}
              >
                ×
              </button>
            </span>
          ))}
          {!choosing && (
            <button type="button" className="chip-btn" disabled={saving} onClick={() => setChoosing(true)}>
              + Add channel
            </button>
          )}
        </div>
      </div>
      {choosing && (
        <ChannelPicker
          api={api}
          team={ws.team}
          chosen={reading.channels}
          saving={saving}
          onPick={(c) => void keep({ ...reading, channels: [...reading.channels, c] })}
          onClose={() => setChoosing(false)}
        />
      )}
      {problem && (
        <span className="state-blocked small" role="alert">
          {problem}
        </span>
      )}
    </div>
  );
}

/** The channels the person is in, to choose one from by its name. */
function ChannelPicker({
  api,
  team,
  chosen,
  saving,
  onPick,
  onClose,
}: {
  api: SlackApi;
  team: string;
  chosen: SlackChannel[];
  /** A choice is being kept: the next waits for it. */
  saving: boolean;
  onPick: (c: SlackChannel) => void;
  onClose: () => void;
}) {
  const [joined, setJoined] = useState<SlackJoined[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [problem, setProblem] = useState<string | null>(null);
  const [filter, setFilter] = useState("");

  const more = useCallback(
    async (cursor?: string) => {
      setLoading(true);
      setProblem(null);
      try {
        const page = await api.channels(team, cursor);
        setJoined((was) => [...(cursor ? was : []), ...page.channels]);
        setNext(page.nextCursor);
      } catch (e) {
        setProblem(plainError(e));
      } finally {
        setLoading(false);
      }
    },
    [api, team],
  );

  useEffect(() => {
    void more();
  }, [more]);

  const wanted = filter.trim().replace(/^#/, "").toLowerCase();
  const offered = joined.filter((c) => !chosen.some((x) => x.id === c.id) && c.name.toLowerCase().includes(wanted));

  return (
    <div className="slack-picker">
      <div className="slack-picker-head">
        <input
          type="search"
          aria-label="Find a channel"
          placeholder="Find a channel you’re in"
          value={filter}
          autoFocus
          onChange={(e) => setFilter(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") onClose();
          }}
        />
        <button type="button" className="btn btn-sm btn-ghost" onClick={onClose}>
          Done
        </button>
      </div>
      {problem && (
        <span className="state-blocked small" role="alert">
          Desk couldn’t list your channels. {problem}
        </span>
      )}
      <ul className="slack-picker-list" aria-label="Channels you’re in">
        {offered.map((c) => (
          <li key={c.id}>
            <button type="button" className="slack-picker-item" disabled={saving} onClick={() => onPick({ id: c.id, name: c.name })}>
              #{c.name}
              {c.private && <span className="small faint"> · private</span>}
            </button>
          </li>
        ))}
      </ul>
      {loading && <p className="small faint">Looking…</p>}
      {!loading && offered.length === 0 && !problem && (
        <p className="small muted">{wanted ? `No channel of yours is called “${wanted}”.` : "Every channel you’re in is chosen."}</p>
      )}
      {!loading && next && (
        <button type="button" className="btn btn-sm btn-ghost" onClick={() => void more(next)}>
          More channels
        </button>
      )}
    </div>
  );
}
