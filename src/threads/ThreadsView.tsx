import { useShallow } from "zustand/react/shallow";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useBoard } from "../board/store";
import { useChat } from "../chat/store";
import { threadKey } from "../chat/thread";
import { agentKey, FEATURES, type Agent, type HubAccount } from "../chat/types";
import { deskListeners, useDesk } from "../hub/store";
import type { DeskEvent } from "../hub/types";
import { DmThreadBody, useAnswers, useHelperChip, useHelperOn } from "../rooms/DmThread";
import { resumeHelper, stopHelper, type WorkChannel } from "../chat/channels";
import { STATE_TONES, STATE_WORDS, type HelperChip as Chip } from "./helpers";
import { liftsPause } from "../rooms/bossState";
import { plainError } from "../ui/plainError";
import { RoomThreadBody } from "../rooms/RoomView";
import { placeKey } from "../rooms/window";
import { useMainKey } from "../shell/mainName";
import { useUi } from "../shell/ui";
import { useTalks } from "../talks/store";
import { useSideWidth } from "../shell/sideWidth";
import { useSettings } from "../settings/store";
import { shortcutLabel } from "../shortcuts/keys";
import { useAppShortcut } from "../shortcuts/manager";
import { useMinute } from "../floor/time";
import { Badge } from "../ui/Badge";
import {
  clockOf,
  filterRows,
  groupByDay,
  inTab,
  MARK_TONES,
  MARK_WORDS,
  refKey,
  sameRef,
  sortRows,
  tabCounts,
  unreadThreads,
  type Origin,
  type Sort,
  type Tab,
  type ThreadRef,
  type ThreadRow,
  type Where,
} from "./list";
import { plural } from "../unread/rows";
import { columnsOpen, coversMain, layoutOf, PANE_PX, useWindowWidth, type ThreadsLayout } from "./layout";
import {
  forgetThread,
  goneFrom,
  listedSignature,
  PAGE,
  readOlder,
  readOpened,
  readThreads,
  refreshThreads,
  roomsMoved,
  selectThread,
  setFilters,
  setSort,
  setThreadFind,
  setThreadsOpen,
  showRoomThread,
  threadsMoved,
  toggleThreads,
  useListing,
  useThreads,
  type Listing,
} from "./store";
import { cursorIn } from "../chat/history";
import { FoundList, ThreadFindBar, ThreadSearchField, useFindFeed, type Unloaded } from "./SearchResults";
import "../styles/threads.css";

// The Threads view (DW-1231): every thread in one list beside main, the one
// picked open beside it, folded to a slim bar of its own when closed.

/** Where the view sits now, from the window, the sidebar, what's open, and
 *  the `columns` open on the stage's right. */
export const useThreadsLayout = (columns = 0): ThreadsLayout => {
  const open = useThreads((s) => s.open);
  const picked = useThreads((s) => s.selected !== null);
  const window = useWindowWidth();
  const side = useSideWidth((s) => s.width);
  return layoutOf({ open, picked, window, side, columns });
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
  return columnsOpen({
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

/** Keeps the list read: every source on start and as agents come and go,
 *  those nothing tells Desk of again as the roster is read again, and ⌘\
 *  opening and closing the view. */
function useThreadsFeed(): void {
  const listed = useChat(listedSignature);
  const roster = useChat((s) => s.roster);
  const local = useDesk((s) => s.connected);
  useEffect(() => readThreads(), [listed, local]);
  useEffect(() => refreshThreads(), [roster]);
  useEffect(() => {
    const heard = (e: DeskEvent) => e.type === "roomMessage" && e.message.threadId && roomsMoved();
    deskListeners.add(heard);
    return () => void deskListeners.delete(heard);
  }, []);
  useAppShortcut("toggleThreads", toggleThreads, true, { fromFields: "composers" });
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
  { where: "dm", label: "Other agents" },
  { where: "room", label: "Rooms" },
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
  return (
    <button
      type="button"
      className={`threads-row${on ? " on" : ""}${row.unread ? " unread" : ""}`}
      aria-current={on ? "true" : undefined}
      aria-label={`${row.name}${row.unread ? `, ${row.unread} unread` : ""}${row.mark ? `, ${MARK_WORDS[row.mark]}` : ""}, ${row.where}`}
      onClick={() => selectThread(row.ref)}
    >
      <span className="threads-dot" aria-hidden="true" />
      <span className="threads-origin" role="img" aria-label={row.where} title={row.where}>
        <Icon>{ORIGIN_ICONS[row.origin]}</Icon>
      </span>
      <span className="threads-who">{row.who}</span>
      <span className="threads-text">
        <span className="threads-name">{row.name}</span>
        {row.snippet && <span className="threads-snippet"> · {row.snippet}</span>}
      </span>
      <MarkPill mark={row.mark} />
      <span className="threads-time">{clockOf(row.lastAt)}</span>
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

/** The list: tabs, filters, and the rows under their days. */
function ThreadList({ listing, width }: { listing: Listing; width: number | null }) {
  const q = useFindFeed();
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
      {q ? <FoundList q={q} rows={listing.rows} /> : <ListBody listing={listing} />}
    </section>
  );
}

/** The list while nothing is searched for: tabs, filters, and the rows
 *  under their days, read further as it scrolls. */
function ListBody({ listing }: { listing: Listing }) {
  const filters = useThreads((s) => s.filters);
  const sort = useThreads((s) => s.sort);
  const selected = useThreads((s) => s.selected);
  const now = useMinute();
  const counts = useMemo(() => tabCounts(listing.shown), [listing.shown]);
  const shown = useMemo(() => sortRows(filterRows(listing.shown, filters), sort), [listing.shown, filters, sort]);
  const groups = useMemo(() => (sort === "replies" ? [{ label: "", rows: shown }] : groupByDay(shown, now)), [shown, sort, now]);
  const tabs = TABS.filter((t) => (!t.marked || listing.marked) && (!t.anchored || listing.anchored));
  const end = useRef<HTMLDivElement>(null);
  const wants = !listing.complete && (sort !== "newest" || shown.length < PAGE);
  useEffect(() => {
    if (wants) void readOlder();
  }, [wants, listing.cursor]);
  useEffect(() => {
    const el = end.current;
    if (!el || listing.complete || typeof IntersectionObserver === "undefined") return;
    const o = new IntersectionObserver((seen) => seen.some((e) => e.isIntersecting) && void readOlder(), { rootMargin: "400px" });
    o.observe(el);
    return () => o.disconnect();
  }, [listing.complete, listing.cursor]);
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
        <Pick label="Where" value={filters.where} options={WHERES.map((w) => ({ value: w.where, label: w.label }))} onPick={(where) => setFilters({ where })} />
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
          <p className="threads-empty">No threads yet. Longer work Desk does for you shows up here.</p>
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

/** "Stopped · why · 2 sessions · 5 replies": the open thread's helper as
 *  `chip` says it, why it is paused from `pausedSaid`. */
const helperLine = (chip: Chip, pausedSaid: string | null): ReactNode => {
  const words = STATE_WORDS[chip.state];
  const paused = chip.state === "stopped" || chip.state === "failed" ? pausedSaid : null;
  const rest = [paused, ...chip.facts, plural(chip.replies, "reply", "replies")].filter(Boolean).join(" · ");
  return words ? markedLine(STATE_TONES[chip.state], `${words.charAt(0).toUpperCase()}${words.slice(1)}`, rest) : rest;
};

/** What of thread `picked` is yet to be read: a DM thread's earlier pages,
 *  or a room thread's replies before and after what it shows. A read that
 *  moves nothing ends it, as the hub has no more to give. */
export function useThreadUnloaded(picked: ThreadRef, agent: Agent | undefined): Unloaded {
  const key = picked.kind === "dm" ? (agent ? threadKey(agentKey(agent), picked.parent) : null) : placeKey(picked.room, picked.thread);
  const dm = useChat(
    useShallow((s): [Unloaded["state"], string] => {
      const h = picked.kind === "dm" && key ? s.histories[key] : undefined;
      const state = !h || h.state === "loading" || h.earlier === "loading" ? "reading" : h.state === "failed" || h.earlier === "failed" ? "failed" : h.more ? "more" : "done";
      return [state, (h && cursorIn(h.messages, "first")) ?? ""];
    }),
  );
  const room = useDesk(
    useShallow((s): [Unloaded["state"], string] => {
      const w = picked.kind === "room" && key ? s.windows[key] : undefined;
      const paging = key ? s.paging[key] : undefined;
      const state = paging === "loading" ? "reading" : paging === "failed" ? "failed" : w && (w.older.kind !== "start" || w.newer.kind !== "end") ? "more" : "done";
      return [state, JSON.stringify(w ?? null)];
    }),
  );
  const [said, at] = picked.kind === "dm" ? dm : room;
  const mark = `${key} ${at}`;
  const [readAt, setReadAt] = useState<string | null>(null);
  const read = useCallback(() => {
    if (!key) return;
    setReadAt(mark);
    if (picked.kind === "dm") return void useChat.getState().loadEarlier(key);
    const w = useDesk.getState().windows[key];
    void useDesk
      .getState()
      .page(picked.room, picked.thread, w?.older.kind !== "start" ? "older" : "newer")
      .catch(() => undefined);
  }, [key, picked, mark]);
  const state = said === "more" && mark === readAt ? "done" : said;
  return useMemo(() => ({ state, read }), [state, read]);
}

/** Stop for the open thread's helper at work, Resume for one paused that
 *  your Resume lifts, as `chip` says it stands; why it stays paused, or
 *  what went wrong, said beneath. */
function HelperStop({ agent, hub, helper, chip }: { agent: Agent; hub: HubAccount; helper: WorkChannel; chip: Chip }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const stops = chip.state === "running" || chip.state === "waiting";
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

/** The thread picked: its name and state, then the thread itself. */
function ThreadPane({ picked, row, alone, width }: { picked: ThreadRef; row: ThreadRow | undefined; alone: boolean; width: number | null }) {
  const agent = useChat((s) => (picked.kind === "dm" ? s.roster.find((a) => agentKey(a) === `${picked.hub}/${picked.agent}`) : undefined));
  const hub = useChat((s) => (agent ? s.hubs.find((h) => h.id === agent.hubId) : undefined));
  const room = useDesk((s) => (picked.kind === "room" ? s.rooms[picked.room] : undefined));
  const roomReady = useDesk((s) => picked.kind === "room" && !!s.timelines[picked.room]?.some((m) => m.id === picked.thread));
  const opened = useThreads((s) => s.opened);
  const openedAnswers = useThreads((s) => s.openedAnswers);
  const base = picked.kind === "dm" ? `${picked.hub}/${picked.agent}` : "";
  const parent = picked.kind === "dm" ? picked.parent : "";
  const helper = useHelperOn(base, parent);
  const counts = useChat((s) => picked.kind === "room" || !!s.conversations[base]?.features?.has(FEATURES.threads) || !s.conversations[base]?.features?.has(FEATURES.threadsAreHelpers));
  const first = useChat((s) => s.histories[base]?.messages.find((m) => m.id === parent));
  const loadedFirst = picked.kind === "dm" && !!first;
  const anchor = first ?? (opened?.id === parent ? opened : { id: parent });
  const summary = useChat((s) => s.threads[base]?.find((t) => t.parent === parent));
  const chip = useHelperChip(base, anchor, helper, summary, useAnswers(base, anchor, openedAnswers));
  const connected = useDesk((s) => s.connected);
  const [tries, setTries] = useState(0);
  const [unreadable, setUnreadable] = useState(false);
  const find = useThreads((s) => s.find);
  const [paneEl, setPaneEl] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (picked.kind === "dm" && !loadedFirst) void readOpened(picked);
  }, [picked, loadedFirst]);
  useEffect(() => {
    if (picked.kind !== "room" || roomReady || !connected) return;
    setUnreadable(false);
    void showRoomThread(picked.room, picked.thread).then((shown) => setUnreadable(!shown));
  }, [picked, roomReady, connected, tries]);
  const named = useThreads((s) => s.named);
  const name = row?.name ?? named ?? "Thread";
  const unloaded = useThreadUnloaded(picked, agent);
  return (
    <section ref={setPaneEl} className="threads-pane" aria-label={`Thread ${name}`} style={width ? { width } : undefined}>
      <header className="threads-pane-head">
        {alone && (
          <button type="button" className="threads-back" onClick={() => selectThread(null)}>
            ‹ Threads
          </button>
        )}
        <div className="threads-pane-title">
          <h2 className="display">{name}</h2>
          {helper && chip ? (
            <p className="threads-pane-state small">{helperLine(chip, helper.pausedSaid)}</p>
          ) : (
            row && <p className="threads-pane-state small">{stateLine(row, counts)}</p>
          )}
        </div>
        {helper && chip && agent && hub && <HelperStop key={helper.conversation} agent={agent} hub={hub} helper={helper} chip={chip} />}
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
        {!alone && (
          <button type="button" className="threads-icon-btn" aria-label="Close thread" title="Close thread" onClick={() => selectThread(null)}>
            <Icon size={13}>
              <path d="M6 6l12 12M18 6L6 18" />
            </Icon>
          </button>
        )}
      </header>
      {find && <ThreadFindBar find={find} pane={paneEl} unloaded={unloaded} />}
      {picked.kind === "dm" && agent && hub ? (
        <DmThreadBody key={refKey(picked)} agent={agent} hub={hub} parent={picked.parent} opened={opened} openedAnswers={openedAnswers} />
      ) : picked.kind === "room" && room && roomReady ? (
        <RoomThreadBody key={refKey(picked)} room={room} thread={picked.thread} />
      ) : unreadable ? (
        <p className="threads-empty" role="alert">
          This thread couldn’t be read.{" "}
          <button type="button" className="btn btn-sm" onClick={() => setTries((n) => n + 1)}>
            Try again
          </button>
        </p>
      ) : (
        <p className="threads-empty">Loading the thread…</p>
      )}
    </section>
  );
}

/** The closed view: a slim bar with the Threads icon, what's unread, and
 *  what needs you and runs, opening the view. */
function ThreadsBar({ listing }: { listing: Listing }) {
  const unread = unreadThreads(listing.shown);
  const needs = listing.shown.filter((r) => inTab(r, "needs")).length;
  const running = listing.shown.filter((r) => inTab(r, "running")).length;
  const more = listing.complete ? "" : "+";
  const last = useThreads((s) => s.selected);
  const lastName = listing.rows.find((r) => sameRef(r.ref, last))?.name;
  const keys = useSettings((s) => s.keys.toggleThreads);
  const said = [`Threads`, unread ? `${unread} unread` : null, keys ? `${shortcutLabel(keys)} opens it` : null].filter(Boolean).join(" · ");
  const title = lastName ? `${said}\nOpens on ${lastName}, where you left off` : said;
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

/** The view between Desk's sidebar and main, as `layout` places it. Main
 *  covered, picking something for main, even what it shows, or opening a
 *  column on its right brings it back. */
export function ThreadsDock({ layout }: { layout: ThreadsLayout }) {
  useThreadsFeed();
  const listing = useListing();
  const selected = useThreads((s) => s.selected);
  const dms = useThreads((s) => s.dms);
  const rooms = useThreads((s) => s.rooms);
  const rosterRead = useChat((s) => s.rosterRead);
  const rosterErrors = useChat((s) => s.rosterErrors);
  const roster = useChat((s) => s.roster);
  const loaded = useDesk((s) => s.loaded);
  const roomList = useDesk((s) => s.rooms);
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
    if (!covered || !(picked || opened || asks !== before.asks)) return;
    if (layout.kind === "alone") setThreadsOpen(false);
    else selectThread(null);
  }, [mainKey, columns, asks, covered, layout.kind]);
  const named = useThreads((s) => s.named);
  const agentsKnown = rosterRead && !(selected?.kind === "dm" && rosterErrors[selected.hub] !== undefined);
  const gone =
    !!selected &&
    goneFrom(selected, { dms, rooms }, { agents: agentsKnown ? new Set(roster.map(agentKey)) : null, rooms: loaded ? new Set(Object.keys(roomList)) : null }, listing.rows, named !== null);
  useEffect(() => {
    if (gone && selected) forgetThread(selected);
  }, [gone, selected]);
  if (layout.kind === "closed") return <ThreadsBar listing={listing} />;
  const row = selected ? listing.rows.find((r) => sameRef(r.ref, selected)) : undefined;
  const pane = selected && !gone && (layout.kind !== "beside" || layout.pane);
  const list = layout.kind !== "alone" || !pane;
  return (
    <div className={`threads threads-${layout.kind}`}>
      {list && <ThreadList listing={listing} width={layout.kind === "alone" ? null : layout.list} />}
      {pane && <ThreadPane key={refKey(selected)} picked={selected} row={row} alone={layout.kind === "alone"} width={layout.kind === "beside" ? PANE_PX : null} />}
    </div>
  );
}
