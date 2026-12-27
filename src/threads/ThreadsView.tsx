import { useShallow } from "zustand/react/shallow";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useBoard } from "../board/store";
import { useChat } from "../chat/store";
import { threadKey } from "../chat/thread";
import { agentKey, FEATURES, type Agent, type HubAccount } from "../chat/types";
import { useDesk } from "../hub/store";
import { DmThreadBody, DmThreadPanel, useAnswers, useHelperChip, useHelperOn, useOpenDmThread } from "../rooms/DmThread";
import { resumeHelper, stopHelper, type WorkChannel } from "../chat/channels";
import { STATE_TONES, STATE_WORDS, type HelperChip as Chip } from "./helpers";
import { liftsPause } from "../rooms/bossState";
import { plainError } from "../ui/plainError";
import { ThreadPanel, useOpenThread } from "../rooms/RoomView";
import { ErrorBoundary } from "../ui/ErrorBoundary";
import { useMainKey } from "../shell/mainName";
import { useUi } from "../shell/ui";
import { useTalks } from "../talks/store";
import { useSideWidth } from "../shell/sideWidth";
import { useSettings } from "../settings/store";
import { shortcutLabel } from "../shortcuts/keys";
import { useAppShortcut } from "../shortcuts/manager";
import { useMinute } from "../floor/time";
import { Badge } from "../ui/Badge";
import { useTip } from "../ui/Tip";
import { SidePanel } from "../panels/Stage";
import {
  clockOf,
  filterRows,
  groupByDay,
  inTab,
  MARK_TONES,
  MARK_WORDS,
  READING,
  readRepliesOf,
  refKey,
  sameRef,
  sortRows,
  summaryFor,
  tabCounts,
  unreadThreads,
  type Origin,
  type Sort,
  type Tab,
  type ThreadRef,
  type ThreadRow,
  type Where,
} from "./list";
import { plural } from "../ui/glance";
import { isWorkingNote } from "../chat/notes";
import type { OpenPanel } from "../panels/Stage";
import { columnsOpen, coversMain, crowded, layoutOf, useWindowWidth, type ThreadsLayout } from "./layout";
import {
  forgetThread,
  goneFrom,
  listedSignature,
  oneThreadOpen,
  PAGE,
  readOlder,
  readOpened,
  readThreads,
  refreshThreads,
  selectThread,
  setFilters,
  setSort,
  setThreadFind,
  setThreadsOpen,
  threadsMoved,
  toggleThreads,
  useChatAgent,
  useListing,
  useThreads,
  type Listing,
} from "./store";
import { cursorIn } from "../chat/history";
import { FoundList, ThreadFindBar, ThreadSearchField, useFindFeed, type Unloaded } from "./SearchResults";
import "../styles/threads.css";

// The Threads view (DW-1231): every thread in one list beside main, folded
// to a slim bar of its own when closed; the thread open, from the list or
// anywhere else, is one column on the stage's far right.

/** Where the view sits now, from the window, the sidebar, whether it is
 *  open over an agent's chat, and the `columns` open on the stage's right. */
export const useThreadsLayout = (columns = 0): ThreadsLayout => {
  const agent = useChatAgent();
  const open = useThreads((s) => s.open) && agent !== null;
  const window = useWindowWidth();
  const side = useSideWidth((s) => s.width);
  return layoutOf({ open, window, side, columns });
};

/** What's open in the columns on the stage's right, a name a line, from the
 *  ids Desk restores before it shows anything (./layout.ts `columnsOpen`). */
export const useColumnsOpen = (): string => {
  const room = useDesk((s) => (s.view === "rooms" ? s.activeRoom : null));
  const roomThread = useUi((u) => (room ? (u.roomThreads[room] ?? null) : null));
  const dm = useChat((s) => s.activeAgent);
  const dmThread = useUi((u) => (dm ? (u.dmThreads[dm] ?? null) : null));
  const agent = useChat((s) => s.panelAgent);
  const dashboard = useDesk((s) => s.view === "dashboard");
  const search = useUi((u) => u.search !== null);
  const ledger = useUi((u) => u.ledger);
  const ticket = useBoard((s) => s.open);
  const talk = useTalks((s) => s.open);
  const session = useDesk((s) => s.openId);
  const thread = useThreads((s) => s.selected);
  return columnsOpen({
    thread,
    roomThread: room && roomThread ? { room, thread: roomThread } : null,
    dmThread: dm && dmThread ? { agent: dm, parent: dmThread } : null,
    agent: dashboard ? agent : null,
    search,
    ledger,
    ticket,
    talk,
    session,
  }).join("\n");
};

/** Keeps every agent's threads read: on start and as agents come and go,
 *  those nothing tells Desk of again as the roster is read again, and ⌘\
 *  opening and closing the view while it shows (`shows`). */
function useThreadsFeed(shows: boolean): void {
  const listed = useChat(listedSignature);
  const roster = useChat((s) => s.roster);
  useEffect(() => readThreads(), [listed]);
  useEffect(() => refreshThreads(), [roster]);
  useAppShortcut("toggleThreads", toggleThreads, shows, { fromFields: "composers" });
}

const TABS: readonly { tab: Tab; label: string; marked?: true; anchored?: true }[] = [
  { tab: "all", label: "All" },
  { tab: "needs", label: "Needs you", marked: true },
  { tab: "running", label: "Running" },
  { tab: "mine", label: "Mine", anchored: true },
  { tab: "finished", label: "Finished", marked: true },
];

const WHERES: readonly { where: Where; label: string }[] = [
  { where: "all", label: "Everywhere" },
  { where: "main", label: "Main" },
  { where: "dm", label: "Its DM" },
  { where: "slack", label: "Slack" },
  { where: "retired", label: "Old channels" },
];

const SORTS: readonly { sort: Sort; label: string }[] = [
  { sort: "newest", label: "Newest activity" },
  { sort: "oldest", label: "Oldest" },
  { sort: "replies", label: "Most replies" },
];

const ORIGIN_ICONS: Readonly<Record<Origin, ReactNode>> = {
  main: <path d="M4 5h16v11H9l-5 4z" />,
  dm: <path d="M4 5h16v11H9l-5 4zM9 10h6" />,
  slack: <path d="M9 3v18M15 3v18M3 9h18M3 15h18" />,
  retired: (
    <>
      <rect x="3" y="4" width="18" height="5" rx="1" />
      <path d="M5 9v10h14V9M10 13h4" />
    </>
  ),
  room: (
    <>
      <circle cx="9" cy="9" r="3" />
      <circle cx="16" cy="10" r="2.5" />
      <path d="M3 19c1-3 3.5-4.5 6-4.5s5 1.5 6 4.5M15 14.5c2.5 0 4.5 1.5 5.5 4.5" />
    </>
  ),
};

const Icon = ({ children, size = 14 }: { children: ReactNode; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {children}
  </svg>
);

const ThreadsIcon = ({ size }: { size?: number }) => (
  <Icon size={size}>
    <path d="M4 4h12v9H8l-4 3z" />
    <path d="M10 16v1h6l4 3V9h-2" />
  </Icon>
);

function MarkPill({ mark }: { mark: ThreadRow["mark"] }) {
  return mark ? <span className={`status-chip status-chip-sm tone-${MARK_TONES[mark]} thread-mark`}>{MARK_WORDS[mark]}</span> : null;
}

const ThreadLine = memo(function ThreadLine({ row, on }: { row: ThreadRow; on: boolean }) {
  const { anchor, tip } = useTip(row.line, row.name);
  return (
    <button
      type="button"
      className={`threads-row${on ? " on" : ""}${row.unread ? " unread" : ""}${row.reading ? " reading" : ""}`}
      aria-current={on ? "true" : undefined}
      aria-label={`${row.name}${row.unread ? `, ${row.unread} unread` : ""}${row.mark ? `, ${MARK_WORDS[row.mark]}` : ""}, ${row.where}`}
      onClick={() => selectThread(row.ref)}
      {...anchor}
    >
      <span className="threads-dot" aria-hidden="true" />
      <span className="threads-origin" role="img" aria-label={row.where} title={row.where}>
        <Icon>{ORIGIN_ICONS[row.origin]}</Icon>
      </span>
      <span className="threads-text threads-name">{row.name}</span>
      <MarkPill mark={row.mark} />
      <span className="threads-time">{clockOf(row.lastAt)}</span>
      {tip}
    </button>
  );
});

/** Picks one of `options`, drawn as the view's filter buttons are. */
function Pick<T extends string>({ label, value, options, onPick }: { label: string; value: T; options: readonly { value: T; label: string }[]; onPick: (v: T) => void }) {
  return (
    <span className="threads-select">
      <select aria-label={label} value={value} onChange={(e) => onPick(e.target.value as T)}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </span>
  );
}

const threadCount = (n: number, complete: boolean) => `${n}${complete ? "" : "+"} thread${n === 1 && complete ? "" : "s"}`;

/** The list of agent `agent`'s threads: tabs, filters, and the rows under
 *  their days. */
function ThreadList({ agent, listing, width }: { agent: string; listing: Listing; width: number | null }) {
  const q = useFindFeed(agent);
  return (
    <section className="threads-list" aria-label="Threads" style={width ? { width } : undefined}>
      <header className="threads-head">
        <h1 className="display">{q ? `Results for “${q}”` : "Threads"}</h1>
        <button type="button" className="threads-close" aria-label="Close Threads" title="Close Threads" onClick={() => setThreadsOpen(false)}>
          <Icon>
            <path d="M11 6l-6 6 6 6M19 6l-6 6 6 6" />
          </Icon>
          Close
        </button>
      </header>
      <ThreadSearchField />
      {q ? <FoundList q={q} rows={listing.rows} /> : <ListBody agent={agent} listing={listing} />}
    </section>
  );
}

/** The list while nothing is searched for: tabs, filters, and the rows
 *  under their days, read further as it scrolls. */
function ListBody({ agent, listing }: { agent: string; listing: Listing }) {
  const name = useChat((s) => s.roster.find((a) => agentKey(a) === agent)?.name ?? "this agent");
  const filters = useThreads((s) => s.filters);
  const sort = useThreads((s) => s.sort);
  const selected = useThreads((s) => s.selected);
  const now = useMinute();
  const counts = useMemo(() => tabCounts(listing.shown), [listing.shown]);
  const shown = useMemo(() => sortRows(filterRows(listing.shown, filters), sort), [listing.shown, filters, sort]);
  const groups = useMemo(() => (sort === "replies" ? [{ label: "", rows: shown }] : groupByDay(shown, now)), [shown, sort, now]);
  const tabs = TABS.filter((t) => (!t.marked || listing.marked) && (!t.anchored || listing.anchored));
  const wheres = useMemo(() => WHERES.filter((w) => w.where === "all" || w.where === filters.where || listing.rows.some((r) => r.origin === w.where)), [listing.rows, filters.where]);
  const end = useRef<HTMLDivElement>(null);
  const wants = !listing.complete && (sort !== "newest" || shown.length < PAGE);
  useEffect(() => {
    if (wants) void readOlder(agent);
  }, [wants, listing.cursor, agent]);
  useEffect(() => {
    const el = end.current;
    if (!el || listing.complete || typeof IntersectionObserver === "undefined") return;
    const o = new IntersectionObserver((seen) => seen.some((e) => e.isIntersecting) && void readOlder(agent), { rootMargin: "400px" });
    o.observe(el);
    return () => o.disconnect();
  }, [listing.complete, listing.cursor, agent]);
  return (
    <>
      <div role="tablist" aria-label="Which threads" className="threads-tabs">
        {tabs.map((t) => (
          <button key={t.tab} type="button" role="tab" className={`threads-tab-${t.tab}`} aria-selected={filters.tab === t.tab} onClick={() => setFilters({ tab: t.tab })}>
            {t.label}
            {t.tab !== "finished" && <span className="threads-tab-count">{counts[t.tab]}{listing.complete ? "" : "+"}</span>}
          </button>
        ))}
      </div>
      <div className="threads-filters">
        <Pick label="Where" value={filters.where} options={wheres.map((w) => ({ value: w.where, label: w.label }))} onPick={(where) => setFilters({ where })} />
        <button type="button" className="threads-toggle" aria-pressed={filters.unreadOnly} onClick={() => setFilters({ unreadOnly: !filters.unreadOnly })}>
          Unread only
        </button>
        <Pick label="Sort" value={sort} options={SORTS.map((s) => ({ value: s.sort, label: s.label }))} onPick={setSort} />
        <span className="threads-total">{threadCount(shown.length, listing.complete)}</span>
      </div>
      {listing.unreachable.length > 0 && (
        <p className="threads-note small" role="status">
          {listing.unreachable.join(", ")} didn’t answer: {listing.unreachable.length === 1 ? "its" : "their"} threads are left out until {listing.unreachable.length === 1 ? "it does" : "they do"}.
        </p>
      )}
      <div className="threads-scroll">
        {listing.rows.length === 0 && listing.complete ? (
          <div className="threads-empty threads-start">
            <ThreadsIcon size={20} />
            <p className="threads-start-title">No threads with {name} yet</p>
            <p className="small">Hover over a message and pick Reply in thread to start one. Longer work {name} does for you shows up here too.</p>
          </div>
        ) : shown.length === 0 && listing.complete ? (
          <p className="threads-empty">No threads here.</p>
        ) : (
          groups.map((g) => (
            <div key={g.label || "all"} role="group" aria-label={g.label || "Threads"}>
              {g.label && <h2 className="threads-day">{g.label}</h2>}
              {g.rows.map((r) => (
                <ThreadLine key={r.key} row={r} on={sameRef(r.ref, selected)} />
              ))}
            </div>
          ))
        )}
        {!listing.complete && (
          <div ref={end} className="threads-more faint small">
            Loading more threads…
          </div>
        )}
      </div>
    </>
  );
}

/** A state line: `words` marked in `tone`, then `rest`. */
const markedLine = (tone: string, words: string, rest: string): ReactNode => (
  <>
    <span className={`tone-${tone} threads-pane-mark`}>
      <span className="status-dot" aria-hidden="true" /> {words}
    </span>
    {rest && ` · ${rest}`}
  </>
);

/** "Running · 2 sessions · 7 replies", or since when nothing ran: its
 *  replies said where its hub `counts` them. */
const stateLine = (row: ThreadRow, counts: boolean): ReactNode => {
  const replies = counts ? plural(row.replies, "reply", "replies") : null;
  const sessions = row.helper?.sessions ? `${row.helper.sessions} session${row.helper.sessions === 1 ? "" : "s"}` : null;
  const rest = [row.paused, sessions, replies].filter(Boolean).join(" · ");
  return row.mark ? markedLine(MARK_TONES[row.mark], MARK_WORDS[row.mark], rest) : [`Last reply ${clockOf(row.lastAt)}`, rest].filter(Boolean).join(" · ");
};

/** "Stopped · 2 sessions · 5 replies": the open thread's helper as `chip`
 *  says it. */
const helperLine = (chip: Chip): ReactNode => {
  const words = STATE_WORDS[chip.state];
  const rest = [...chip.facts, plural(chip.replies, "reply", "replies")].join(" · ");
  return words ? markedLine(STATE_TONES[chip.state], `${words.charAt(0).toUpperCase()}${words.slice(1)}`, rest) : rest;
};

/** A DM's thread, as the view opens it. */
type DmRef = Extract<ThreadRef, { kind: "dm" }>;

/** What of thread `picked` is yet to be read: its earlier pages. A read that
 *  moves nothing ends it, as the hub has no more to give. */
export function useThreadUnloaded(picked: DmRef, agent: Agent | undefined): Unloaded {
  const key = agent ? threadKey(agentKey(agent), picked.parent) : null;
  const [said, at] = useChat(
    useShallow((s): [Unloaded["state"], string] => {
      const h = key ? s.histories[key] : undefined;
      const state = !h || h.state === "loading" || h.earlier === "loading" ? "reading" : h.state === "failed" || h.earlier === "failed" ? "failed" : h.more ? "more" : "done";
      return [state, (h && cursorIn(h.messages, "first")) ?? ""];
    }),
  );
  const mark = `${key} ${at}`;
  const [readAt, setReadAt] = useState<string | null>(null);
  const read = useCallback(() => {
    if (!key) return;
    setReadAt(mark);
    useChat.getState().loadEarlier(key);
  }, [key, mark]);
  const state = said === "more" && mark === readAt ? "done" : said;
  return useMemo(() => ({ state, read }), [state, read]);
}

/** Stop for the open thread's helper at work, Resume for one paused that
 *  your Resume lifts, as `chip` says it stands; why it stays paused, or
 *  what went wrong, said beneath. */
function HelperStop({ agent, hub, helper, chip }: { agent: Agent; hub: HubAccount; helper: WorkChannel; chip: Chip }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const stops = chip.working;
  const resumes = helper.state === "open" && liftsPause(helper.paused, helper.resumable);
  if (!stops && !resumes) return null;
  const base = agentKey(agent);
  const act = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const said = stops ? (await stopHelper(hub, agent.id, helper.conversation), null) : (await resumeHelper(hub, agent.id, helper.conversation)).said;
      await useChat.getState().loadChannels(base);
      const now = useChat.getState().channels[base]?.find((c) => c.conversation === helper.conversation);
      if (said && now?.paused) setProblem(said);
    } catch (e) {
      setProblem(plainError(e));
    }
    setBusy(false);
    threadsMoved(agent.hubId, agent.id);
  };
  return (
    <>
      <button type="button" className="btn btn-sm threads-pane-stop" disabled={busy} onClick={() => void act()}>
        {stops ? "Stop" : "Resume"}
      </button>
      {problem && (
        <p className="threads-pane-said small" role="status">
          {problem}
        </p>
      )}
    </>
  );
}

/** The thread open, as the stage's far right column: what it is about and
 *  how it stands, then the thread itself. */
export function ThreadColumn({ picked, row }: { picked: DmRef; row: ThreadRow | undefined }) {
  const base = `${picked.hub}/${picked.agent}`;
  const parent = picked.parent;
  const agent = useChat((s) => s.roster.find((a) => agentKey(a) === base));
  const hub = useChat((s) => (agent ? s.hubs.find((h) => h.id === agent.hubId) : undefined));
  const opened = useThreads((s) => s.opened);
  const openedAnswers = useThreads((s) => s.openedAnswers);
  const helper = useHelperOn(base, parent);
  const counts = useChat((s) => !!s.conversations[base]?.features?.has(FEATURES.threads) || !s.conversations[base]?.features?.has(FEATURES.threadsAreHelpers));
  const first = useChat((s) => s.histories[base]?.messages.find((m) => m.id === parent));
  const loadedFirst = !!first;
  const anchor = first ?? (opened?.id === parent ? opened : { id: parent });
  const summary = useChat((s) => s.threads[base]?.find((t) => t.parent === parent));
  const chip = useHelperChip(base, anchor, helper, summary, useAnswers(base, anchor, openedAnswers));
  const find = useThreads((s) => s.find);
  const [headEl, setHeadEl] = useState<HTMLElement | null>(null);
  const replies = useChat((s) => s.histories[threadKey(base, parent)]?.messages);
  useEffect(() => {
    if (!loadedFirst) void readOpened(picked);
  }, [picked, loadedFirst]);
  const named = useThreads((s) => s.named);
  const own = useMemo(
    () => summaryFor(null, ["content" in anchor && !isWorkingNote(anchor) ? anchor.content : null, replies && readRepliesOf(replies, true).first]),
    [anchor, replies],
  );
  const known = row && !row.reading ? row : null;
  const name = known?.name ?? named ?? own?.short ?? row?.name ?? READING;
  const line = known?.line ?? own?.full ?? name;
  const unloaded = useThreadUnloaded(picked, agent);
  return (
    <SidePanel
      className="thread-panel threads-pane"
      label={`Thread ${name}`}
      noun="the thread"
      onClose={() => selectThread(null)}
      chrome={({ focus, close }) => (
      <header ref={setHeadEl} className="rpanel-head threads-pane-head">
        <div className="threads-pane-title">
          <h2 className="display" title={line}>
            {name}
          </h2>
          {helper && chip ? (
            <p className="threads-pane-state small">{helperLine(chip)}</p>
          ) : (
            row && <p className="threads-pane-state small">{stateLine(row, counts)}</p>
          )}
        </div>
        {helper && chip && agent && hub && <HelperStop key={helper.conversation} agent={agent} hub={hub} helper={helper} chip={chip} />}
        {helper?.pausedSaid && (chip?.state === "stopped" || chip?.state === "failed") && <p className="threads-pane-said small">{helper.pausedSaid}</p>}
        <button
          type="button"
          className="threads-icon-btn"
          aria-label="Search this thread"
          title="Search this thread"
          aria-pressed={!!find}
          onClick={() => setThreadFind(find ? null : { q: "", at: null })}
        >
          <Icon size={13}>
            <circle cx="11" cy="11" r="7" />
            <path d="M20 20l-4-4" />
          </Icon>
        </button>
        <span className="rpanel-actions">
          {focus}
          {close}
        </span>
      </header>
      )}
    >
      {find && <ThreadFindBar find={find} pane={headEl?.parentElement ?? null} unloaded={unloaded} />}
      {agent && hub ? (
        <DmThreadBody key={refKey(picked)} agent={agent} hub={hub} parent={picked.parent} opened={opened} openedAnswers={openedAnswers} />
      ) : (
        <p className="threads-empty">Loading the thread…</p>
      )}
    </SidePanel>
  );
}

/** The closed view: a slim bar with the Threads icon, what's unread, and
 *  what needs you and runs, opening the view. */
function ThreadsBar({ listing }: { listing: Listing }) {
  const unread = unreadThreads(listing.shown);
  const needs = listing.shown.filter((r) => inTab(r, "needs")).length;
  const running = listing.shown.filter((r) => inTab(r, "running")).length;
  const more = listing.complete ? "" : "+";
  const keys = useSettings((s) => s.keys.toggleThreads);
  const title = [`Threads`, unread ? `${unread} unread` : null, keys ? `${shortcutLabel(keys)} opens it` : null].filter(Boolean).join(" · ");
  return (
    <aside className="threads-bar" aria-label="Threads, closed">
      <button type="button" className="threads-bar-open" aria-label={`Open Threads${unread ? `, ${unread} unread` : ""}`} aria-expanded={false} title={title} onClick={() => setThreadsOpen(true)}>
        <ThreadsIcon size={20} />
        Threads
        {unread > 0 && <Badge count={unread} says={`${unread} unread`} />}
      </button>
      {(needs > 0 || running > 0) && <span className="threads-bar-rule" aria-hidden="true" />}
      {needs > 0 && (
        <span className="threads-bar-count tone-blocked" title={`${needs}${more} need you`}>
          <span className="status-dot" aria-hidden="true" />
          {needs}
          {more}
          <span className="sr-only"> need you</span>
        </span>
      )}
      {running > 0 && (
        <span className="threads-bar-count tone-working" title={`${running}${more} running`}>
          <span className="status-dot" aria-hidden="true" />
          {running}
          {more}
          <span className="sr-only"> running</span>
        </span>
      )}
      <button type="button" className="threads-bar-foot" aria-label="Open Threads" title={title} onClick={() => setThreadsOpen(true)}>
        »
      </button>
    </aside>
  );
}

/** Whether main going from key `was` to `now` is its view loading what it
 *  shows (its grid, dashboard, app or DM), not something else picked. */
const loading = (was: string, now: string): boolean => was.endsWith(":") && now.startsWith(was);

/** The view between Desk's sidebar and main, as `layout` places it. In
 *  main's place, picking something for main, even what it shows, or opening
 *  a column on its right (the thread picked among them) folds it. */
export function ThreadsDock({ layout }: { layout: ThreadsLayout }) {
  const agent = useChatAgent();
  return agent ? <AgentThreads key={agent} agent={agent} layout={layout} /> : null;
}

/** The view over agent `agent`'s chat, listing its threads alone. */
function AgentThreads({ agent, layout }: { agent: string; layout: ThreadsLayout }) {
  const listing = useListing(agent);
  const mainKey = useMainKey();
  const columns = useColumnsOpen();
  const asks = useThreads((s) => s.stageAsks);
  const covered = coversMain(layout);
  const was = useRef({ mainKey, columns, asks });
  useEffect(() => {
    const before = was.current;
    was.current = { mainKey, columns, asks };
    const picked = mainKey !== before.mainKey && !loading(before.mainKey, mainKey);
    const had = new Set(before.columns.split("\n"));
    const opened = columns.split("\n").some((c) => c && !had.has(c));
    if (covered && (picked || opened || asks !== before.asks)) setThreadsOpen(false);
  }, [mainKey, columns, asks, covered]);
  if (layout.kind === "closed") return <ThreadsBar listing={listing} />;
  return (
    <div className={`threads threads-${layout.kind}`}>
      <ThreadList agent={agent} listing={listing} width={layout.kind === "alone" ? null : layout.list} />
    </div>
  );
}

/** The one thread open in Desk's main window, as the stage's far right
 *  column: the one the view or a search opened, while its agent's chat
 *  shows, forgotten once it is gone for good or another agent's chat
 *  shows; else one opened beside a room or a DM. Keeps every thread read
 *  meanwhile, for the view and the Unread page. */
export function useThreadPanel(): OpenPanel | null {
  const chat = useChatAgent();
  useThreadsFeed(chat !== null);
  useEffect(oneThreadOpen, []);
  const room = useOpenThread();
  const dm = useOpenDmThread();
  const selected = useThreads((s) => s.selected);
  const kept = useThreads((s) => s.kept);
  const dms = useThreads((s) => s.dms);
  const rosterRead = useChat((s) => s.rosterRead);
  const rosterErrors = useChat((s) => s.rosterErrors);
  const roster = useChat((s) => s.roster);
  const listing = useListing();
  const row = selected ? listing.rows.find((r) => sameRef(r.ref, selected)) : undefined;
  const agentsKnown = rosterRead && !(selected?.kind === "dm" && rosterErrors[selected.hub] !== undefined);
  const gone = !!selected && goneFrom(selected, dms, agentsKnown ? new Set(roster.map(agentKey)) : null, listing.rows, kept);
  const shown = selected?.kind === "dm" && `${selected.hub}/${selected.agent}` === chat ? selected : null;
  useEffect(() => {
    if (selected && (gone || (chat && !shown))) forgetThread(selected);
  }, [gone, selected, chat, shown]);
  const opened = shown && !gone ? refKey(shown) : room ? `room:${room.room.id}/${room.thread}` : dm ? `${agentKey(dm.agent)}#${dm.parent}` : null;
  const window = useWindowWidth();
  const side = useSideWidth((s) => s.width);
  const narrow = crowded(window, side);
  useEffect(() => {
    if (opened && narrow) useUi.getState().focusPanel("thread");
    // Only a thread opening fills the stage, not the window narrowing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened]);
  const filling = useUi((u) => u.panelFocus?.kind === "thread");
  const filled = useRef(filling);
  useEffect(() => {
    const was = filled.current;
    filled.current = filling;
    if (!was || filling || !narrow) return;
    if (shown) selectThread(null);
    else if (room) useUi.getState().setRoomThread(room.room.id, null);
    else if (dm) useUi.getState().setDmThread(agentKey(dm.agent), null);
    // Going back from a thread filling a crowded stage closes it, so main
    // isn't left crushed beside it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filling]);
  return useMemo((): OpenPanel | null => {
    const element =
      shown && !gone ? (
        <ThreadColumn key={refKey(shown)} picked={shown} row={row} />
      ) : room ? (
        <ThreadPanel key={`${room.room.id}/${room.thread}`} room={room.room} thread={room.thread} />
      ) : dm ? (
        <DmThreadPanel key={`${agentKey(dm.agent)}#${dm.parent}`} agent={dm.agent} hub={dm.hub} parent={dm.parent} />
      ) : null;
    return element && { kind: "thread", label: "Thread", element: <ErrorBoundary name="thread">{element}</ErrorBoundary> };
  }, [shown, gone, row, room, dm]);
}
