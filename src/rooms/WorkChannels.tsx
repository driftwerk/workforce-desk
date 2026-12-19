import { memo, useEffect, useMemo, useState, type ReactNode } from "react";
import { fetchChannels, type WorkChannel } from "../chat/channels";
import { isRunning, useChat } from "../chat/store";
import { threadKey } from "../chat/thread";
import { agentKey, type Agent, type HubAccount } from "../chat/types";
import { useAppShortcut } from "../shortcuts/manager";
import { useUi } from "../shell/ui";
import { Badge, needsYou } from "../ui/Badge";
import { useUnreadDms } from "../unread/Marks";
import { useReads } from "../unread/reads";
import { followMoves, keepRead } from "./bossState";
import { DmThreadBody } from "./DmThread";
import { useDesk } from "../hub/store";
import { groupsOf, hasWork, jumpsOf, listedIn, rowOf, stepped, stepsOf, thinkingLine, workingIn, type ChannelRow, type Jump, type WorkGroups } from "./workList";

// A boss's Work list (DW-927): a column beside its conversation holding
// main and a channel for each piece of work, each its own conversation,
// live at once. Picking a row shows that conversation in place of main's.

const NO_CHANNELS: readonly WorkChannel[] = [];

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
  return shown && hasWork(groups) ? { jumps, go: (j) => useUi.getState().setChannel(shown, j.anchor) } : null;
};

/** What `key`'s conversation is doing while its own turn runs here. */
const useStep = (key: string): string | undefined =>
  useChat((s) => {
    const c = s.conversations[key];
    return isRunning(c) ? (c?.working?.step ?? "Thinking") : undefined;
  });

/** A row of the list: its dot, title, where it stands and its counts. */
function Row({ row, on, onPick }: { row: ChannelRow; on: boolean; onPick: (anchor: string) => void }) {
  return (
    <button
      type="button"
      className={`side-row work-row${on ? " on" : ""}${row.unread ? " unread" : ""}`}
      aria-current={on ? "true" : undefined}
      onClick={() => onPick(row.anchor)}
    >
      <span className={row.tone === "idle" ? "dot" : `dot dot-${row.tone}`} aria-hidden="true" />
      <span className="work-row-title">{row.title}</span>
      {row.needs > 0 && <Badge count={row.needs} says={needsYou(row.needs)} tone="needs" />}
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

/** Boss `base`'s Work list (`hub/agent`), with `open` the channel shown:
 *  ⌥↑ and ⌥↓ step through what it shows. */
function WorkChannels({
  base,
  name,
  groups,
  working,
  open,
  archived,
  onArchived,
}: {
  base: string;
  name: string;
  groups: WorkGroups;
  working: number;
  open: string | null;
  archived: readonly WorkChannel[] | null;
  onArchived: () => void;
}) {
  const setChannel = useUi((u) => u.setChannel);
  const [doneOpen, setDoneOpen] = useState(false);
  const pick = useMemo(() => (anchor: string) => setChannel(base, anchor), [base, setChannel]);
  const step = (by: 1 | -1) => setChannel(base, stepped(stepsOf(groups, doneOpen), open, by));
  useAppShortcut("previousChannel", () => step(-1), true, { fromFields: "composers" });
  useAppShortcut("nextChannel", () => step(1), true, { fromFields: "composers" });
  const rows = (list: readonly WorkChannel[]) =>
    list.map((c) => <ChannelRowOf key={c.anchor} base={base} c={c} working={working} on={open === c.anchor} onPick={pick} />);
  const group = (label: string, list: readonly WorkChannel[], head: ReactNode, shown = true) => (
    <div className="work-group" role="group" aria-label={label}>
      {head}
      {shown && rows(list)}
    </div>
  );
  return (
    <aside className="work-channels" aria-label={`${name}’s work`}>
      <header className="work-head">
        <h2>Work</h2>
      </header>
      <nav className="work-list" aria-label="Work channels">
        <div className="work-group">
          <MainRow base={base} on={open === null} onPick={() => setChannel(base, null)} />
        </div>
        {groups.needs.length > 0 && group("Needs you", groups.needs, <GroupHead name="Needs you" count={groups.needs.length} tone="needs" />)}
        {groups.working.length > 0 && group("Working", groups.working, <GroupHead name="Working" count={groups.working.length} />)}
        {groups.done.length > 0 &&
          group("Done", groups.done, <GroupHead name="Done" count={groups.done.length} fold={{ open: doneOpen, onToggle: () => setDoneOpen(!doneOpen) }} />, doneOpen)}
        {archived &&
          group(
            "Archived",
            archived,
            <>
              <GroupHead name="Archived" count={archived.length} />
              {!archived.length && <span className="work-empty faint small">Nothing archived.</span>}
            </>,
          )}
      </nav>
      <footer className="work-foot">
        <button type="button" className="side-row work-row" aria-expanded={!!archived} onClick={onArchived}>
          <span className="work-icon" aria-hidden="true">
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

/** Channel `c` of boss `base`, in place of its main conversation: its
 *  title, where it stands, the way back to main, and its conversation. */
function ChannelPane({ base, agent, hub, c, working }: { base: string; agent: Agent; hub: HubAccount; c: WorkChannel; working: number }) {
  const setChannel = useUi((u) => u.setChannel);
  const key = threadKey(base, c.anchor);
  const step = useStep(key);
  const read = useReads((s) => s.dms[key]);
  const row = rowOf(c, { step, read, working });
  return (
    <main className="room channel-pane" aria-label={row.title}>
      <header className="room-head">
        <span className="room-title">
          <span className="room-title-name">
            <span className="channel-hash" aria-hidden="true">
              #
            </span>
            <h1 className="display-lg">{row.title}</h1>
          </span>
          <span className={`small work-row-line${row.live ? ` work-row-${row.live}` : ""}`}>{row.line}</span>
        </span>
        <button type="button" className="btn btn-ghost channel-back" onClick={() => setChannel(base, null)}>
          Back to main
        </button>
      </header>
      <DmThreadBody agent={agent} hub={hub} parent={c.anchor} />
    </main>
  );
}

/** DM `base` (`hub/agent`), shown as `main`, with its boss's Work list
 *  beside it once the boss has work channels, kept read while it shows,
 *  and the channel picked there in main's place. */
export function WorkSplit({ base, main }: { base: string; main: ReactNode }) {
  const { channels, groups } = useGroups(base);
  const agent = useChat((s) => s.roster.find((a) => agentKey(a) === base));
  const hub = useChat((s) => (agent ? s.hubs.find((h) => h.id === agent.hubId) : undefined));
  const loadChannels = useChat((s) => s.loadChannels);
  const anchor = useUi((u) => u.channels[base]);
  const [archived, setArchived] = useState<WorkChannel[] | null>(null);
  const kept = !!channels;
  useEffect(() => (kept ? keepRead(`channels:${base}`, () => void loadChannels(base), followMoves(base)) : undefined), [kept, base, loadChannels]);
  const working = useMemo(() => workingIn(channels ?? NO_CHANNELS), [channels]);
  const open = anchor ? listedIn([...(channels ?? NO_CHANNELS), ...(archived ?? NO_CHANNELS)], anchor) : undefined;
  const shown = agent && hub && (open || hasWork(groups));
  const toggleArchived = () => {
    if (archived || !agent || !hub) return setArchived(null);
    fetchChannels(hub, agent.id, { archived: true }).then(
      (all) => setArchived((all ?? []).filter((c) => c.item !== null && c.state === "archived")),
      () => setArchived([]),
    );
  };
  return (
    <div className="work-split">
      {shown && (
        <WorkChannels
          base={base}
          name={agent.name}
          groups={groups}
          working={working}
          open={open?.anchor ?? null}
          archived={archived}
          onArchived={toggleArchived}
        />
      )}
      {shown && open ? <ChannelPane key={open.anchor} base={base} agent={agent} hub={hub} c={open} working={working} /> : main}
    </div>
  );
}
