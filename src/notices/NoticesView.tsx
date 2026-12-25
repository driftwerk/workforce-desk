import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { openNotice } from "../alarms/open";
import { sentAway, useAlarms } from "../alarms/store";
import { useChat } from "../chat/store";
import { agentKey, hubShown, sender, type Agent, type HubAccount } from "../chat/types";
import { clock, dayClock, dayName } from "../floor/time";
import { HubError } from "../hub/client";
import "../styles/notices.css";
import { openTarget } from "../shell/navigate";
import { requestFocus } from "../shell/focus";
import { useUi } from "../shell/ui";
import { Confirm } from "../ui/Confirm";
import { AgentMark } from "../ui/Mark";
import { plainError } from "../ui/plainError";
import { HISTORY_FEATURE, historyOf, KIND_WORD, kindOf, PAGE_MAX, unseen, type Before, type Condition, type Notice, type NoticePromise, type Show } from "./api";
import { actOn, closeShown, noticeHubs, noticesMoved, useNotices, type Whose } from "./sync";

/** How many of a hub's notifications a page reads at first. */
const PAGE = 50;

const SHOWS: readonly [Show, string][] = [
  ["all", "All"],
  ["unseen", "Unseen"],
  ["important", "Important"],
  ["held", "Held back"],
];

const HELD: Record<NonNullable<Notice["held"]>, string> = { quiet: "Held · quiet hours", muted: "Held · muted", limited: "Held · over the limit" };

/** One chip on a notification's row: what became of it, or that it matters. */
export interface Chip {
  text: string;
  tone: "sig" | "warn" | null;
}

/** How long a notification nobody answered shows as unseen, before it
 *  shows as missed. */
export const MISSED_MS = 24 * 60 * 60_000;

/** What `n`'s row says became of it, as of `now`: whether it matters, why
 *  it was held, and what you did with it where. One nobody answered for a
 *  day was missed, and said to be missed while Desk was closed when it was
 *  sent while Desk was `away`. */
export const chipsOf = (n: Notice, now: number, away: boolean): Chip[] => {
  const acted = n.acted_at ? clock(n.acted_at) : "";
  const done: Chip | null =
    n.state === "opened"
      ? { text: `Opened ${acted}`.trim(), tone: null }
      : n.state === "dismissed"
        ? { text: n.acted_on ? `Dismissed on ${n.acted_on}` : `Dismissed ${acted}`.trim(), tone: null }
        : n.state === "seen"
          ? { text: `Seen ${acted}`.trim(), tone: null }
          : n.held
            ? null
            : now - Date.parse(n.created_at) > MISSED_MS
              ? { text: away ? "Missed · Desk was closed" : "Missed", tone: null }
              : { text: "Unseen", tone: "sig" };
  return [
    ...(kindOf(n) === "reminder" ? [{ text: "Reminder", tone: null }] : []),
    ...(kindOf(n) === "needs_you" ? [{ text: "Needs you", tone: "warn" as const }] : []),
    ...(n.importance === "important" ? [{ text: "Important", tone: "warn" as const }] : []),
    ...(n.held ? [{ text: HELD[n.held], tone: null }] : []),
    ...(done ? [done] : []),
  ];
};

/** What a promise waits on, in words. */
export const waitsOn = ({ prs, ci, ticket, job, check }: Condition): string => {
  const listed = (ns: unknown): string => {
    const all = (Array.isArray(ns) ? ns : []).map((n) => `#${String(n)}`);
    return all.length > 1 ? `${all.slice(0, -1).join(", ")} and ${all.at(-1)}` : (all[0] ?? "");
  };
  if (prs) return `${listed(prs.numbers)} merged in ${String(prs.repo)}`;
  if (ci) return ci.run_id !== undefined ? `CI run ${String(ci.run_id)} in ${String(ci.repo)} finishing` : `CI on ${String(ci.branch)} in ${String(ci.repo)} finishing`;
  if (ticket) return `${String(ticket.id)} reaching ${String(ticket.state)}`;
  if (job) return "the job’s next run finishing";
  if (check) return check.every_minutes ? `a check every ${String(check.every_minutes)} min` : "a check it runs";
  return "something it checks";
};

/** One hub's history as read: its notifications, newest first, whether
 *  it has older ones, and how many of those it holds wait for you. */
interface Read {
  hub: HubAccount;
  notices: Notice[];
  more: boolean;
  unseen: number;
}

/** A notification on its hub. */
interface Row {
  hub: HubAccount;
  notice: Notice;
}

const sentAt = (n: Notice): number => Date.parse(n.created_at);

/** The rows `reads` show, newest first across every hub: only as far back
 *  as every hub that has older ones has been read, so none of those can
 *  belong between them. */
export const merged = (reads: readonly Omit<Read, "unseen">[]): Row[] => {
  const reachedBy = reads.filter((r) => r.more && r.notices.length).map((r) => sentAt(r.notices.at(-1)!));
  const back = reachedBy.length ? Math.max(...reachedBy) : -Infinity;
  return reads
    .flatMap((r) => r.notices.map((notice) => ({ hub: r.hub, notice })))
    .filter((r) => sentAt(r.notice) >= back)
    .sort((a, b) => sentAt(b.notice) - sentAt(a.notice) || b.notice.id.localeCompare(a.notice.id));
};

const before = (n: Notice | undefined): Before | undefined => n && { at: n.created_at, id: n.id };

/** Your history on `hubs` (`whose` only, when named) as `show` asks, read
 *  again each time any of it moves, as deep as it had been read. */
function useHistory(hubs: readonly HubAccount[], show: Show, whose: Whose, moved: number) {
  const [reads, setReads] = useState<Read[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const asked = useRef(0);
  const depth = useRef(new Map<string, number>());
  const scope = useMemo(() => hubs.filter((h) => !whose || h.id === whose.hubId), [hubs, whose]);
  const pageOf = (hub: HubAccount, limit: number, after?: Notice): Promise<Read> =>
    historyOf(hub)
      .page({ show, agent: whose?.agentId, before: before(after), limit })
      .then((p) => ({ hub, notices: p.notices, more: p.notices.length === limit, unseen: p.unseen }));
  const settle = (n: number, asks: Promise<Read>[], keep: (got: Read[]) => Read[]) =>
    void Promise.allSettled(asks).then((got) => {
      if (n !== asked.current) return;
      const read = got.flatMap((g) => (g.status === "fulfilled" ? [g.value] : []));
      const failed = got.find((g) => g.status === "rejected");
      const next = keep(read);
      next.forEach((r) => depth.current.set(r.hub.id, r.notices.length));
      setProblem(failed ? plainError(failed.reason) : null);
      setReads(next);
    });
  const filter = `${show}|${whose?.hubId ?? ""}|${whose?.agentId ?? ""}`;
  const shown = useRef(filter);
  useEffect(() => {
    if (shown.current !== filter) depth.current.clear();
    shown.current = filter;
    const n = ++asked.current;
    settle(
      n,
      scope.map((h) => pageOf(h, Math.min(PAGE_MAX, Math.max(PAGE, depth.current.get(h.id) ?? 0)))),
      (read) => read,
    );
  }, [scope, filter, moved]);
  const older = () => {
    const n = ++asked.current;
    const had = reads ?? [];
    settle(
      n,
      had.filter((r) => r.more).map((r) => pageOf(r.hub, PAGE, r.notices.at(-1)).then((p) => ({ ...p, notices: [...r.notices, ...p.notices] }))),
      (read) => had.map((r) => read.find((x) => x.hub.id === r.hub.id) ?? r),
    );
  };
  return { reads, problem, older, scope };
}

/** What your hubs' agents promised to tell you and still wait on; null
 *  where no hub makes promises. */
function usePromises(hubs: readonly HubAccount[], moved: number) {
  const [promises, setPromises] = useState<{ hub: HubAccount; promise: NoticePromise }[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [cancelled, setCancelled] = useState(0);
  useEffect(() => {
    let live = true;
    void Promise.allSettled(hubs.map((hub) => historyOf(hub).promises().then((ps) => ps && ps.map((promise) => ({ hub, promise }))))).then((got) => {
      if (!live) return;
      const made = got.flatMap((g) => (g.status === "fulfilled" && g.value ? [g.value] : []));
      setPromises(made.length ? made.flat().filter((p) => p.promise.state === "waiting") : null);
    });
    return () => {
      live = false;
    };
  }, [hubs, moved, cancelled]);
  const cancel = (hub: HubAccount, id: string) =>
    void historyOf(hub)
      .cancelPromise(id)
      .then(
        () => (setProblem(null), setCancelled((c) => c + 1)),
        (e: unknown) => setProblem(plainError(e)),
      );
  return { promises, problem, cancel };
}

/** An agent on `hub` as Desk knows it: its key, its name, and whether it
 *  is in your roster to talk to. */
const useAgentNames = (): ((hubId: string, id: string) => { key: string; name: string; known: boolean }) => {
  const roster = useChat((s) => s.roster);
  return (hubId, id) => {
    const agent = roster.find((a) => a.hubId === hubId && a.id === id);
    return agent ? { key: agentKey(agent), name: agent.name, known: true } : { key: `${hubId}/${id}`, name: id, known: false };
  };
};

function Waiting({ hubs, whose, moved }: { hubs: readonly HubAccount[]; whose: Whose; moved: number }) {
  const { promises, problem, cancel } = usePromises(hubs, moved);
  const named = useAgentNames();
  if (!promises) return null;
  const theirs = promises.filter(({ hub, promise }) => !whose || (hub.id === whose.hubId && promise.agent_id === whose.agentId));
  return (
    <section className="notices-waiting" aria-labelledby="notices-waiting-head">
      <h2 id="notices-waiting-head">Waiting to tell you</h2>
      {theirs.length ? (
        <ul className="notices-list">
          {theirs.map(({ hub, promise: p }) => {
            const agent = named(hub.id, p.agent_id);
            return (
              <li key={`${hub.id}/${p.id}`} className="notice-row">
                <AgentMark agent={agent.key} name={agent.name} size="sm" />
                <div className="notice-text">
                  <b className="notice-title">{p.title}</b>
                  <span className="notice-body">
                    {agent.name} waits on {waitsOn(p.condition)}
                  </span>
                  <span className="notice-chips">
                    <span className="chip">since {dayClock(p.created_at)}</span>
                    <span className="chip">until {dayClock(p.expires_at)}</span>
                  </span>
                </div>
                <button type="button" className="btn notice-act" onClick={() => cancel(hub, p.id)} aria-label={`Cancel: ${p.title}`}>
                  Cancel
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="small faint">Nothing. When you ask an agent to tell you once something happens, it waits here until it does.</p>
      )}
      {problem && (
        <p className="small notices-problem" role="alert">
          {problem}
        </p>
      )}
    </section>
  );
}

/** Opens `n` from History as its pop-up's Open did, and tells its hub. */
const open = (hub: HubAccount, n: Notice, key: string): void => {
  void openNotice({
    agentKey: key,
    ...(n.message_id ? { messageId: n.message_id } : {}),
    ...(n.open ? { open: n.open } : {}),
    ...(n.item ? { needs: { hubId: hub.id, id: n.item } } : {}),
  });
  closeShown(hub.id, n.id);
  if (n.state === "unseen" || n.state === "seen") actOn(hub.id, n.id, "opened");
};

/** What you're given to send the agent that sent `n`, to ask about it:
 *  `n` quoted, with when it came, for your question after it. */
export const askAbout = (n: Notice): string =>
  [
    `About the ${KIND_WORD[kindOf(n)]} you sent me ${dayClock(n.created_at)}:`,
    ...[n.title, n.body]
      .filter(Boolean)
      .flatMap((t) => t.split("\n"))
      .map((line) => `> ${line}`),
    "",
    "",
  ].join("\n");

/** Opens your conversation with agent `key`, `n` quoted in what you type,
 *  for you to ask about it and send. Nothing is sent. */
const ask = (key: string, n: Notice): void => {
  useUi.getState().setAgentTab(key, "chat");
  openTarget({ kind: "agent", key });
  requestFocus(`agent:${key}`, askAbout(n));
};

/** Deletes `n` from your History on `hub`, closing its pop-up here, and
 *  `says` why when it can't; one already gone (deleted on another
 *  computer) is as good as deleted. */
const remove = (hub: HubAccount, n: Notice, says: (why: string | null) => void): void => {
  says(null);
  closeShown(hub.id, n.id);
  void historyOf(hub)
    .remove(n.id)
    .catch((e: unknown) => {
      if (!(e instanceof HubError && e.status === 404)) throw e;
    })
    .then(
      () => noticesMoved(hub),
      (e: unknown) => says(plainError(e)),
    );
};

/** Your History on `hubs`, `whose` only when named, as `show` asks: each
 *  row's agent, time and words, what became of it, and Open, Ask and
 *  Delete; what agents wait to tell you; and Clear all. `named` shows each
 *  row's agent by name, where rows of several agents mix. */
function History({
  title,
  show,
  onShow,
  whose,
  named: byName,
  chooser,
}: {
  title: string;
  show: Show;
  onShow: (show: Show) => void;
  whose: Whose;
  named: boolean;
  chooser?: ReactNode;
}) {
  const hubs = useChat(useShallow(noticeHubs));
  const deletes = useChat((s) => s.hubFeatures);
  const moved = useNotices((s) => s.moved);
  const away = useAlarms((s) => s.away);
  const named = useAgentNames();
  const { reads, problem, older, scope } = useHistory(hubs, show, whose, moved);
  const [failed, setFailed] = useState<string | null>(null);
  const [clearing, setClearing] = useState(false);
  const [now] = useState(Date.now);
  const rows = useMemo(() => merged(reads ?? []), [reads]);
  const waiting = (reads ?? []).reduce((n, r) => n + r.unseen, 0);
  const deletable = (hub: HubAccount) => !!deletes[hub.id]?.has(HISTORY_FEATURE);
  const clearable = scope.filter(deletable);
  const from = whose && named(whose.hubId, whose.agentId).name;
  const markAllSeen = () =>
    scope.forEach(
      (hub) =>
        void historyOf(hub)
          .seenAll(whose?.agentId)
          .then(() => noticesMoved(hub))
          .catch((e: unknown) => console.warn(`couldn’t mark your notifications on ${hub.label} seen:`, e)),
    );
  const clearAll = async () => {
    const done = await Promise.allSettled(clearable.map((hub) => historyOf(hub).clear(whose?.agentId).then(() => hub)));
    done.forEach((d) => d.status === "fulfilled" && noticesMoved(d.value));
    const failure = done.find((d) => d.status === "rejected");
    if (failure) throw failure.reason;
  };
  return (
    <>
      <header className="notices-head">
        <h1>{title}</h1>
        {waiting > 0 && <span className="chip sig">{waiting} unseen</span>}
        <span className="notices-head-acts">
          <button type="button" className="link small" onClick={markAllSeen} disabled={!waiting}>
            Mark all seen
          </button>
          {from && clearable.length > 0 && (
            <button type="button" className="link small" onClick={() => setClearing(true)} disabled={show === "all" && !rows.length}>
              Clear all
            </button>
          )}
        </span>
      </header>
      <div className="notices-bar">
        <div className="notices-filters" role="radiogroup" aria-label="Show">
          {SHOWS.map(([s, label]) => (
            <button key={s} type="button" role="radio" aria-checked={show === s} className={`chip-btn${show === s ? " on" : ""}`} onClick={() => onShow(s)}>
              {label}
            </button>
          ))}
        </div>
        {chooser}
      </div>
      <Waiting hubs={scope} whose={whose} moved={moved} />
      {[problem, failed].filter(Boolean).map((p) => (
        <p key={p} className="small notices-problem" role="alert">
          {p}
        </p>
      ))}
      {!reads ? (
        <p className="small faint">Reading your notifications…</p>
      ) : rows.length ? (
        <ul className="notices-list" aria-label="History">
          {rows.map(({ hub, notice: n }, i) => {
            const day = dayName(n.created_at, now);
            const agent = named(hub.id, n.agent_id);
            const who = sender(agent.name, hubShown(hubs, hub.id));
            return [
              (i === 0 || dayName(rows[i - 1]!.notice.created_at, now) !== day) && (
                <li key={`day:${day}`} className="notices-day" aria-hidden>
                  {day}
                </li>
              ),
              <li key={`${hub.id}/${n.id}`} className={`notice-row${unseen(n) ? " unseen" : ""}${n.held ? " held" : ""}`} aria-label={`${who}: ${n.title}`}>
                <AgentMark agent={agent.key} name={agent.name} size="sm" />
                <div className="notice-text">
                  {byName && <span className="notice-from">{who}</span>}
                  <b className="notice-title">{n.title}</b>
                  {n.body && <span className="notice-body">{n.body}</span>}
                  <span className="notice-chips">
                    {chipsOf(n, now, sentAway(away, hub.id, n.id)).map((c) => (
                      <span key={c.text} className={`chip${c.tone ? ` ${c.tone}` : ""}`}>
                        {c.text}
                      </span>
                    ))}
                  </span>
                </div>
                <span className="notice-when">{clock(n.created_at)}</span>
                <span className="notice-acts">
                  {agent.known && (
                    <button type="button" className="btn btn-ghost notice-act" onClick={() => ask(agent.key, n)} aria-label={`Ask ${agent.name} about: ${n.title}`}>
                      Ask {agent.name}
                    </button>
                  )}
                  <button type="button" className="btn notice-act" onClick={() => open(hub, n, agent.key)} aria-label={`Open: ${n.title}`}>
                    Open
                  </button>
                  {deletable(hub) && (
                    <button type="button" className="icon-btn-sm notice-delete" onClick={() => remove(hub, n, setFailed)} aria-label={`Delete: ${n.title}`} title="Delete from History">
                      <svg width="11" height="11" viewBox="0 0 14 14" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                        <path d="M3 3l8 8M11 3l-8 8" />
                      </svg>
                    </button>
                  )}
                </span>
              </li>,
            ];
          })}
        </ul>
      ) : (
        <p className="small faint">{show === "all" ? "Nothing yet. When an agent notifies you, or a reminder goes off, it shows here too." : "None to show here."}</p>
      )}
      {reads?.some((r) => r.more) && (
        <button type="button" className="btn notices-older" onClick={older}>
          Show older
        </button>
      )}
      <p className="small faint">
        Kept for 30 days. One sent while Desk was closed for more than a day shows here as missed, and doesn’t pop up when you come back. Deleting one takes it out of your History only: the agent still knows what it sent.
      </p>
      {clearing && from && (
        <Confirm title="Clear your History?" action="Clear all" onConfirm={clearAll} onClose={() => setClearing(false)}>
          <p>
            Every notification and reminder from {from} is deleted from your History. {from} still knows what it sent, and nothing else changes.
          </p>
        </Confirm>
      )}
    </>
  );
}

/** Your notifications and reminders from every agent on every hub, newest
 *  first, or one agent's as you choose. */
export function NoticesView() {
  const hubs = useChat(useShallow(noticeHubs));
  const roster = useChat((s) => s.roster);
  const { show, whose } = useNotices(useShallow((s) => ({ show: s.show, whose: s.whose })));
  const agents = roster.filter((a) => hubs.some((h) => h.id === a.hubId));
  return (
    <main className="notices" aria-label="Notifications">
      <History
        title="Notifications"
        show={show}
        onShow={(s) => useNotices.setState({ show: s })}
        whose={whose}
        named
        chooser={
          <select
            aria-label="Whose"
            value={whose ? `${whose.hubId}/${whose.agentId}` : ""}
            onChange={(e) => {
              const agent = agents.find((a) => `${a.hubId}/${a.id}` === e.target.value);
              useNotices.setState({ whose: agent ? { hubId: agent.hubId, agentId: agent.id } : null });
            }}
          >
            <option value="">Every agent</option>
            {agents.map((a) => (
              <option key={`${a.hubId}/${a.id}`} value={`${a.hubId}/${a.id}`}>
                {a.name}
              </option>
            ))}
          </select>
        }
      />
    </main>
  );
}

/** `agent`'s notifications and reminders, newest first: its tab beside its
 *  conversation. */
export function AgentHistory({ agent }: { agent: Agent }) {
  const [show, setShow] = useState<Show>("all");
  const whose = useMemo(() => ({ hubId: agent.hubId, agentId: agent.id }), [agent.hubId, agent.id]);
  return (
    <div className="notices" aria-label={`${agent.name}’s notifications and reminders`}>
      <History title="Notifications and reminders" show={show} onShow={setShow} whose={whose} named={false} />
    </div>
  );
}
