import { memo, useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { fetchChannels, startChannel, type WorkChannel } from "../chat/channels";
import { useChat } from "../chat/store";
import { threadKey } from "../chat/thread";
import { agentKey, FEATURES } from "../chat/types";
import { useAppShortcut } from "../shortcuts/manager";
import { useUi } from "../shell/ui";
import { Badge, needsYou } from "../ui/Badge";
import { plainError } from "../ui/plainError";
import { useUnreadDms } from "../unread/Marks";
import { useReads } from "../unread/reads";
import { BOSS_STATE_EVERY_MS, followMoves, keepRead } from "./bossState";
import { ChannelPane, useStep } from "./ChannelPane";
import { useDesk } from "../hub/store";
import { thinkingLine } from "../chat/thinking";
import { chipOf, groupsOf, hasWork, jumpsOf, listedIn, rowOf, stepped, stepsOf, titleOf, workingIn, type ChannelRow, type Jump, type WorkGroups } from "./workList";
import { openChannel, PaneChannel, usePicked, type PanePick } from "./picked";
import { Popover } from "../ui/Popover";
import { useNarrowWindow } from "../ui/useNarrowWindow";
import { useThreads } from "../threads/store";

// A boss's Work list (DW-927): a column beside its conversation holding
// main and a channel for each piece of work, each its own conversation,
// live at once. Picking a row shows that conversation in place of main's.

const NO_CHANNELS: readonly WorkChannel[] = [];

/** How often a boss's channels are read again on a hub whose link says
 *  when one turns on its own: what it doesn't say (a turn ending, a
 *  question waiting) still shows. */
const CHANNELS_PUSHED_EVERY_MS = 60_000;

/** The archived channels among `all`: threads with no work stay threads. */
const archivedIn = (all: readonly WorkChannel[]): WorkChannel[] => all.filter((c) => c.item !== null && c.state === "archived");

/** Boss `base`'s work channels as its Work list groups them. */
const useGroups = (base: string | null): { channels: readonly WorkChannel[] | undefined; groups: WorkGroups } => {
  const channels = useChat((s) => (base ? s.channels[base] : undefined));
  return { channels, groups: useMemo(() => groupsOf(channels ?? NO_CHANNELS), [channels]) };
};

/** Where ⌘K can go in the Work list Rooms shows, whose titles have `q` in
 *  them, and how to go there; null while Rooms shows none. */
export const useJumps = (q: string): { jumps: Jump[]; go: (j: Jump) => void } | null => {
  const dm = useDesk((s) => s.view === "rooms" && !s.activeRoom && !s.inbox);
  const active = useChat((s) => s.activeAgent);
  const shown = dm ? active : null;
  const { groups } = useGroups(shown);
  const jumps = useMemo(() => jumpsOf(groups, q), [groups, q]);
  return shown && hasWork(groups) ? { jumps, go: (j) => openChannel(shown, j.anchor) } : null;
};

/** A row of the list: its dot, title, where it stands and its counts. */
function Row({ row, on, onPick }: { row: ChannelRow; on: boolean; onPick: (anchor: string) => void }) {
  const unread = on ? 0 : row.unreadCount;
  return (
    <button
      type="button"
      className={`side-row work-row${on ? " on" : row.unread ? " unread" : ""}`}
      aria-current={on ? "true" : undefined}
      onClick={() => onPick(row.anchor)}
    >
      <span className={row.tone === "idle" ? "dot" : `dot dot-${row.tone}`} aria-hidden="true" />
      <span className="work-row-title">{row.title}</span>
      {row.needs > 0 ? <Badge count={row.needs} says={needsYou(row.needs)} tone="needs" /> : unread > 0 && <Badge count={unread} says={`${unread} unread`} />}
      <span className={`work-row-line${row.live ? ` work-row-${row.live}` : ""}`}>{row.line}</span>
    </button>
  );
}

/** Channel `c` of boss `base` (`hub/agent`), as its row shows it. */
const ChannelRowOf = memo(function ChannelRowOf({
  base,
  c,
  working,
  on,
  onPick,
}: {
  base: string;
  c: WorkChannel;
  working: number;
  on: boolean;
  onPick: (anchor: string) => void;
}) {
  const key = threadKey(base, c.anchor);
  const step = useStep(key);
  const read = useReads((s) => s.dms[key]);
  const row = useMemo(() => rowOf(c, { step, read, working }), [c, step, read, working]);
  return <Row row={row} on={on} onPick={onPick} />;
});

/** Main's row: what its own turn is doing, and what's unread in it. */
const MainRow = memo(function MainRow({ base, on, onPick }: { base: string; on: boolean; onPick: () => void }) {
  const step = useStep(base);
  const unread = useUnreadDms()[base]?.count ?? 0;
  return (
    <button type="button" className={`side-row work-row${on ? " on" : ""}${unread ? " unread" : ""}`} aria-current={on ? "true" : undefined} onClick={onPick}>
      <span className="work-icon" aria-hidden="true">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4 5h16v11H8l-4 4z" />
        </svg>
      </span>
      <span className="work-row-title">Main</span>
      {unread > 0 && <Badge count={unread} says={`${unread} unread`} />}
      {step !== undefined && <span className="work-row-line work-row-thinking">{thinkingLine(step)}</span>}
    </button>
  );
});

/** A group's header: its name and count; a folding one's chevron too. */
function GroupHead({ name, count, tone, fold }: { name: string; count: number; tone?: "needs"; fold?: { open: boolean; onToggle: () => void } }) {
  const label = (
    <>
      <span className={tone ? `work-label-${tone}` : undefined}>{name}</span>
      <span className="work-label-count">{count}</span>
    </>
  );
  return fold ? (
    <button type="button" className="side-label work-label work-fold" aria-expanded={fold.open} onClick={fold.onToggle}>
      <span className={`grp-chevron ${fold.open ? "open" : ""}`} aria-hidden="true">
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.8">
          <path d="M3 2l4 3-4 3" />
        </svg>
      </span>
      {label}
    </button>
  ) : (
    <span className="side-label work-label">{label}</span>
  );
}

/** A channel for new work, named as it is typed: opened by `onStart`,
 *  which says what went wrong, or put away. */
function NewChannel({ onStart, onClose }: { onStart: (title: string) => Promise<void>; onClose: () => void }) {
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    setBusy(true);
    setProblem(null);
    try {
      await onStart(title.trim());
      onClose();
    } catch (err) {
      setProblem(plainError(err));
      setBusy(false);
    }
  };
  return (
    <form className="work-new" onSubmit={(e) => void submit(e)}>
      <input
        autoFocus
        className="field-text"
        value={title}
        disabled={busy}
        placeholder="What's the work?"
        aria-label="New channel's work"
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => e.key === "Escape" && (e.preventDefault(), onClose())}
      />
      {problem && (
        <p className="small state-blocked" role="alert">
          {problem}
        </p>
      )}
    </form>
  );
}

/** Boss `base`'s rows (`hub/agent`), with `open` the one shown and
 *  `onOpen` showing another: main, what needs you, what's working, and
 *  what's done folded under `doneOpen`; with `heads`, each group under
 *  its name, and `archived` once asked for. */
function WorkRows({
  base,
  groups,
  working,
  open,
  onOpen,
  doneOpen,
  onDone,
  heads,
  archived = null,
}: {
  base: string;
  groups: WorkGroups;
  working: number;
  open: string | null;
  onOpen: (anchor: string | null) => void;
  doneOpen: boolean;
  onDone: (open: boolean) => void;
  heads: boolean;
  archived?: readonly WorkChannel[] | null;
}) {
  const rows = (list: readonly WorkChannel[]) =>
    list.map((c) => <ChannelRowOf key={c.anchor} base={base} c={c} working={working} on={open === c.anchor} onPick={onOpen} />);
  const group = (label: string, list: readonly WorkChannel[], head: ReactNode, shown = true) => (
    <div className="work-group" role="group" aria-label={label}>
      {head}
      {shown && rows(list)}
    </div>
  );
  return (
    <>
      <div className="work-group">
        <MainRow base={base} on={open === null} onPick={() => onOpen(null)} />
      </div>
      {groups.needs.length > 0 && group("Needs you", groups.needs, heads && <GroupHead name="Needs you" count={groups.needs.length} tone="needs" />)}
      {groups.working.length > 0 && group("Working", groups.working, heads && <GroupHead name="Working" count={groups.working.length} />)}
      {groups.done.length > 0 &&
        group("Done", groups.done, <GroupHead name="Done" count={groups.done.length} fold={{ open: doneOpen, onToggle: () => onDone(!doneOpen) }} />, doneOpen)}
      {archived &&
        group(
          "Archived",
          archived,
          <>
            <GroupHead name="Archived" count={archived.length} />
            {!archived.length && <span className="work-empty faint small">Nothing archived.</span>}
          </>,
        )}
    </>
  );
}

/** What boss `base` (`hub/agent`) has to its Work list: its channels
 *  grouped, how many work at once, and what's done shown or folded. */
interface Work {
  base: string;
  groups: WorkGroups;
  working: number;
  open: string | null;
  onOpen: (anchor: string | null) => void;
  doneOpen: boolean;
  onDone: (open: boolean) => void;
}

/** Boss `base`'s Work list as a column beside its conversation: + opens
 *  a channel for new work, and Archived shows those put away. */
function WorkChannels({
  name,
  archived,
  onArchived,
  onStart,
  ...work
}: Work & {
  name: string;
  archived: readonly WorkChannel[] | null;
  onArchived: () => void;
  onStart: (title: string) => Promise<void>;
}) {
  const [starting, setStarting] = useState(false);
  return (
    <aside className="work-channels" aria-label={`${name}’s work`}>
      <header className="work-head">
        <h2>Work</h2>
        <button type="button" className="icon-btn-sm" aria-label="New channel" title="New channel" aria-expanded={starting} onClick={() => setStarting(!starting)}>
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <path d="M7 2v10M2 7h10" />
          </svg>
        </button>
      </header>
      {starting && <NewChannel onStart={onStart} onClose={() => setStarting(false)} />}
      <nav className="work-list" aria-label="Work channels">
        <WorkRows {...work} heads archived={archived} />
      </nav>
      <footer className="work-foot">
        <button type="button" className="side-row work-row" aria-expanded={!!archived} onClick={onArchived}>
          <span className="work-icon faint" aria-hidden="true">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="4" width="18" height="5" rx="1.5" />
              <path d="M5 9v10h14V9M10 13h4" />
            </svg>
          </span>
          <span className="work-row-title muted">Archived</span>
        </button>
      </footer>
    </aside>
  );
}

/** At the top of a grid's pane: where in boss `base`'s work it is, how
 *  many of its other channels need you, and the list to go elsewhere. */
function WorkSwitcher({ title, ...work }: Work & { title: string }) {
  const [from, setFrom] = useState<HTMLElement | null>(null);
  const shown = [...work.groups.needs, ...work.groups.working, ...work.groups.done].find((c) => c.anchor === work.open);
  const elsewhere = [...work.groups.needs, ...work.groups.working].filter((c) => c.anchor !== work.open).reduce((n, c) => n + c.needs, 0);
  const tone = shown ? chipOf(shown, false).tone : "idle";
  return (
    <header className="work-switch">
      <button
        type="button"
        className="btn btn-sm work-switch-btn"
        aria-haspopup="true"
        aria-expanded={!!from}
        aria-label={`${title}: ${shown ? titleOf(shown) : "Main"}${elsewhere ? `, ${needsYou(elsewhere)} elsewhere` : ""}`}
        onClick={(e) => setFrom(from ? null : e.currentTarget)}
      >
        <span className={tone === "idle" ? "dot" : `dot dot-${tone}`} aria-hidden="true" />
        <b className="work-switch-title">{shown ? titleOf(shown) : "Main"}</b>
        {elsewhere > 0 && (
          <>
            <span className="faint small">· {needsYou(elsewhere)} elsewhere</span>
            <Badge count={elsewhere} says={needsYou(elsewhere)} tone="needs" />
          </>
        )}
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          <path d="M2 3.5l3 3 3-3" />
        </svg>
      </button>
      {from && (
        <Popover label={title} from={from} onClose={() => setFrom(null)} align="center" className="work-switch-list">
          <nav aria-label="Work channels">
            <WorkRows
              {...work}
              heads={false}
              onOpen={(anchor) => {
                work.onOpen(anchor);
                setFrom(null);
                from.focus();
              }}
            />
          </nav>
        </Popover>
      )}
    </header>
  );
}

/** Boss `base`'s work in the app sidebar of a narrow window, under its row
 *  while its conversation shows: main and its channels, nested. */
export function SideWork({ base, name }: { base: string; name: string }) {
  const narrow = useNarrowWindow();
  const inRooms = useDesk((s) => s.view === "rooms" && !s.activeRoom && !s.inbox);
  const active = useChat((s) => s.activeAgent === base);
  return narrow && inRooms && active ? <SideWorkOf base={base} name={name} /> : null;
}

/** SideWork while it shows: kept off every other boss's row. */
function SideWorkOf({ base, name }: { base: string; name: string }) {
  const { channels, groups } = useGroups(base);
  const working = useMemo(() => workingIn(channels ?? NO_CHANNELS), [channels]);
  const [anchor, open] = usePicked(base);
  const doneOpen = useUi((u) => !!u.workDoneOpen[base]);
  const setDoneOpen = useUi((u) => u.setWorkDoneOpen);
  if (!hasWork(groups)) return null;
  return (
    <li className="side-work">
      <nav aria-label={`${name}’s work`}>
        <WorkRows
          base={base}
          groups={groups}
          working={working}
          open={listedIn(channels ?? NO_CHANNELS, anchor ?? "")?.anchor ?? null}
          onOpen={open}
          doneOpen={doneOpen}
          onDone={(on) => setDoneOpen(base, on)}
          heads={false}
        />
      </nav>
    </li>
  );
}

/** DM `base` (`hub/agent`), shown as `main`, with its boss's Work list
 *  once the boss has work channels, kept read while it shows, and the
 *  channel picked there in main's place. In Rooms the list is a column
 *  (in the app sidebar, under the boss, in a narrow window) that ⌥↑ and
 *  ⌥↓ step through; in a grid's pane (`switcher`), a switcher at its top. */
export function WorkSplit({ base, main, switcher = false }: { base: string; main: ReactNode; switcher?: boolean }) {
  const { channels, groups } = useGroups(base);
  const agent = useChat((s) => s.roster.find((a) => agentKey(a) === base));
  const hub = useChat((s) => (agent ? s.hubs.find((h) => h.id === agent.hubId) : undefined));
  const loadChannels = useChat((s) => s.loadChannels);
  const [anchor, show] = usePicked(base);
  const narrow = useNarrowWindow();
  const doneOpen = useUi((u) => !!u.workDoneOpen[base]);
  const setDoneOpen = useUi((u) => u.setWorkDoneOpen);
  const pushed = useChat((s) => !!agent && !!s.hubFeatures[agent.hubId]?.has(FEATURES.channelsPushed));
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [archived, setArchived] = useState<WorkChannel[] | null>(null);
  const threadsOpen = useThreads((s) => s.open);
  const kept = !!channels;
  const every = pushed ? CHANNELS_PUSHED_EVERY_MS : BOSS_STATE_EVERY_MS;
  useEffect(
    () => (kept ? keepRead(`channels:${base}:${every}`, () => void loadChannels(base), followMoves(base), every) : undefined),
    [kept, base, loadChannels, every],
  );
  useEffect(() => {
    if (!archivedOpen || !agent || !hub) return;
    let current = true;
    fetchChannels(hub, agent.id, { archived: true }).then(
      (all) => current && setArchived(archivedIn(all ?? [])),
      () => current && setArchived((was) => was ?? []),
    );
    return () => {
      current = false;
    };
  }, [archivedOpen, agent, hub, channels]);
  const working = useMemo(() => workingIn(channels ?? NO_CHANNELS), [channels]);
  const open = anchor ? listedIn([...(channels ?? NO_CHANNELS), ...(archived ?? NO_CHANNELS)], anchor) : undefined;
  const shown = agent && hub && !(threadsOpen && !switcher) && (open || hasWork(groups));
  const step = (by: 1 | -1) => show(stepped(stepsOf(groups, doneOpen), open?.anchor ?? null, by));
  useAppShortcut("previousChannel", () => step(-1), !!shown && !switcher, { fromFields: "composers" });
  useAppShortcut("nextChannel", () => step(1), !!shown && !switcher, { fromFields: "composers" });
  const start = async (title: string) => {
    if (!agent || !hub) return;
    const conversation = await startChannel(hub, agent.id, title);
    await loadChannels(base);
    const made = useChat.getState().channels[base]?.find((c) => c.conversation === conversation);
    if (made) show(made.anchor);
  };
  const toggleArchived = () => {
    setArchived(null);
    setArchivedOpen(!archivedOpen);
  };
  const work: Work = { base, groups, working, open: open?.anchor ?? null, onOpen: show, doneOpen, onDone: (on) => setDoneOpen(base, on) };
  const pane = shown && open ? <ChannelPane key={open.anchor} base={base} agent={agent} hub={hub} c={open} /> : main;
  if (switcher)
    return (
      <div className="work-split work-split-pane">
        {shown && <WorkSwitcher {...work} title={`${agent.name}’s work`} />}
        {pane}
      </div>
    );
  return (
    <div className="work-split">
      {shown && !narrow && <WorkChannels {...work} name={agent.name} archived={archivedOpen ? archived : null} onArchived={toggleArchived} onStart={start} />}
      {pane}
    </div>
  );
}

/** DM `base` (`hub/agent`), shown as `children`, in a grid's pane: its
 *  boss's work behind a switcher at its top, the channel picked kept by
 *  the pane alone. */
export function PaneWork({ base, children }: { base: string; children: ReactNode }) {
  const [anchor, setAnchor] = useState<string | null>(null);
  const pick = useMemo<PanePick>(() => ({ base, anchor, open: setAnchor }), [base, anchor]);
  return (
    <PaneChannel.Provider value={pick}>
      <WorkSplit base={base} main={children} switcher />
    </PaneChannel.Provider>
  );
}
