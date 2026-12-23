import { DragDropProvider, DragOverlay, useDraggable, useDroppable } from "@dnd-kit/react";
import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ComponentType, type KeyboardEvent, type MouseEvent } from "react";
import { useChat } from "../chat/store";
import { agentKey } from "../chat/types";
import { useBoss } from "../crew/chargeStore";
import { over } from "../crew/plan";
import { plansOn, usePlans } from "../crew/planStore";
import { useLocalAgent } from "../overview/people";
import { useOverview } from "../overview/store";
import { requestFocus } from "../shell/focus";
import { useHost } from "../shell/host";
import { heldFor, waitsOnYou } from "../floor/background";
import { useNeedCounts } from "../floor/store";
import { agentItem, sessionItem } from "../groups/model";
import { PLUGINS, SENSORS, DragChip, MoreIcon, below, type Operation } from "../groups/rows";
import { useDesk, localSessions } from "../hub/store";
import type { Board as BoardT, SyncSystem, Ticket, TicketState } from "../hub/types";
import { useMinute } from "../floor/RightNow";
import { Menu, type MenuEntry } from "../ui/Menu";
import { leftFilterOf, syncStatus, targetWords } from "../hub/boardSync";
import { BoardDialog } from "./BoardDialogs";
import { PlansPanel } from "./PlansPanel";
import { LeftFilterShelf, SyncBar } from "./SyncBar";
import { hubNameOf, localSync, syncChoices, useSyncHubs, type SyncChoice } from "./syncStore";
import {
  type BoardAction,
  FILTERS,
  STATE_TITLE,
  anchored,
  byHand,
  sourceSortOf,
  planOfTickets,
  statesOf,
  columns,
  keyOf,
  keyTest,
  landing,
  lineAt,
  nudge,
  hasUpstreamOrder,
  orderOn,
  shelfLabel,
  sortedLanding,
  snoozed,
  waitingOnYou,
  type BoardFilter,
  type Column,
  type Over,
} from "./board";
import { NewTicket } from "./NewTicket";
import { TicketOpener } from "./opener";
import { shownBoard, useBoard } from "./store";
import { TicketCard } from "./TicketCard";
import { FACETS, facetChoices, pointsOf, type FacetId, type Facets } from "./facets";
import { OrderChip, sortedSaid } from "./OrderChip";
import { plansOpen, setBoardView, useBoardView } from "./views";
import type { TicketMove } from "../hub/types";
import { PLAN_MAX, adoptable, bossOfBoard, handover, pickedSaid, planAsk, whyNotAdoptable } from "./planFrom";

/** Whether a ticket's session or agent waits on the person, by the Floor's
 *  own rule (its needs, else the session's state). */
export const useWaiting = (): ((t: Ticket) => boolean) => {
  const sessions = useDesk((s) => localSessions(s.sessions));
  const needs = useNeedCounts();
  const localHub = useChat((s) => s.hubs.find((h) => h.local)?.id ?? null);
  return useCallback(
    (t: Ticket) => {
      const a = t.assignee;
      if (!a || t.state === "done" || t.state === "dropped") return false;
      if (a.kind === "session") {
        const s = sessions[a.id];
        return needs.has(sessionItem(a.id)) || (!!s && (waitsOnYou(s) || !!heldFor(s)));
      }
      return a.kind === "agent" && !!localHub && needs.has(agentItem({ hubId: localHub, id: a.id }));
    },
    [sessions, needs, localHub],
  );
};

/** The column a card dropped on `id` goes to the end of: a column's own
 *  area (`col:<state>`), or its tab in a narrow pane (`tab:<state>`); null
 *  for a card (it goes beside that card). */
export const columnDroppedOn = (id: string): TicketState | null => (id.startsWith("col:") || id.startsWith("tab:") ? (id.slice(4) as TicketState) : null);

/** Below this width (px) a board's pane shows a column at a time (kept in
 *  step with grids.css's container query, by grids/kinds.test.tsx). */
export const NARROW_PX = 520;

/** Below this width (px) of a board's body, its Plans panel lies over the
 *  columns (kept in step with board.css's `board-body` container query);
 *  above it, the panel narrows to leave the columns room. */
export const PANEL_OVERLAY_PX = 640;

/** Whether `el` is under `px` wide, as it resizes; while it can't be
 *  measured (no ResizeObserver), it's taken as narrow. */
const useNarrow = (el: HTMLElement | null, px = NARROW_PX): boolean => {
  const [narrow, setNarrow] = useState(true);
  useLayoutEffect(() => {
    if (!el || typeof ResizeObserver === "undefined") return;
    const measure = () => setNarrow(el.getBoundingClientRect().width < px);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [el, px]);
  return narrow;
};

/** Shift+wheel scrolls a pane's columns (which don't snap) sideways where
 *  the system left it vertical (`deltaX` 0, as on Windows); where it already turned it
 *  sideways (macOS), and for a trackpad's own sideways swipe, the browser
 *  scrolls them and this does nothing. */
export const useShiftWheel = (el: HTMLElement | null): void => {
  useEffect(() => {
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.shiftKey || e.ctrlKey || e.metaKey || e.deltaX !== 0 || e.deltaY === 0) return;
      if (el.scrollWidth <= el.clientWidth) return;
      // Columns that snap (the Board view's) are left to the browser, whose
      // steps snap column by column: a step of ours would be pulled back.
      const snap = getComputedStyle(el).scrollSnapType;
      if (snap && snap !== "none") return;
      // Lines and pages as pixels, roughly as a browser counts them.
      const by = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * el.clientWidth : e.deltaY;
      e.preventDefault();
      el.scrollBy({ left: by });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [el]);
};

/** Every ticket's state, worked out once for the board's cards. */
const States = createContext<ReadonlyMap<string, TicketState>>(new Map());
/** The plan each ticket is in (its id and goal), for the board's cards;
 *  with `show`, a card's plan chip shows that plan's card. */
const Plans = createContext<{ of: ReadonlyMap<string, { id: string; goal: string }>; show: ((plan: string) => void) | null }>({ of: new Map(), show: null });

/** Picking tickets for a plan, on the board in Desk's main area (never a
 *  grid's pane): which are picked, which can be, and picking or unpicking
 *  one; null where nothing is picked. */
interface Picks {
  /** The checkboxes are shown: the person is picking. */
  shown: boolean;
  picked: ReadonlySet<string>;
  can: (t: Ticket) => boolean;
  toggle: (t: Ticket) => void;
  /** Whether a click picks rather than opens (⌘ on macOS, Ctrl elsewhere). */
  picks: (e: MouseEvent) => boolean;
}
const PickContext = createContext<Picks | null>(null);

const KEYS: Record<string, "up" | "down" | "left" | "right"> = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right" };

/** What the Board view's header offers beyond the board itself: the
 *  board's menu (rename, delete, link to Jira, Linear or GitHub) with its dialogs,
 *  and minting a sync token. Handed in by Desk's main window (see
 *  board/chrome.tsx), so a grid's own window, whose board panes have no
 *  such header, never reaches what mints a token. */
export interface BoardChrome {
  entries: (board: BoardT, act: (a: BoardAction) => void) => MenuEntry[];
  Action: ComponentType<{ board: BoardT; action: BoardAction; onClose: () => void }>;
  NewToken: ComponentType<{ choice: SyncChoice; onClose: () => void }>;
}

/** A board shown in a grid's pane: which one, and its filter, which the
 *  pane's header shows. */
export interface BoardInPane {
  board: string;
  filter: BoardFilter;
  onFilter: (f: BoardFilter) => void;
  /** Opens a ticket, where this pane's window can show it. */
  openTicket: (id: string) => void;
}

/** The board: its five columns of tickets, filtered and searched; cards
 *  dragged (or moved with Alt+arrows) between and within columns. With
 *  `pane`, that board in a grid's pane: under the pane's header, which has
 *  its name and filter, its columns alone (and its sync while that has a
 *  problem); a narrow pane shows a column at a time, a short one counts. */
export function Board({ pane, chrome }: { pane?: BoardInPane; chrome?: BoardChrome } = {}) {
  const supported = useBoard((s) => s.supported);
  const board = useBoard((s) => (pane ? (s.boards[pane.board] ?? null) : shownBoard(s)));
  const boards = useBoard((s) => s.boards);
  const all = useBoard((s) => s.tickets);
  const fail = useDesk((s) => s.fail);
  const mainBoss = useBoss();
  const manager = useOverview((s) => s.manager);
  // Who plans its tickets: its group's own boss, else the main boss.
  const boss = bossOfBoard(board, manager, mainBoss);
  const bossAgent = useLocalAgent(boss?.id);
  const bossName = bossAgent?.name || boss?.name || "";
  const waiting = useWaiting();
  const platform = useHost((s) => s.platform);
  const now = useMinute();
  // The board's order, quick filter and (synced) own filters, kept for
  // each board across switching and restarts. A grid's pane has its own
  // filter, in its header, and no facet chips, so it filters by neither.
  const view = useBoardView(board?.id);
  const filter = pane?.filter ?? view.filter ?? "all";
  const setFilter = pane?.onFilter ?? ((f: BoardFilter) => board && setBoardView(board.id, { filter: f }));
  // Ids of its own: a grid can show more than one board.
  const uid = useId();
  const searchId = `${uid}-search`;
  // A pane under NARROW_PX wide shows a column at a time, with tabs: only
  // then are the tabs there (and take drops).
  const [paneRoot, setPaneRoot] = useState<HTMLDivElement | null>(null);
  const narrow = useNarrow(paneRoot);
  const [q, setQ] = useState("");
  const [shelfOpen, setShelfOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [naming, setNaming] = useState(false);
  const [acting, setActing] = useState<BoardAction | null>(null);
  const [newToken, setNewToken] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [said, setSaid] = useState("");
  // Tickets picked for a plan, and whether the board is picking; both go
  // with another board.
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    setPicking(false);
    setPicked(new Set());
  }, [board?.id]);
  const menuButton = useRef<HTMLButtonElement>(null);
  const cards = useRef(new Map<string, HTMLElement>());

  const mine = useMemo(() => (board ? Object.values(all).filter((t) => t.board === board.id) : []), [all, board]);
  // Issues that left the import filter wait on their own shelf, not in a
  // column, until the person keeps or drops them.
  const left = useMemo(() => leftFilterOf(mine), [mine]);
  const onBoard = useMemo(() => (left.length ? mine.filter((t) => !left.includes(t)) : mine), [mine, left]);
  // A synced board is synced at once when it's shown, and its hub's name
  // read for what its sync bar says.
  const synced = !!board?.sync;
  const upstream = hasUpstreamOrder(board?.sync);
  const order = orderOn(view.order, synced, upstream);
  // How the board there orders its issues: what "As on" sorts by.
  const ordering = board?.sync?.ordering ?? null;
  const priorities = board?.sync?.fields?.priorities;
  const source = useMemo(() => sourceSortOf(ordering ? { ordering, fields: { priorities } } : null), [ordering, priorities]);
  useEffect(() => {
    if (!board || !synced) return;
    void useSyncHubs.getState().load();
    void localSync()?.syncNow(board.id).catch(() => {});
  }, [board?.id, synced]);
  const pairedHubs = useChat((s) => s.hubs);
  const keptHubs = useSyncHubs((s) => s.hubs);
  const tokenFor = board?.sync?.via.kind === "hub" ? syncChoices(pairedHubs, keptHubs).find((c) => board.sync?.via.kind === "hub" && c.id === board.sync.via.hub) : undefined;
  // The boss's plans on this board, each read in full for its tickets.
  const plansAll = usePlans((s) => s.plans);
  const details = usePlans((s) => s.details);
  // A plan shows on its own board, and on any board whose tickets it took
  // on: every plan going is read in full, to know which those are, and a
  // finished or ended one once its panel shows the finished, or it is shown.
  const plans = useMemo(() => (board ? plansOn(plansAll, board.id, details) : []), [plansAll, board, details]);
  const [finished, setFinished] = useState(false);
  const planShown = useBoard((s) => s.plan);
  useEffect(() => {
    for (const p of Object.values(plansAll))
      if ((!over(p) || finished || p.id === planShown) && !usePlans.getState().details[p.id]) void usePlans.getState().fetch(p.id);
  }, [plansAll, finished, planShown]);
  // The tickets in any plan, wherever the plan shows: none of them can be
  // taken on by another.
  const inAnyPlan = useMemo(
    () => planOfTickets(Object.values(details).filter((d) => plansAll[d.id]?.state !== "dropped" && d.state !== "dropped")),
    [details, plansAll],
  );
  // The plan shown, kept by the store so a plan's card in the boss's DM
  // (Open on board) can show it here. A grid's pane has no header to show
  // it in, so it shows every plan's tickets.
  const setPlan = useBoard((s) => s.showPlan);
  const plan = !pane && planShown && plans.some((p) => p.id === planShown) ? planShown : null;
  // An ended plan's tickets are no longer its own, but while it's shown.
  const kept = useMemo(() => plans.filter((p) => p.state !== "dropped" || p.id === plan), [plans, plan]);
  const ticketPlans = useMemo(() => planOfTickets(kept.map((p) => details[p.id]).filter((d) => !!d)), [kept, details]);
  const planTickets = useMemo(() => (plan ? new Set([...ticketPlans].filter(([, p]) => p === plan).map(([t]) => t)) : null), [plan, ticketPlans]);
  const planNames = useMemo(() => new Map(plans.map((p) => [p.id, p.goal])), [plans]);
  const planChips = useMemo(
    () => ({ of: new Map([...ticketPlans].map(([t, p]) => [t, { id: p, goal: planNames.get(p) ?? "" }])), show: pane ? null : setPlan }),
    [ticketPlans, planNames, pane, setPlan],
  );
  // The Plans panel, open or closed as the person left it on this board. A
  // plan chosen (here, from a ticket's chip, or the DM's Open on board)
  // opens it and keeps it open, so what filters the board stays in sight.
  const [bodyEl, setBodyEl] = useState<HTMLDivElement | null>(null);
  const overlay = useNarrow(bodyEl, PANEL_OVERLAY_PX);
  const panelOpen = !pane && !!board && plansOpen(view, plans.some((p) => !over(p)), overlay);
  const setPanel = (on: boolean) => board && setBoardView(board.id, { plans: on });
  useEffect(() => {
    if (plan && board && view.plans !== true) setBoardView(board.id, { plans: true });
  }, [plan, board?.id]);
  const plansButton = useRef<HTMLButtonElement>(null);
  const panelId = `${uid}-plans`;
  // Opened from its button over the columns, focus moves into it.
  const focusOnOpen = useRef(false);
  useEffect(() => {
    if (panelOpen && focusOnOpen.current) document.getElementById(panelId)?.focus();
    focusOnOpen.current = false;
  }, [panelOpen, panelId]);
  const togglePanel = () => {
    focusOnOpen.current = !panelOpen && overlay;
    setPanel(!panelOpen);
  };
  const closePanel = () => {
    setPanel(false);
    plansButton.current?.focus();
  };
  // Who the person is on the board's Jira, Linear or GitHub, for Mine.
  const me = board?.sync?.me ?? null;
  // A synced board's own filters (epic, type, sprint; cycle, project,
  // label), kept with the board's view.
  // Only the facets its Jira, Linear or GitHub has chips for: one kept from before
  // a relink would filter with no chip to clear it.
  const system = board?.sync?.system ?? null;
  const facets = useMemo(
    () => (!pane && system && view.facets ? Object.fromEntries(FACETS[system].flatMap((f) => (view.facets?.[f.id] ? [[f.id, view.facets[f.id]]] : []))) : undefined),
    [pane, system, view.facets],
  ) as Facets | undefined;
  const setFacet = (id: FacetId, v: string | undefined) => {
    if (!board) return;
    const { [id]: _was, ...rest } = facets ?? {};
    setBoardView(board.id, { facets: v ? { ...rest, [id]: v } : rest });
  };
  const cols = useMemo(
    () => columns(onBoard, { filter, q, now, waiting, plan: planTickets, me, facets, order, source }),
    [onBoard, filter, q, now, waiting, planTickets, me, facets, order, source],
  );
  const counts = useMemo(() => columns(onBoard, { filter: "all", q: "", now, waiting }), [onBoard, now, waiting]);
  // Each chip counts the cards it would show, as the search and plan
  // leave them.
  // What waits on the person, whatever is filtered or searched: a short
  // pane's count.
  const waitingCount = mine.filter((t) => !snoozed(t, now) && waitingOnYou(t, waiting)).length;
  const chipCounts = useMemo(() => {
    const shown = (f: BoardFilter) => columns(onBoard, { filter: f, q, now, waiting, plan: planTickets, me, facets }).reduce((n, c) => n + c.cards.length, 0);
    return { mine: shown("mine"), unassigned: shown("unassigned"), waiting: shown("waiting") } as Partial<Record<BoardFilter, number>>;
  }, [onBoard, q, now, waiting, planTickets, me, facets]);

  const states = useMemo(() => statesOf(all), [all]);
  const hand = byHand(order, source);

  // Picking tickets for a plan: only those not started yet and in no plan.
  const canPick = useCallback((t: Ticket) => adoptable(t, inAnyPlan), [inAnyPlan]);
  const togglePick = useCallback(
    (t: Ticket) => {
      if (!picked.has(t.id) && !canPick(t)) return setSaid(`${whyNotAdoptable(t, inAnyPlan) ?? "It can't be planned"}: a plan takes on only tickets not started yet`);
      const next = new Set(picked);
      if (!next.delete(t.id)) next.add(t.id);
      setPicked(next);
      setPicking(true);
      setSaid(`${t.key ?? "The ticket"} ${next.has(t.id) ? "picked" : "unpicked"}: ${next.size} picked for a plan`);
    },
    [picked, canPick, inAnyPlan],
  );
  const picks = useMemo<Picks | null>(
    () =>
      pane
        ? null
        : {
            shown: picking || picked.size > 0,
            picked,
            can: canPick,
            toggle: togglePick,
            picks: (e) => (platform === "macos" ? e.metaKey : e.ctrlKey) && !e.altKey && !e.shiftKey,
          },
    [pane, picking, picked, canPick, togglePick, platform],
  );
  // What the board shows now (its filter, facets, plan and search), on
  // every page of its columns, that a plan could take on.
  const shownCanPick = useMemo(() => cols.flatMap((c) => c.cards).filter(canPick), [cols, canPick]);
  // What's picked, in the board's order.
  const pickedTickets = useMemo(() => counts.flatMap((c) => [...c.cards, ...c.shelf]).filter((t) => picked.has(t.id)), [counts, picked]);
  const handed = useMemo(() => handover(pickedTickets, inAnyPlan), [pickedTickets, inAnyPlan]);
  const bossKey = bossAgent ? agentKey(bossAgent) : null;
  const planWhy = !boss ? "This board’s group has no boss to plan it" : !bossKey ? `Desk hasn’t read ${bossName || "its boss"} yet: try again in a moment` : null;
  const stopPicking = () => {
    setPicking(false);
    setPicked(new Set());
  };
  /** Hands what's picked to the boss: its DM opens with the ask in its
   *  composer, for the person to read over and send. Nothing is sent. */
  const makePlan = () => {
    if (!board || !bossKey || handed.tickets.length === 0) return;
    requestFocus(`agent:${bossKey}`, planAsk(board, handed));
    // Rooms, on the DM: not a room or the unread left open there.
    void useDesk.getState().openRoom(null);
    useChat.getState().openDm(bossKey);
    stopPicking();
  };
  /** What a drag up or down says in a sorted order: the card keeps its
   *  sorted place. */
  const sorted = () => setSaid(sortedSaid(order, board?.sync?.system ?? null, ordering, upstream));
  const move = (id: string, shown: TicketMove) => {
    const t = all[id];
    // Placed in the whole column, whatever the filter hides: among its
    // neighbours as the board shows them when cards move by hand, else at
    // the end of the column's hand order (it shows in its sorted place).
    const mv = hand ? anchored(shown, mine, id, order, source) : anchored({ state: shown.state }, mine, id);
    useBoard
      .getState()
      .move(id, mv)
      .then(() => {
        const after = useBoard.getState().tickets[id];
        if (t && after) setSaid(`${t.key ?? "The ticket"} is in ${STATE_TITLE[after.state]}`);
        requestAnimationFrame(() => cards.current.get(id)?.focus());
      })
      .catch(fail);
  };

  const onCardKey = (t: Ticket, e: KeyboardEvent<HTMLElement>) => {
    // X picks it for a plan, or unpicks it.
    if (picks && e.key.toLowerCase() === "x" && !e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
      e.preventDefault();
      return picks.toggle(t);
    }
    const dir = e.altKey && !e.metaKey && !e.ctrlKey ? KEYS[e.key] : undefined;
    if (!dir) return;
    e.preventDefault();
    if (t.state === "dropped") return setSaid(`${t.key ?? "It"} is dropped: Bring it back from its panel first`);
    if (!hand && (dir === "up" || dir === "down")) return sorted();
    const mv = nudge(cols, t.id, dir);
    if (!mv) return setSaid(dir === "up" ? "Already at the top" : dir === "down" ? "Already at the bottom" : dir === "left" ? "Already in the first column" : "Already in the last column");
    move(t.id, mv);
  };

  // Enter on a typed key opens that ticket, whichever board it is on.
  const openTyped = () => {
    const isKey = keyTest(q);
    if (!isKey) return;
    const found = Object.values(all).find((t) => isKey(t.key));
    if (found) {
      useBoard.getState().show(found.board);
      useBoard.getState().openTicket(found.id);
    } else setSaid(`There's no ${keyOf(q) ?? q.trim()}`);
  };

  if (pane && !board) return <BoardPaneNote supported={supported} />;

  if (supported === false)
    return (
      <main className="board" aria-label="Board">
        <header className="screen-head board-head">
          <h1 className="display">Board</h1>
        </header>
        <p className="empty muted">This version of Desk has no board yet. Update Desk to keep tickets here.</p>
      </main>
    );

  // Still reading: never "make one" over boards that are there.
  if (!board && supported === null)
    return (
      <main className="board" aria-label="Board">
        <header className="screen-head board-head">
          <h1 className="display">Board</h1>
        </header>
        <p className="empty faint">Reading the board…</p>
      </main>
    );

  if (!board)
    return (
      <main className="board" aria-label="Board">
        <header className="screen-head board-head">
          <h1 className="display">Board</h1>
        </header>
        <section className="floor-card board-empty">
          <h2 className="floor-card-title">Keep a board of tickets</h2>
          <p className="muted small">
            Tickets are work you hand to sessions and agents: each has a key like ACM-12, what it needs first, and its history. Sessions can move their own tickets as they go.
          </p>
          <div>
            <button type="button" className="btn btn-signal" onClick={() => setNaming(true)}>
              Make a board
            </button>
          </div>
        </section>
        {naming && <BoardDialog onClose={() => setNaming(false)} />}
      </main>
    );

  const menuEntries: MenuEntry[] = [
    ...Object.values(boards)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((b) => ({ kind: "item" as const, label: b.name, checked: b.id === board.id, onSelect: () => useBoard.getState().show(b.id) })),
    { kind: "separator" },
    { kind: "item", label: "New board…", onSelect: () => setNaming(true) },
    ...(chrome?.entries(board, setActing) ?? []),
    { kind: "separator" },
    planWhy
      ? { kind: "item", label: "Make a plan…", hint: planWhy, disabled: true, onSelect: () => {} }
      : { kind: "item", label: "Make a plan…", hint: `pick tickets for ${bossName}`, onSelect: () => setPicking(true) },
  ];

  const columnsShown = (
    <States.Provider value={states}>
      <Plans.Provider value={planChips}>
        <PickContext.Provider value={picks}>
          <TicketOpener.Provider value={pane?.openTicket ?? ((id) => useBoard.getState().openTicket(id))}>
            <Columns
              cols={cols}
              counts={counts}
              all={all}
              waiting={waiting}
              shelfOpen={shelfOpen}
              onShelf={() => setShelfOpen((o) => !o)}
              onMove={move}
              byHand={hand}
              onSorted={sorted}
              onCardKey={onCardKey}
              register={(id, el) => (el ? cards.current.set(id, el) : cards.current.delete(id))}
              ids={uid}
              tabs={!!pane && narrow}
              system={board.sync?.system ?? null}
            />
          </TicketOpener.Provider>
        </PickContext.Provider>
      </Plans.Provider>
    </States.Provider>
  );
  const live = (
    <p className="sr-only" aria-live="polite">
      {said}
    </p>
  );

  if (pane)
    return (
      <TicketOpener.Provider value={pane.openTicket}>
        <div ref={setPaneRoot} className="board board-in-pane" aria-label={`Board ${board.name}`}>
          {board.sync && <PaneSync board={board} now={now} />}
          <LeftFilterShelf key={`left:${board.id}`} board={board} tickets={left} />
          {columnsShown}
          <BoardShort counts={counts} waiting={waitingCount} />
          {live}
        </div>
      </TicketOpener.Provider>
    );

  return (
    <main className="board" aria-label="Board">
      <header className="screen-head board-head">
        <h1 className="display">{/board$/i.test(board.name) ? board.name : `${board.name} board`}</h1>
        <span className="floor-time">{[board.prefix ?? (board.sync ? targetWords(board.sync.system, board.sync.target) : null), bossName ? `run by ${bossName}` : null].filter(Boolean).join(" · ")}</span>
        <button
          ref={menuButton}
          type="button"
          className="icon-btn-sm"
          aria-label="Boards"
          aria-haspopup="menu"
          title="Other boards, rename, delete, link to Jira, Linear or GitHub, make a plan"
          onClick={(e) => setMenu(below(e.currentTarget))}
        >
          <MoreIcon />
        </button>
        <span className="board-head-gap" />
        <div className="search-filters" role="group" aria-label="Show">
          {FILTERS.map((f) => (
            <button key={f.id} type="button" className="chip-btn" aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>
              {f.label}
              {(chipCounts[f.id] ?? 0) > 0 ? ` · ${chipCounts[f.id]}` : ""}
            </button>
          ))}
        </div>
        {board.sync && <FacetChips system={board.sync.system} tickets={onBoard} facets={facets} onChange={setFacet} />}
        {kept.length > 0 && (
          <select className="pc-engine board-plan" aria-label="Plan" value={plan ?? ""} onChange={(e) => setPlan(e.target.value || null)}>
            <option value="">Plan: all</option>
            {kept.map((p) => (
              <option key={p.id} value={p.id}>
                Plan: {p.goal}
              </option>
            ))}
          </select>
        )}
        <button
          ref={plansButton}
          type="button"
          className="chip-btn"
          aria-pressed={panelOpen}
          aria-controls={panelOpen ? panelId : undefined}
          title={panelOpen ? "Hide the board's plans" : "Show the board's plans"}
          onClick={togglePanel}
        >
          Plans
        </button>
        <OrderChip order={order} system={board.sync?.system ?? null} ordering={ordering} upstream={upstream} onChange={(o) => setBoardView(board.id, { order: o })} />
        <label className="sr-only" htmlFor={searchId}>
          Search tickets
        </label>
        <input
          id={searchId}
          className="board-search"
          value={q}
          placeholder={board.sync?.system === "github" ? "Search or web#12" : `Search or ${board.prefix ?? board.sync?.target ?? "ACM"}-12`}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") openTyped();
            else if (e.key === "Escape" && q) {
              e.preventDefault();
              setQ("");
            }
          }}
        />
        <button type="button" className="btn btn-signal" onClick={() => setAdding(true)}>
          New ticket
        </button>
      </header>
      {/* Keyed apart: siblings sharing a key leave the old board's bar behind
          on every switch, stacking another board's sync above this one. */}
      {board.sync && (
        <SyncBar
          key={`sync:${board.id}`}
          board={board}
          now={now}
          onToken={tokenFor && chrome ? () => setNewToken(true) : undefined}
          orderWhy={order === "source" && !hand ? sortedSaid(order, board.sync.system, ordering, upstream) : null}
        />
      )}
      <LeftFilterShelf key={`left:${board.id}`} board={board} tickets={left} />
      {picks?.shown && (
        <PickBar
          picked={picked.size}
          handed={handed}
          shown={shownCanPick.length}
          more={shownCanPick.filter((t) => !picked.has(t.id)).length}
          boss={bossName}
          why={planWhy}
          mac={platform === "macos"}
          onAll={() => {
            setPicked(new Set([...picked, ...shownCanPick.map((t) => t.id)]));
            setSaid(`${new Set([...picked, ...shownCanPick.map((t) => t.id)]).size} picked for a plan`);
          }}
          onClear={() => setPicked(new Set())}
          onCancel={stopPicking}
          onPlan={makePlan}
        />
      )}
      <div ref={setBodyEl} className="board-body">
        <div className="board-stage">{columnsShown}</div>
        {panelOpen && (
          <PlansPanel
            id={panelId}
            board={board.id}
            plans={plans}
            shown={plan}
            finished={finished}
            onFinished={setFinished}
            onNew={() => setPicking(true)}
            newWhy={planWhy}
            overlay={overlay}
            onClose={closePanel}
          />
        )}
      </div>
      {live}
      {menu && (
        <Menu
          label="Boards"
          at={menu}
          entries={menuEntries}
          onClose={(refocus) => {
            if (refocus) menuButton.current?.focus();
            setMenu(null);
          }}
        />
      )}
      {adding && <NewTicket board={board} onClose={() => setAdding(false)} />}
      {naming && <BoardDialog onClose={() => setNaming(false)} />}
      {acting && chrome && <chrome.Action board={board} action={acting} onClose={() => setActing(null)} />}
      {newToken && tokenFor && chrome && <chrome.NewToken choice={tokenFor} onClose={() => setNewToken(false)} />}
    </main>
  );
}

/** The five columns, as one drag-and-drop area. */
/** How many cards a column draws at first, and each "Show more" adds. */
export const CARD_PAGE = 80;

function Columns({
  cols: every,
  counts,
  all,
  waiting,
  shelfOpen,
  onShelf,
  onMove,
  byHand: hand,
  onSorted,
  onCardKey,
  register,
  ids,
  tabs = false,
  system,
}: {
  /** Whether a drag up or down moves a card (the board's order is by
   *  hand); else a drop only changes its column, and one in its own column
   *  says why it didn't move (`onSorted`). */
  byHand: boolean;
  onSorted: () => void;
  /** What its element ids start with. */
  ids: string;
  /** The board's Jira, Linear or GitHub, when it is synced. */
  system: SyncSystem | null;
  /** Column tabs, for a pane too narrow for every column (which then
   *  shows the one picked): each takes a card dropped on it. */
  tabs?: boolean;
  cols: Column[];
  /** The columns unfiltered, for their counts. */
  counts: Column[];
  all: Readonly<Record<string, Ticket>>;
  waiting: (t: Ticket) => boolean;
  shelfOpen: boolean;
  onShelf: () => void;
  onMove: (id: string, mv: TicketMove) => void;
  onCardKey: (t: Ticket, e: KeyboardEvent<HTMLElement>) => void;
  register: (id: string, el: HTMLElement | null) => void;
}) {
  const [line, setLine] = useState<{ state: TicketState; before: string | null } | null>(null);
  // The column a narrow pane shows, until one is picked: what's being done,
  // else what's next, else the first with cards.
  const [picked, setPicked] = useState<TicketState | null>(null);
  const has = (state: TicketState) => every.some((c) => c.state === state && c.cards.length > 0);
  const on = picked ?? (has("doing") ? "doing" : has("todo") ? "todo" : (every.find((c) => c.cards.length)?.state ?? every[0]?.state ?? null));
  const dragged = useRef(false);
  const [colsEl, setColsEl] = useState<HTMLDivElement | null>(null);
  useShiftWheel(colsEl);
  // A column of hundreds draws its first cards, and the rest a page at a
  // time: drops land among what is drawn.
  const [limits, setLimits] = useState<Partial<Record<TicketState, number>>>({});
  const cols = useMemo(() => every.map((c) => ({ ...c, cards: c.cards.slice(0, limits[c.state] ?? CARD_PAGE) })), [every, limits]);
  const overOf = (op: Operation): Over | null => {
    const { source, target } = op;
    if (!source || !target || source.type !== "ticket") return null;
    const id = String(target.id);
    const column = columnDroppedOn(id);
    if (column) return { column };
    const rect = target.element?.getBoundingClientRect();
    return { card: id, upper: rect ? op.position.current.y < rect.top + rect.height / 2 : true };
  };
  const show = (op: Operation) => {
    const over = overOf(op);
    const next = over ? lineAt(cols, over) : null;
    setLine((was) => (was?.state === next?.state && was?.before === next?.before ? was : next));
  };
  return (
    <DragDropProvider
      sensors={SENSORS}
      plugins={PLUGINS}
      onDragMove={(e) => show(e.operation)}
      onDragOver={(e) => show(e.operation)}
      onDragEnd={(e) => {
        const source = e.operation.source;
        const over = e.canceled ? null : overOf(e.operation);
        setLine(null);
        dragged.current = true;
        setTimeout(() => (dragged.current = false), 0);
        if (!source || !over) return;
        const id = String(source.id);
        if (!hand) {
          // Sorted: the card goes to the column it was dropped in, in its
          // sorted place; dropped in its own, it stays and the board says why.
          const t = all[id];
          const mv = t ? sortedLanding(cols, t, over) : null;
          if (mv === "sorted") return onSorted();
          if (mv) onMove(id, mv);
          return;
        }
        const mv = landing(cols, id, over);
        if (mv) onMove(id, mv);
      }}
    >
      {tabs && (
        <div className="board-tabs" role="tablist" aria-label="Column">
          {cols.map((c, i) => (
            <ColumnTab
              key={c.state}
              col={c}
              count={counts[i]!.cards.length + counts[i]!.shelf.length}
              on={on === c.state}
              over={line?.state === c.state}
              panel={`${ids}-col-${c.state}`}
              onPick={() => setPicked(c.state)}
            />
          ))}
        </div>
      )}
      <div ref={setColsEl} className="board-cols">
        {cols.map((c, i) => (
          <ColumnView
            key={c.state}
            ids={ids}
            system={system}
            on={on === c.state}
            col={c}
            count={counts[i]!.cards.length + counts[i]!.shelf.length}
            all={all}
            waiting={waiting}
            line={hand && line?.state === c.state ? line.before : undefined}
            hidden={every[i]!.cards.length - c.cards.length}
            onMore={() => setLimits((l) => ({ ...l, [c.state]: (l[c.state] ?? CARD_PAGE) + CARD_PAGE }))}
            shelfOpen={shelfOpen}
            onShelf={onShelf}
            dragged={dragged}
            onCardKey={onCardKey}
            register={register}
          />
        ))}
      </div>
      <DragOverlay dropAnimation={null}>{(source) => <DragChip mono>{all[String(source.id)]?.key ?? "Ticket"}</DragChip>}</DragOverlay>
    </DragDropProvider>
  );
}

/** A column's tab, in a narrow pane: picks the column shown, and takes a
 *  card dropped on it to the end of that column. */
function ColumnTab({ col, count, on, over, panel, onPick }: { col: Column; count: number; on: boolean; over: boolean; panel: string; onPick: () => void }) {
  const el = useRef<HTMLButtonElement | null>(null);
  useDroppable({ id: `tab:${col.state}`, type: "column", accept: "ticket", element: el, collisionPriority: 2 });
  return (
    <button
      ref={el}
      type="button"
      role="tab"
      aria-selected={on}
      aria-controls={panel}
      className={`board-tab ${over ? "board-tab-over" : ""}`}
      onClick={onPick}
    >
      {count > 0 ? `${col.title} ${count}` : col.title}
    </button>
  );
}

/** Picking tickets for a plan, in a band under the board's header as its
 *  sync is: how many are picked, what is handed over (only tickets not
 *  started yet, at most PLAN_MAX), and Make a plan…, which hands them to
 *  the boss in its DM. */
function PickBar({
  picked,
  handed,
  shown,
  more,
  boss,
  why,
  mac,
  onAll,
  onClear,
  onCancel,
  onPlan,
}: {
  picked: number;
  handed: ReturnType<typeof handover>;
  /** How many of what the board shows now can be picked, and how many of
   *  those aren't yet. */
  shown: number;
  more: number;
  boss: string;
  /** Why no plan can be made here; none when one can. */
  why: string | null;
  mac: boolean;
  onAll: () => void;
  onClear: () => void;
  onCancel: () => void;
  onPlan: () => void;
}) {
  const n = handed.tickets.length;
  const notes = pickedSaid(handed);
  return (
    <div className="board-sync board-pick" role="group" aria-label="Pick tickets for a plan">
      <span className={picked ? "chip board-sync-chip board-pick-chip" : "chip board-sync-chip"}>{picked ? `${picked} picked` : "Picking"}</span>
      <span className="board-sync-words" role="status">
        {why ? (
          <span className="state-blocked">{why}.</span>
        ) : picked ? (
          <>
            {n > 0 ? `${n === 1 ? "One ticket goes" : `${n} tickets go`} to ${boss || "the boss"} to plan, each taken on as it is.` : "None of what’s picked can be planned now."}
            {notes.map((line) => (
              <span key={line} className={line.startsWith("A plan") ? "board-pick-over" : undefined}>
                {" "}
                {line}
              </span>
            ))}
          </>
        ) : (
          `Tick tickets, or ${mac ? "⌘" : "Ctrl"}-click them, for ${boss || "the boss"} to plan.`
        )}
        <span className="faint"> Only tickets not started yet can be: in Backlog or To do, no session or agent on them, in no plan. Up to {PLAN_MAX} in a plan.</span>
      </span>
      <span className="board-sync-actions">
        {more > 0 && (
          <button type="button" className="btn btn-sm" onClick={onAll} title="Pick everything the board shows now, as filtered and searched, that isn’t started yet">
            Pick all shown · {shown}
          </button>
        )}
        {picked > 0 && (
          <button type="button" className="btn btn-sm" onClick={onClear}>
            Clear
          </button>
        )}
        <button type="button" className="btn btn-sm" onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          className="btn btn-sm btn-signal"
          disabled={!!why || n === 0}
          title={why ?? (n === 0 ? "Pick a ticket not started yet first" : `Open ${boss}’s DM with the plan asked for, to read over and send`)}
          onClick={onPlan}
        >
          Make a plan…
        </button>
      </span>
    </div>
  );
}

/** A board in a short pane: how many tickets each column has, and how
 *  many wait on you. */
function BoardShort({ counts, waiting }: { counts: Column[]; waiting: number }) {
  const shown = counts.filter((c) => c.state === "todo" || c.state === "doing" || c.state === "review");
  return (
    <ul className="board-short" aria-label="Counts">
      {shown.map((c) => (
        <li key={c.state} className="board-short-tile">
          <span className="board-short-label">{c.title}</span>
          <span className="board-short-n display">{c.cards.length + c.shelf.length}</span>
        </li>
      ))}
      <li className={`board-short-tile ${waiting ? "board-short-waiting" : ""}`}>
        <span className="board-short-label">Waiting on me</span>
        <span className="board-short-n display">{waiting}</span>
      </li>
    </ul>
  );
}

/** A board in a pane says its sync in the pane's header while it's well;
 *  here, only once it isn't (paused, or a problem), with what to do. */
function PaneSync({ board, now }: { board: BoardT; now: number }) {
  const kept = useSyncHubs((s) => s.hubs);
  const paired = useChat((s) => s.hubs);
  if (!board.sync || syncStatus(board, hubNameOf(board.sync.via, kept, paired))?.kind === "synced") return null;
  return <SyncBar key={board.id} board={board} now={now} />;
}

/** In place of a pane's board that isn't there (yet, or any more). */
function BoardPaneNote({ supported }: { supported: boolean | null }) {
  return (
    <div className="pane-note">
      <p className="muted small">
        {supported === false
          ? "This version of Desk keeps no boards. Update Desk to keep tickets here."
          : supported === null
            ? "Reading the board…"
            : "This board is no longer on this computer."}
      </p>
    </div>
  );
}

function ColumnView({
  ids,
  on,
  col,
  count,
  all,
  waiting,
  line,
  hidden,
  onMore,
  shelfOpen,
  onShelf,
  dragged,
  onCardKey,
  register,
  system,
}: {
  ids: string;
  system: SyncSystem | null;
  /** The column a narrow pane shows. */
  on: boolean;
  col: Column;
  count: number;
  all: Readonly<Record<string, Ticket>>;
  waiting: (t: Ticket) => boolean;
  /** Where the drop line is: before that card, at the end (null), or none. */
  line: string | null | undefined;
  /** Its cards not drawn yet, and drawing the next page of them. */
  hidden: number;
  onMore: () => void;
  shelfOpen: boolean;
  onShelf: () => void;
  dragged: { current: boolean };
  onCardKey: (t: Ticket, e: KeyboardEvent<HTMLElement>) => void;
  register: (id: string, el: HTMLElement | null) => void;
}) {
  const area = useRef<HTMLElement | null>(null);
  useDroppable({ id: `col:${col.state}`, type: "column", accept: "ticket", element: area, collisionPriority: 0 });
  const titleId = `${ids}-col-${col.state}-title`;
  // A synced column adds up its open cards' points (Linear's estimates):
  // Done's would only grow.
  const points = system && col.state !== "done" ? pointsOf(col.cards) : 0;
  return (
    <section ref={area} id={`${ids}-col-${col.state}`} className={`floor-card board-col ${on ? "board-col-on" : ""}`} aria-labelledby={titleId}>
      <div className="board-col-head">
        <h2 id={titleId} className="ov-label muted">
          {col.title}
        </h2>
        <span className={system ? "board-col-sum" : "floor-time"} aria-label={`${count} ticket${count === 1 ? "" : "s"}${points ? `, ${points} points` : ""}`}>
          {count}
          {points ? (system === "linear" ? ` · ${points}` : ` · ${points} pts`) : ""}
        </span>
      </div>
      <ul className="board-cards" aria-labelledby={titleId}>
        {col.cards.map((t) => (
          <DraggableCard key={t.id} ticket={t} all={all} waiting={waiting(t)} lineBefore={line === t.id} dragged={dragged} onKey={onCardKey} register={register} />
        ))}
        {line === null && <li className="drop-line" aria-hidden="true" />}
        {hidden > 0 && (
          <li>
            <button type="button" className="link board-more" onClick={onMore}>
              Show {Math.min(hidden, CARD_PAGE)} more of {hidden}
            </button>
          </li>
        )}
        {col.shelf.length > 0 && (
          <li>
            <button type="button" className="link board-shelf" aria-expanded={shelfOpen} onClick={onShelf}>
              {shelfLabel(col.shelf.length, shelfOpen)}
            </button>
          </li>
        )}
        {shelfOpen && col.shelf.map((t) => <DraggableCard key={t.id} ticket={t} all={all} waiting={false} lineBefore={false} dragged={dragged} onKey={onCardKey} register={register} settled />)}
      </ul>
    </section>
  );
}

function DraggableCard({
  ticket,
  all,
  waiting,
  lineBefore,
  dragged,
  onKey,
  register,
  settled = false,
}: {
  ticket: Ticket;
  all: Readonly<Record<string, Ticket>>;
  waiting: boolean;
  lineBefore: boolean;
  dragged: { current: boolean };
  onKey: (t: Ticket, e: KeyboardEvent<HTMLElement>) => void;
  register: (id: string, el: HTMLElement | null) => void;
  settled?: boolean;
}) {
  const el = useRef<HTMLButtonElement | null>(null);
  const states = useContext(States);
  const plans = useContext(Plans);
  const plan = plans.of.get(ticket.id);
  const showPlan = plans.show;
  const openTicket = useContext(TicketOpener);
  const picks = useContext(PickContext);
  const pick = picks && !settled && (picks.picked.has(ticket.id) || picks.can(ticket)) ? { picked: picks.picked.has(ticket.id), shown: picks.shown, toggle: () => picks.toggle(ticket) } : undefined;
  // A dropped ticket comes back by Bring it back, never by landing in a column.
  const drag = useDraggable({ id: ticket.id, type: "ticket", element: el, disabled: ticket.state === "dropped" });
  useDroppable({ id: ticket.id, type: "ticket", accept: "ticket", element: el, collisionPriority: 1 });
  return (
    <>
      {lineBefore && <li className="drop-line" aria-hidden="true" />}
      <li className={drag.isDragSource ? "ghost" : undefined}>
        <TicketCard
          ticket={ticket}
          all={all}
          states={states}
          waiting={waiting}
          settled={settled}
          plan={plan?.goal}
          onPlan={plan && showPlan ? () => showPlan(plan.id) : undefined}
          buttonRef={(b) => {
            el.current = b;
            register(ticket.id, b);
          }}
          pick={pick}
          onOpen={(e) => {
            if (dragged.current) return;
            // ⌘-click (Ctrl-click elsewhere) picks it for a plan.
            if (picks && e && picks.picks(e)) {
              e.preventDefault();
              return picks.toggle(ticket);
            }
            openTicket(ticket.id);
          }}
          onKeyDown={(e) => onKey(ticket, e)}
        />
      </li>
    </>
  );
}

/** A synced board's own filter chips: its issues' epic, type and sprint on
 *  Jira, their cycle, project and label on Linear, each a menu of what is
 *  on the board ("Epic: all"); one with nothing to choose isn't shown. */
function FacetChips({
  system,
  tickets,
  facets,
  onChange,
}: {
  system: SyncSystem;
  tickets: readonly Ticket[];
  facets: Facets | undefined;
  onChange: (id: FacetId, v: string | undefined) => void;
}) {
  const shown = FACETS[system]
    .map((f) => ({ ...f, choices: facetChoices(tickets, f.id) }))
    .filter((f) => f.choices.length > 0 || facets?.[f.id]);
  if (!shown.length) return null;
  return (
    <div className="search-filters board-facets" role="group" aria-label={`Filter by ${shown.map((f) => f.word.toLowerCase()).join(", ")}`}>
      {shown.map((f) => {
        const on = facets?.[f.id];
        // A sprint or cycle says its own name; the rest say what they are.
        const said = (v: string) => (f.id === "sprint" ? v : `${f.word}: ${v}`);
        return (
          <label key={f.id} className="chip-btn board-facet" data-on={on ? "true" : undefined}>
            <span aria-hidden="true">{on ? said(on) : `${f.word}: all`}</span>
            <select aria-label={f.word} value={on ?? ""} onChange={(e) => onChange(f.id, e.target.value || undefined)}>
              <option value="">{f.word}: all</option>
              {/* A choice no card on the board has any more stays chosen. */}
              {on && !f.choices.includes(on) && <option value={on}>{said(on)}</option>}
              {f.choices.map((c) => (
                <option key={c} value={c}>
                  {said(c)}
                </option>
              ))}
            </select>
            <svg width="8" height="8" viewBox="0 0 8 8" aria-hidden="true" className="board-facet-caret">
              <path d="M1 2.5 4 5.5 7 2.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </label>
        );
      })}
    </div>
  );
}
