import { useCallback, useEffect, useState } from "react";
import { useChat } from "../chat/store";
import { ago } from "../crew/files";
import { HubError } from "../hub/client";
import {
  approvalLine,
  another,
  appOf,
  appWords,
  checkTheWorkspace,
  connectionsOf,
  forWhom,
  names,
  SET_UP_BY_AGENT,
  setUpAgainRequest,
  setUpRequest,
  statusLine,
  type AppKeys,
  type At,
  type Connection,
  type ConnectionsApi,
  type Connector,
} from "../hub/connections";
import { useOverview } from "../overview/store";
import { openUrl } from "../platform";
import { useUi } from "../shell/ui";
import "../styles/connections.css";
import { askAgent, askDeskTo } from "../ui/askDesk";
import { ApproveAgain } from "../connections/ApproveAgain";
import { AppForm, message, SAVED_WHERE, sentence, useFlow, useHold, useSetUpAgent, WaitingFor } from "../connections/flow";
import { slackOf, type SlackApi } from "../hub/slack";
import { BankSkills } from "./BankSkills";
import { CopyOffers } from "./CopyOffers";
import { SlackReading } from "./SlackReading";
import { SlackBots } from "./SlackSending";


/** What a name the person gives a connection of `c` clashes with: another
 *  of its connections by that name (`but` aside), or none. */
export const nameTaken = (c: Connector, name: string, but?: string): string | null => {
  const n = name.trim().toLowerCase();
  if (!n) return null;
  const same = c.connections.find((x) => x.id !== but && x.name.trim().toLowerCase() === n);
  return same ? `${c.name} has a connection called ${same.name} already. Give this one another name.` : null;
};

/** How far the hub's clock may be behind Desk's. */
const CLOCK_SKEW_MS = 60_000;

/** The connection a sign-in made `x` again as, in `now`: new since
 *  `before`, kept where `x` is, made since the sign-in began, and of the
 *  account it signed in as where that was said. */
export const madeAgain = (
  now: Connector | undefined,
  before: ReadonlySet<string>,
  x: Connection,
  signedIn: { account?: string; since: number },
): Connection | undefined => {
  const account = signedIn.account?.trim().toLowerCase();
  return (now?.connections ?? [])
    .filter((k) => !before.has(k.id) && k.level === x.level && k.agent === x.agent)
    .filter((k) => !k.connectedAt || Date.parse(k.connectedAt) >= signedIn.since - CLOCK_SKEW_MS)
    .filter((k) => !account || k.account?.trim().toLowerCase() === account)
    .sort((a, b) => Date.parse(b.connectedAt ?? "") - Date.parse(a.connectedAt ?? ""))[0];
};

/** What moving agents off a connection left. */
export type Moved = { problem: null } | { problem: string; fresh: Connection | null };

/** Each agent that picked `x` by name picks `fresh` in its place (taking
 *  changes as before, its default still), read again until none is left
 *  to move; then `x` goes. */
export const moveOver = async (api: ConnectionsApi, c: Connector, x: Connection, fresh: Connection): Promise<Moved> => {
  for (let pass = 0; pass < 3; pass++) {
    let users: Connection["usedBy"];
    try {
      const now = (await api.list()).connectors.find((k) => k.id === c.id);
      // Who uses it now, not when the page was read.
      users = now?.connections.find((k) => k.id === x.id)?.usedBy ?? [];
    } catch {
      return { problem: `Desk couldn’t read who uses ${x.name} just now, so it is kept for now.`, fresh };
    }
    let moved = 0;
    const stuck: string[] = [];
    for (const u of users) {
      try {
        const s = (await api.picks(u.agent)).find((v) => v.id === c.id);
        // One that follows whom a connection is for reaches the new one already.
        if (!s?.chosen) continue;
        const picked = s.connections.filter((p) => p.picked);
        if (!picked.some((p) => p.id === x.id)) continue;
        const swap = (id: string) => (id === x.id ? fresh.id : id);
        const def = picked.find((p) => p.default)?.id ?? null;
        const seen = new Set<string>();
        await api.setPicks(u.agent, {
          service: c.id,
          connections: picked
            .map((p) => ({ id: swap(p.id), write: p.write }))
            .filter((p) => !seen.has(p.id) && !!seen.add(p.id)),
          default: def && swap(def),
        });
        moved += 1;
      } catch {
        stuck.push(u.name);
      }
    }
    if (stuck.length > 0) return { problem: `Signed in again, but Desk couldn’t move ${names(stuck)} over to it yet, so the old ${x.name} is kept too.`, fresh };
    if (moved === 0) break;
  }
  try {
    await api.disconnect(c.id, x.id);
  } catch (e) {
    return { problem: `Signed in again, but Desk couldn’t remove the old ${x.name}: ${sentence(message(e))}`, fresh };
  }
  return { problem: null };
};

/** After a sign-in made `x` again as a new connection: the new one takes
 *  its place for its agents, then `x` goes. */
export const carryOver = async (
  api: ConnectionsApi,
  c: Connector,
  x: Connection,
  signedIn: { account?: string; since: number },
): Promise<Moved> => {
  const before = new Set(c.connections.map((k) => k.id));
  let fresh: Connection | undefined;
  try {
    fresh = madeAgain((await api.list()).connectors.find((k) => k.id === c.id), before, x, signedIn);
  } catch {
    // Said below.
  }
  if (!fresh) return { problem: `Desk couldn’t find the new sign-in, so ${x.name} is kept as it was. Reconnect it again in a moment.`, fresh: null };
  return moveOver(api, c, x, fresh);
};

/** The local hub's Connections, asked as the person. */
const localApi = (): ConnectionsApi | null => {
  const hub = useChat.getState().hubs.find((h) => h.local);
  return hub ? connectionsOf(hub) : null;
};

/** Asks agent `id` to do `text` in its DM, which Settings closes to show;
 *  whether it could be asked. */
const askClosing = (id: string, text: string): boolean => {
  const asked = askAgent(id, text);
  if (asked) useUi.getState().closeSettings();
  return asked;
};

/** What agents read of the person's Slack on the local hub. */
const localSlack = (): SlackApi | null => {
  const hub = useChat.getState().hubs.find((h) => h.local);
  return hub ? slackOf(hub) : null;
};

/** The agents on this computer, for "Just one agent". */
const useLocalAgents = (): { id: string; name: string }[] => {
  const hub = useChat((s) => s.hubs.find((h) => h.local));
  const roster = useChat((s) => s.roster);
  return hub ? roster.filter((a) => a.hubId === hub.id).map((a) => ({ id: a.id, name: a.name })) : [];
};

/** Asks Desk's agent to set `c` up (or one the person names), in its
 *  chat. */
const askDesk = (c: Connector | null): boolean => {
  const asked = askDeskTo(
    c ? setUpRequest(c, "all") : "I’d like to connect a service for my agents. Ask me which one, then set it up in your browser.",
  );
  if (asked) useUi.getState().closeSettings();
  return asked;
};

/** Settings → Connections: the services agents on this computer work in.
 *  A service holds several connections, each named, kept for all the
 *  person's agents or just one; each agent uses the ones picked for it. */
export function Connections({
  api: given,
  slack: givenSlack,
  ask = askDesk,
}: {
  api?: ConnectionsApi;
  slack?: SlackApi;
  /** Hands setting a service up to Desk's agent; false when there's none. */
  ask?: (c: Connector | null) => boolean;
} = {}) {
  const [api] = useState<ConnectionsApi | null>(() => given ?? localApi());
  const [slack] = useState<SlackApi | null>(() => givenSlack ?? localSlack());
  const [list, setList] = useState<Connector[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [unsupported, setUnsupported] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const canAsk = useOverview((s) => !!s.manager?.agentId) || given !== undefined;

  const load = useCallback(async () => {
    if (!api) return;
    setProblem(null);
    try {
      setList((await api.list()).connectors);
    } catch (e) {
      if (e instanceof HubError && e.status === 404) setUnsupported(true);
      else setProblem("Desk couldn’t read your connections just now.");
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  const askFor = (c: Connector | null) => {
    if (!ask(c)) setNotice("Desk’s agent isn’t on this computer to ask. Connect it yourself below.");
  };

  return (
    <section className="settings-pane providers-pane connections-pane" aria-label="Connections">
      <header className="conn-header">
        <div>
          <h1 className="display-lg">Connections</h1>
          <p className="muted">
            The services your agents on this computer work in. A service can have several connections — two Jira sites, work and personal
            email — each with its own name. Each agent uses only the ones you pick for it.
          </p>
        </div>
        {canAsk && (
          <button type="button" className="btn" onClick={() => askFor(null)}>
            Ask an agent to set one up
          </button>
        )}
      </header>

      {!api || unsupported ? (
        <div className="setting-card">
          <span className="card-text">
            <span className="muted">This version of Desk doesn’t offer connections yet. Update Desk to connect services.</span>
          </span>
        </div>
      ) : null}

      {problem && (
        <div className="setting-card">
          <span className="card-text">
            <span className="state-blocked" role="alert">
              {problem}
            </span>
          </span>
          <button type="button" className="btn" onClick={() => void load()}>
            Try again
          </button>
        </div>
      )}

      {notice && (
        <div className="setting-card">
          <span className="card-text">
            <span className="state-blocked" role="status">
              {notice}
            </span>
          </span>
          <button type="button" className="btn btn-ghost" onClick={() => setNotice(null)}>
            OK
          </button>
        </div>
      )}

      {api && list && list.length > 0 && <CopyOffers local={list} reload={load} />}

      {api && list && list.length > 0 && (
        <div className="conn-services" role="list" aria-label="Services">
          {list.map((c, i) => (
            <ServiceCard
              key={c.id}
              api={api}
              connector={c}
              slack={c.id === "slack" ? slack : null}
              open={i === list.findIndex((x) => x.connections.length >= 2)}
              reload={load}
              onNotice={setNotice}
              onAsk={canAsk ? () => askFor(c) : undefined}
            />
          ))}
        </div>
      )}

      {api && list === null && !problem && !unsupported && <p className="small faint">Looking…</p>}
    </section>
  );
}

/** One service: its connections, open, or what they are, closed. */
function ServiceCard({
  api,
  connector: c,
  slack,
  open: startOpen,
  reload,
  onNotice,
  onAsk,
}: {
  api: ConnectionsApi;
  connector: Connector;
  /** What agents read of Slack, under its workspaces. */
  slack: SlackApi | null;
  /** Open at first: the first service of several connections. */
  open: boolean;
  reload: () => Promise<void>;
  onNotice: (n: string | null) => void;
  onAsk?: () => void;
}) {
  const count = c.connections.length;
  const [open, setOpen] = useState(startOpen);
  const [adding, setAdding] = useState(false);
  const trouble = c.connections.filter((x) => x.status !== "connected");
  const using = c.usedBy.length;
  const agents = using === 1 ? "1 agent uses it" : `${using} agents use ${count >= 2 ? "them" : "it"}`;

  const summary = (() => {
    if (count === 0) return <span className="faint">Not connected</span>;
    if (open) return <span>{`${count === 1 ? "1 connection" : `${count} connections`}${using ? ` · ${agents}` : ""}`}</span>;
    return (
      <span>
        {c.connections.map((x, i) => (
          <span key={x.id}>
            {i > 0 && " · "}
            {x.name}
            {x.status !== "connected" ? (
              <span className="state-blocked"> ({x.status === "failing" ? "not answering" : statusLine(x, !!c.renewal).toLowerCase()})</span>
            ) : (
              x.approval?.due && <span className="state-blocked"> ({approvalLine(x.approval).toLowerCase()})</span>
            )}
          </span>
        ))}
        {using > 0 && ` · ${agents}`}
      </span>
    );
  })();

  return (
    <section className={`conn-service ${open ? "conn-service-open" : ""}`} role="listitem" aria-label={c.name}>
      <div className="conn-head">
        <span className={`conn-dot ${trouble.length ? "conn-dot-blocked" : count ? "conn-dot-on" : ""}`} aria-hidden="true" />
        <b className="conn-service-name">{c.name}</b>
        <span className="conn-summary small">{summary}</span>
        <span className="conn-head-actions">
          {count === 0 ? (
            <>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setOpen(true);
                  setAdding(true);
                }}
              >
                Connect
              </button>
              {onAsk && SET_UP_BY_AGENT.has(c.id) && (
                <button type="button" className="btn btn-sm btn-signal" onClick={onAsk}>
                  Have Desk set it up
                </button>
              )}
            </>
          ) : open ? (
            <>
              {c.several && !adding && (
                <button type="button" className="btn btn-sm btn-signal-outline" onClick={() => setAdding(true)}>
                  + Add {another(c)}
                </button>
              )}
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                aria-expanded
                onClick={() => {
                  setOpen(false);
                  setAdding(false);
                }}
              >
                Close
              </button>
            </>
          ) : (
            <button type="button" className="btn btn-sm" aria-expanded={false} onClick={() => setOpen(true)}>
              Manage
            </button>
          )}
        </span>
      </div>
      {open && (
        <div className="conn-body">
          {count === 0 && <p className="small muted">{c.about}</p>}
          {count > 0 && (
            <div className="conn-grid">
              {c.connections.map((x) => (
                <ConnectionCard key={x.id} api={api} connector={c} connection={x} reload={reload} onNotice={onNotice} />
              ))}
            </div>
          )}
          {c.id === "bank" && <BankSkills />}
          {slack && count > 0 && <SlackReading api={slack} signedIn={count} sending={{ connections: { api, connector: c }, ask: askClosing }} />}
          {slack && <SlackBots api={slack} ask={askClosing} />}
          {adding && (
            <AddConnection
              api={api}
              connector={c}
              first={count === 0}
              onAppKept={reload}
              onDone={async () => {
                setAdding(false);
                await reload();
              }}
              onCancel={() => {
                setAdding(false);
                if (count === 0) setOpen(false);
              }}
            />
          )}
        </div>
      )}
    </section>
  );
}

/** A new connection: its name, whom it is for, then its sign-in or keys. */
function AddConnection({
  api,
  connector: c,
  first,
  onAppKept,
  onDone,
  onCancel,
}: {
  api: ConnectionsApi;
  connector: Connector;
  first: boolean;
  onAppKept: () => void | Promise<void>;
  onDone: () => void | Promise<void>;
  onCancel: () => void;
}) {
  const agents = useLocalAgents();
  const [name, setName] = useState("");
  const [whom, setWhom] = useState<string>("all");
  /** Its sign-in is on its way, with the name and whom it is for. */
  const [held, setHeld] = useState(false);
  const at: At = whom === "all" ? { level: "all" } : { level: "agent", agent: whom };
  const title = first ? `Connect ${c.name}` : `Add ${another(c)}`;
  const clash = c.several ? nameTaken(c, name) : null;
  return (
    <div className="conn-card conn-add" role="group" aria-label={title}>
      <b>{title}</b>
      <div className="conn-add-row">
        {c.several && (
          <label className="field-stack">
            <span className="field-label">Name</span>
            <input
              type="text"
              autoComplete="off"
              spellCheck={false}
              data-autofocus
              maxLength={80}
              disabled={held}
              placeholder={c.nameHint || c.name}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
        )}
        <label className="field-stack">
          <span className="field-label">For</span>
          <select className="ability-select" disabled={held} value={whom} onChange={(e) => setWhom(e.target.value)}>
            <option value="all">All my agents</option>
            {agents.map((a) => (
              <option key={a.id} value={a.id}>
                Just {a.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      {clash && (
        <p className="small state-blocked" role="alert">
          {clash}
        </p>
      )}
      <Connect
        api={api}
        connector={c}
        at={at}
        name={name}
        label={`Connect ${c.name}`}
        blocked={!!clash}
        onAppKept={onAppKept}
        onDone={() => onDone()}
        onCancel={onCancel}
        onHold={setHeld}
        open
      />
    </div>
  );
}

/** One connection: its name and site, whose account, for whom and who uses
 *  it, and Test, Rename, Reconnect, Disconnect. */
function ConnectionCard({
  api,
  connector: c,
  connection: x,
  reload,
  onNotice,
}: {
  api: ConnectionsApi;
  connector: Connector;
  connection: Connection;
  reload: () => Promise<void>;
  onNotice: (n: string | null) => void;
}) {
  const [busy, setBusy] = useState<null | "test" | "disconnect" | "rename" | "move">(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  /** Its approval is being renewed at the service: a bank's. */
  const [renewing, setRenewing] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  /** When the reconnect began: its sign-in's connection is newer. */
  const [since, setSince] = useState(0);
  /** The new sign-in its agents weren't all moved over to yet. */
  const [moving, setMoving] = useState<Connection | null>(null);
  const losing = x.usedBy.map((u) => u.name);

  const run = async (kind: "test" | "disconnect" | "rename" | "move", work: () => Promise<unknown>): Promise<boolean> => {
    setBusy(kind);
    setProblem(null);
    try {
      await work();
      await reload();
      return true;
    } catch (e) {
      setProblem(message(e));
      return false;
    } finally {
      setBusy(null);
    }
  };

  const at: At = x.level === "all" ? { level: "all" } : { level: "agent", agent: x.agent ?? "" };
  const clash = renaming !== null ? nameTaken(c, renaming, x.id) : null;

  const renewal = c.renewal;
  if (renewing && renewal) {
    const renew = () =>
      void run("test", async () => {
        const got = await api.renew(c.id, x.id);
        if (got.status !== "connected") throw new Error(sentence(got.detail ?? `${renewal.service} still says ${x.name} isn’t approved`));
      }).then((done) => done && setRenewing(false));
    return (
      <div className="conn-card" aria-label={`Reconnect ${x.name}`}>
        <b>Reconnect {x.name}</b>
        <p className="small">{renewal.about}</p>
        {problem && (
          <p className="small state-blocked" role="alert">
            {problem}
          </p>
        )}
        <div className="prov-actions conn-actions">
          <button type="button" className="btn btn-sm" onClick={() => openUrl(renewal.page)}>
            {renewal.open}
          </button>
          <button type="button" className="btn btn-sm btn-signal" disabled={busy !== null} onClick={renew}>
            {busy === "test" ? "Checking…" : renewal.done}
          </button>
          <button type="button" className="btn btn-sm btn-ghost" disabled={busy !== null} onClick={() => (setProblem(null), setRenewing(false))}>
            Cancel
          </button>
        </div>
      </div>
    );
  }

  // On an app of its own, it is approved again on the one it keeps, in
  // place: no app is asked for, and its agents keep it.
  if (reconnecting && c.appPerConnection) {
    return (
      <div className="conn-card" aria-label={`Reconnect ${x.name}`}>
        <b>Reconnect {x.name}</b>
        <ApproveAgain
          api={api}
          connector={c}
          connection={x}
          onDone={async () => {
            setReconnecting(false);
            await reload();
          }}
          onAsk={(agent) => askAgent(agent.id, setUpAgainRequest(c, x, agent.id))}
          onCancel={() => setReconnecting(false)}
        />
      </div>
    );
  }

  if (reconnecting) {
    return (
      <div className="conn-card">
        <b>Reconnect {x.name}</b>
        <Connect
          api={api}
          connector={c}
          at={at}
          name={x.name}
          reconnect={c.fields.length > 0 ? x.id : undefined}
          label={`Reconnect ${x.name}`}
          onDone={async (inPlace, account) => {
            // New keys keep the connection as it is; a sign-in makes a new
            // one, which takes the old one's place for its agents.
            const left: Moved = inPlace ? { problem: null } : await carryOver(api, c, x, { account, since });
            setProblem(left.problem);
            setMoving(left.problem ? left.fresh : null);
            setReconnecting(false);
            await reload();
          }}
          onAppKept={reload}
          onCancel={() => setReconnecting(false)}
          open
        />
      </div>
    );
  }

  const ok = x.status === "connected";
  return (
    <div className={`conn-card ${ok ? "" : "conn-card-trouble"}`} aria-label={x.name}>
      <div className="conn-card-head">
        {renaming !== null ? (
          <form
            className="conn-rename"
            onSubmit={(e) => {
              e.preventDefault();
              if (!renaming.trim() || clash) return;
              void run("rename", () => api.rename(c.id, x.id, renaming.trim())).then((done) => done && setRenaming(null));
            }}
          >
            <input
              type="text"
              aria-label={`New name for ${x.name}`}
              data-autofocus
              maxLength={80}
              value={renaming}
              onChange={(e) => setRenaming(e.target.value)}
            />
            <button type="submit" className="btn btn-sm btn-signal" disabled={busy !== null || !renaming.trim() || !!clash}>
              {busy === "rename" ? "Saving…" : "Save"}
            </button>
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => setRenaming(null)}>
              Cancel
            </button>
          </form>
        ) : (
          <>
            <b>{x.name}</b>
            {x.site && <span className="mono conn-site">{x.site.replace(/^https?:\/\//, "")}</span>}
          </>
        )}
        <span className={`conn-status small ${ok ? "state-on" : "state-blocked"}`}>{statusLine(x, !!c.renewal)}</span>
      </div>
      {clash && (
        <p className="small state-blocked" role="alert">
          {clash}
        </p>
      )}
      <dl className="conn-facts">
        <div>
          <dt>Account</dt>
          <dd>{x.account ?? "—"}</dd>
        </div>
        <div>
          <dt>For</dt>
          <dd>{forWhom(x)}</dd>
        </div>
        <div>
          <dt>Used by</dt>
          <dd>{losing.length ? names(losing) : "No agent yet"}</dd>
        </div>
        {renewal && x.approval && (
          <div>
            <dt>{renewal.label}</dt>
            <dd className={x.approval.due ? "state-blocked" : undefined}>{approvalLine(x.approval)}</dd>
          </div>
        )}
      </dl>
      {!ok && (
        <p className="small state-blocked conn-fix" role="status">
          {sentence(x.detail ?? (x.status === "failing" ? `${c.name} isn’t answering` : `${c.name} no longer takes this key`))}
          {x.status === "failing" ? (
            <> Test it again in a moment, or reconnect it.</>
          ) : x.approveAgain ? null : (
            <> Reconnect it to carry on.</>
          )}
        </p>
      )}
      {x.checkedAt && ok && <p className="small faint">Checked {ago(x.checkedAt)}</p>}
      {x.approveAgain && (
        <ApproveAgain
          api={api}
          connector={c}
          connection={x}
          onDone={reload}
          onAsk={(agent) => askAgent(agent.id, setUpAgainRequest(c, x, agent.id))}
        />
      )}
      {problem && (
        <p className="small state-blocked" role="alert">
          {problem}
          {moving && (
            <>
              {" "}
              <button
                type="button"
                className="link small"
                disabled={busy !== null}
                onClick={() =>
                  void run("move", async () => {
                    const left = await moveOver(api, c, x, moving);
                    if (left.problem) {
                      setMoving(left.fresh);
                      throw new Error(left.problem);
                    }
                    setMoving(null);
                  })
                }
              >
                {busy === "move" ? "Moving…" : "Finish moving to the new sign-in"}
              </button>
            </>
          )}
        </p>
      )}
      {confirming ? (
        <div className="prov-actions">
          <span className="small">{losing.length > 0 ? `${names(losing)} will lose ${x.name}.` : `Disconnect ${x.name}?`}</span>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => setConfirming(false)}>
            Keep
          </button>
          <button
            type="button"
            className="btn btn-sm btn-danger"
            disabled={busy !== null}
            onClick={() =>
              void run("disconnect", async () => {
                const left = await api.disconnect(c.id, x.id);
                onNotice(left.note);
              }).then(() => setConfirming(false))
            }
          >
            {busy === "disconnect" ? "Disconnecting…" : "Disconnect"}
          </button>
        </div>
      ) : (
        <div className="prov-actions conn-actions">
          <button type="button" className="btn btn-sm" disabled={busy !== null} onClick={() => void run("test", () => api.test(c.id, x.id))}>
            {busy === "test" ? "Testing…" : "Test"}
          </button>
          {c.several && (
            <button type="button" className="btn btn-sm" disabled={busy !== null} onClick={() => setRenaming(x.name)}>
              Rename
            </button>
          )}
          <button
            type="button"
            className={`btn btn-sm ${ok && !x.approval?.due ? "" : "btn-signal"}`}
            disabled={busy !== null}
            onClick={() => (renewal ? setRenewing(true) : (setSince(Date.now()), setReconnecting(true)))}
          >
            Reconnect
          </button>
          <button type="button" className="btn btn-sm btn-ghost conn-disconnect" disabled={busy !== null} onClick={() => setConfirming(true)}>
            Disconnect
          </button>
        </div>
      )}
    </div>
  );
}

/** Connecting `connector` at `at`: its sign-in, or its fields. */
export function Connect({
  api,
  connector: c,
  at,
  name,
  reconnect,
  label,
  onDone,
  onCancel,
  onAppKept,
  onHold,
  open: startOpen = false,
  title,
  blocked = false,
}: {
  api: ConnectionsApi;
  connector: Connector;
  at: At;
  /** The name the person gave the new connection. */
  name?: string;
  /** The connection whose keys these replace. */
  reconnect?: string;
  label: string;
  onDone: (inPlace?: boolean, account?: string) => void | Promise<void>;
  onCancel?: () => void;
  /** Told when the person's own app was kept, so the list reads it again. */
  onAppKept?: () => void | Promise<void>;
  /** Told while a sign-in is on its way. */
  onHold?: (held: boolean) => void;
  /** Show the form at once, rather than behind the button. */
  open?: boolean;
  title?: string;
  /** It can't go ahead yet (its name is taken): said beside it. */
  blocked?: boolean;
}) {
  const [form, setForm] = useState(startOpen && c.signIn === "fields");
  const [problem, setProblem] = useState<string | null>(null);

  if (c.signIn === "app") {
    return (
      <AppSignIn
        api={api}
        connector={c}
        at={at}
        name={name}
        blocked={blocked}
        onDone={(account) => onDone(false, account)}
        onAppKept={onAppKept}
        onCancel={onCancel}
        onHold={onHold}
      />
    );
  }
  if (c.signIn === "github" && !form) {
    return (
      <div className="connect-form">
        {problem && (
          <p className="small state-blocked" role="alert">
            {problem}
          </p>
        )}
        {c.signInReady ? (
          <DeviceSignIn
            api={api}
            connector={c}
            at={at}
            name={name}
            blocked={blocked}
            onDone={(account) => onDone(false, account)}
            onProblem={setProblem}
            onToken={() => setForm(true)}
            onCancel={onCancel}
            onHold={onHold}
          />
        ) : (
          <div className="connect-actions">
            {onCancel && (
              <button type="button" className="btn btn-ghost" onClick={onCancel}>
                Cancel
              </button>
            )}
            <button type="button" className="btn btn-signal" onClick={() => setForm(true)}>
              {label}
            </button>
          </div>
        )}
      </div>
    );
  }
  if (!form) {
    return (
      <div className="connect-actions">
        <button type="button" className="btn btn-signal" onClick={() => setForm(true)}>
          {label}
        </button>
      </div>
    );
  }
  return (
    <FieldsForm
      api={api}
      connector={c}
      at={at}
      name={name}
      reconnect={reconnect}
      title={title}
      blocked={blocked}
      onDone={onDone}
      onCancel={() => {
        setForm(false);
        onCancel?.();
      }}
    />
  );
}

/** The connector's fields, tested by the hub before anything is kept. */
export function FieldsForm({
  api,
  connector: c,
  at,
  name,
  reconnect,
  title,
  blocked = false,
  onDone,
  onCancel,
}: {
  api: ConnectionsApi;
  connector: Connector;
  at: At;
  name?: string;
  reconnect?: string;
  blocked?: boolean;
  title?: string;
  /** Told whether the keys went to the connection being reconnected. */
  onDone: (inPlace?: boolean, account?: string) => void | Promise<void>;
  onCancel?: () => void;
}) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const ready = c.fields.filter((f) => f.required).every((f) => values[f.name]?.trim());

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready || busy || blocked) return;
    setBusy(true);
    setProblem(null);
    try {
      const fields = Object.fromEntries(
        Object.entries(values)
          .map(([k, v]) => [k, v.trim()])
          .filter(([, v]) => v),
      );
      if (reconnect) await api.reconnect(c.id, reconnect, fields);
      else await api.connect(c.id, at, fields, name?.trim() || undefined);
      await onDone(!!reconnect);
    } catch (err) {
      setProblem(message(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="connect-form" onSubmit={submit} aria-label={title ?? `Connect ${c.name}`}>
      {title && <b>{title}</b>}
      {c.fields.map((f, i) => (
        <label key={f.name} className="field-stack">
          <span className="field-label">
            {f.label}
            {!f.required && <span className="faint"> (optional)</span>}
          </span>
          <input
            type={f.secret ? "password" : "text"}
            autoComplete="off"
            spellCheck={false}
            data-autofocus={i === 0 ? true : undefined}
            placeholder={f.placeholder}
            value={values[f.name] ?? ""}
            onChange={(e) => setValues((v) => ({ ...v, [f.name]: e.target.value }))}
          />
        </label>
      ))}
      {problem && (
        <p className="small state-blocked" role="alert">
          {problem}
        </p>
      )}
      <div className="connect-actions">
        <span className="small faint conn-where">{SAVED_WHERE}</span>
        {onCancel && (
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={onCancel}>
            Cancel
          </button>
        )}
        <button type="submit" className="btn btn-signal" disabled={busy || !ready || blocked}>
          {busy ? "Testing…" : "Save and connect"}
        </button>
      </div>
    </form>
  );
}

/** GitHub's device sign-in: a code to type at github.com, no secret here. */
function DeviceSignIn({
  api,
  connector: c,
  at,
  name,
  blocked = false,
  onDone,
  onProblem,
  onToken,
  onCancel,
  onHold,
}: {
  api: ConnectionsApi;
  connector: Connector;
  at: At;
  name?: string;
  blocked?: boolean;
  onDone: (account?: string) => void | Promise<void>;
  onProblem: (p: string | null) => void;
  onToken: () => void;
  onCancel?: () => void;
  onHold?: (held: boolean) => void;
}) {
  const { started, watch, said, setSaid, cancel } = useFlow(api, onDone);
  const [busy, setBusy] = useState(false);
  useHold(busy || !!started, onHold);

  const begin = async () => {
    setBusy(true);
    setSaid(null);
    onProblem(null);
    try {
      await watch(api.start(c.id, at, name?.trim() || undefined));
    } catch (e) {
      onProblem(message(e));
    } finally {
      setBusy(false);
    }
  };

  if (started) {
    return (
      <div className="conn-flow" role="status">
        <p className="small">
          Type this code at <span className="mono">{started.verificationUri?.replace(/^https?:\/\//, "")}</span>, then come back.
        </p>
        <p className="conn-code mono">{started.userCode}</p>
        <div className="connect-actions">
          <span className="small faint">Waiting for GitHub…</span>
          <button type="button" className="btn btn-ghost" onClick={() => void cancel()}>
            Cancel
          </button>
          {started.verificationUri && (
            <button type="button" className="btn" onClick={() => openUrl(started.verificationUri!)}>
              Open GitHub
            </button>
          )}
        </div>
      </div>
    );
  }
  return (
    <>
      {said && (
        <p className="small state-blocked" role="status">
          {said}
        </p>
      )}
      <div className="connect-actions">
        <button type="button" className="link small" disabled={busy} onClick={onToken}>
          Use a token instead
        </button>
        {onCancel && (
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={onCancel}>
            Cancel
          </button>
        )}
        <button type="button" className="btn btn-signal" disabled={busy || blocked} onClick={() => void begin()}>
          {busy ? "Starting…" : "Sign in with GitHub"}
        </button>
      </div>
    </>
  );
}

/** A sign-in on the person's own app at the service (Google, FreeAgent):
 *  the app first, once (made by the agent, or kept from the person), then
 *  the browser. Where each connection has an app of its own (Slack's, one a
 *  workspace), it is asked for every time and goes with the sign-in. */
export function AppSignIn({
  api,
  connector: c,
  at,
  name,
  blocked = false,
  onDone,
  onAppKept,
  onCancel,
  onHold,
}: {
  api: ConnectionsApi;
  connector: Connector;
  at: At;
  name?: string;
  blocked?: boolean;
  onDone: (account?: string) => void | Promise<void>;
  onAppKept?: () => void | Promise<void>;
  onCancel?: () => void;
  onHold?: (held: boolean) => void;
}) {
  const agent = useSetUpAgent();
  const agents = useLocalAgents();
  const [kept, setKept] = useState(false);
  const [own, setOwn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const { started, watch, said, setSaid, cancel } = useFlow(api, onDone);
  useHold(busy || !!started, onHold);
  const state = kept ? "ready" : appOf(c);
  const words = appWords(c.id);

  const begin = async () => {
    setBusy(true);
    setSaid(null);
    setProblem(null);
    try {
      await watch(api.start(c.id, at, name?.trim() || undefined));
    } catch (e) {
      setProblem(message(e));
    } finally {
      setBusy(false);
    }
  };

  /** Signs in on the app of this connection's own. */
  const beginOn = async (app: AppKeys) => {
    setBusy(true);
    setSaid(null);
    try {
      await watch(api.start(c.id, at, name?.trim() || undefined, app));
    } finally {
      setBusy(false);
    }
  };
  // The name says which workspace the app is for.
  const unnamed = !!c.appPerConnection && !name?.trim();
  const check = checkTheWorkspace(c);
  const note = unnamed ? `Type the ${c.name} workspace’s name above first.` : check;

  const askToSetUp = () => {
    if (!agent) return;
    // A workspace's app is for whom the person chose.
    const chosen = at.level === "agent" ? at.agent : null;
    const whom =
      !c.appPerConnection || chosen === agent.id ? "me" : chosen ? { agent: agents.find((a) => a.id === chosen)?.name ?? chosen } : "all";
    if (askAgent(agent.id, setUpRequest(c, whom, name))) useUi.getState().closeSettings();
    else setProblem(`${agent.name} isn’t on this computer to ask. Use an app you have already.`);
  };

  if (started) return <WaitingFor service={c.name} started={started} note={check} onCancel={() => void cancel()} />;

  if (state !== "ready") {
    if (c.appPerConnection && (own || !agent)) {
      return (
        <>
          {said && (
            <p className="small state-blocked" role="status">
              {said}
            </p>
          )}
          <AppForm api={api} connector={c} keep={beginOn} note={note} blocked={blocked || unnamed} onCancel={agent ? () => setOwn(false) : onCancel} />
        </>
      );
    }
    if (own || !agent) {
      return (
        <AppForm
          api={api}
          connector={c}
          onKept={async () => {
            setKept(true);
            await onAppKept?.();
          }}
          onCancel={agent ? () => setOwn(false) : onCancel}
        />
      );
    }
    return (
      <div className="connect-form">
        <p className="small muted">
          {state === "moved"
            ? `Desk’s address changed. Ask ${agent.name} to update your ${c.name} app.`
            : c.appPerConnection
              ? `Each ${c.name} workspace signs in on an app of its own. ${agent.name} can make it for you.`
              : `${c.name} signs in on an app of your own. ${agent.name} can make it for you.`}
        </p>
        {problem && (
          <p className="small state-blocked" role="alert">
            {problem}
          </p>
        )}
        <div className="connect-actions">
          <button type="button" className="link small" onClick={() => setOwn(true)}>
            I have an app already
          </button>
          {onCancel && (
            <button type="button" className="btn btn-ghost" onClick={onCancel}>
              Cancel
            </button>
          )}
          <button type="button" className="btn btn-signal" onClick={askToSetUp}>
            Ask {agent.name} to set it up
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="connect-form">
      {words.signInNote && <p className="small muted">{words.signInNote}</p>}
      {(problem ?? said) && (
        <p className="small state-blocked" role={problem ? "alert" : "status"}>
          {problem ?? said}
        </p>
      )}
      <div className="connect-actions">
        {onCancel && (
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={onCancel}>
            Cancel
          </button>
        )}
        <button type="button" className="btn btn-signal" disabled={busy || blocked} onClick={() => void begin()}>
          {busy ? "Starting…" : `Sign in with ${c.name}`}
        </button>
      </div>
    </div>
  );
}
