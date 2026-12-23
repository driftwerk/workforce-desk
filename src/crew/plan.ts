// A boss's plan, as pure functions: its waves and where its tickets stand
// (the same as the hub's `plan::waves` and `plan::progress`, on the shared
// fixtures in `fixtures/plan/`), and what its card says of it. The hub sends
// both with a plan; Desk works them out again over the board's tickets as
// they move, which the hub announces one ticket at a time.

import { ENGINE_MODELS } from "../engines/engines";
import { homeShort } from "../ui/paths";
import { amountText } from "../spend/budgets";
import type {
  BossPlan,
  BossPlanDetail,
  BossPlanPaused,
  BossPlanProgress,
  BossPlanRevision,
  BossPlanTicket,
  DraftTicket,
  Engine,
  PlanBudget,
  PlannedTicket,
  Ticket,
  TicketState,
  View,
} from "../hub/types";

/** A plan's ticket as its rules read it: where it stands on the board, and
 *  whether anyone has it. */
export interface PlanTicket {
  id: string;
  key?: string | null;
  state: TicketState;
  rank: number;
  needs: readonly string[];
  engine?: Engine | null;
  folder?: string | null;
  view?: View | null;
  machine?: string | null;
  model?: string | null;
  /** A session or an agent has it. */
  assigned?: boolean;
  /** The session that has it, until that is closed or removed. */
  session?: string | null;
  /** Its session is being started. */
  starting?: boolean;
  /** Why it waits in To do for someone to start it: the runner doesn't. */
  heldBack?: string | null;
}

/** Its key, or its id where its board has no keys. */
export const nameOf = (t: Pick<PlanTicket, "id" | "key">): string => t.key ?? t.id;

/** `tickets` by rank, those of equal rank in the order given. */
const byRank = <T extends { rank: number }>(tickets: readonly T[]): T[] =>
  tickets
    .map((t, i) => ({ t, i }))
    .sort((a, b) => a.t.rank - b.t.rank || a.i - b.i)
    .map(({ t }) => t);

/** The layers of the needs graph, each in the order given: a ticket is in
 *  the first layer after every one it needs (a need outside `tickets`
 *  holds nothing back). Those that need each other in a loop, or one that
 *  does, are left over. */
const layers = (tickets: readonly Pick<PlanTicket, "id" | "needs">[]): { waves: string[][]; left: string[] } => {
  const ours = new Set(tickets.map((t) => t.id));
  const placed = new Set<string>();
  const waves: string[][] = [];
  for (;;) {
    const wave = tickets.filter((t) => !placed.has(t.id) && t.needs.every((n) => !ours.has(n) || placed.has(n))).map((t) => t.id);
    if (wave.length === 0) break;
    wave.forEach((id) => placed.add(id));
    waves.push(wave);
  }
  return { waves, left: tickets.filter((t) => !placed.has(t.id)).map((t) => t.id) };
};

/** The waves of a plan's tickets, for showing: the first holds what needs
 *  nothing, each next one what needs only those before. Tickets that need
 *  each other in a loop come last, together, so none is left out. */
export const waves = (tickets: readonly PlanTicket[]): string[][] => {
  const { waves: out, left } = layers(byRank(tickets));
  return left.length > 0 ? [...out, left] : out;
};

/** Whether `t` may start now: in To do, not held back, every need Done (a
 *  need not among `states` holds it back), and no one has it or is
 *  starting it. */
const startable = (t: PlanTicket, states: ReadonlyMap<string, TicketState>): boolean =>
  t.state === "todo" && !t.heldBack && !t.assigned && !t.starting && t.needs.every((n) => states.get(n) === "done");

/** Where a ticket of a plan stands, as its progress counts it; null once
 *  it is dropped, which counts nowhere. */
export type Stand = "done" | "doing" | "review" | "ready" | "blocked" | "waiting";

export const standOf = (t: PlanTicket, states: ReadonlyMap<string, TicketState>): Stand | null => {
  switch (t.state) {
    case "dropped":
      return null;
    case "done":
    case "review":
    case "doing":
      return t.state;
    case "todo":
    case "backlog":
      if (t.state === "todo" && (t.starting || t.assigned)) return "doing";
      if (t.heldBack || t.needs.some((n) => states.get(n) === "dropped")) return "blocked";
      return startable(t, states) ? "ready" : "waiting";
  }
};

/** Where a plan's tickets stand. */
export const progress = (tickets: readonly PlanTicket[]): BossPlanProgress => {
  const states = new Map(tickets.map((t) => [t.id, t.state]));
  const p: BossPlanProgress = { done: 0, doing: 0, review: 0, ready: 0, blocked: 0, waiting: 0, total: 0, next: [], holding: [] };
  const next: PlanTicket[] = [];
  for (const t of tickets) {
    const stand = standOf(t, states);
    if (stand === null) continue;
    p[stand]++;
    p.total++;
    if (stand === "ready") next.push(t);
  }
  p.next = byRank(next).map(nameOf);
  p.holding = holding(tickets).map(nameOf);
  return p;
};

/** The tickets of the sessions a plan holds, one each in order: every
 *  session its tickets in Doing or Review are on until it is closed, and
 *  every start under way (the hub's `plan::holding`). */
export const holding = (tickets: readonly PlanTicket[]): PlanTicket[] => {
  const seen = new Set<string>();
  return tickets.filter((t) => {
    const on = t.session && (t.starting || t.state === "doing" || t.state === "review") ? t.session : t.starting ? t.id : null;
    if (on === null || seen.has(on)) return false;
    seen.add(on);
    return true;
  });
};

// ── The card ────────────────────────────────────────────────────────────

/** A plan's tickets as they stand now: the hub's, with each one's state,
 *  needs and who has it as the board has heard since. */
export const liveTickets = (plan: Pick<BossPlanDetail, "tickets">, board: Readonly<Record<string, Ticket>>): BossPlanTicket[] =>
  plan.tickets.map((t) => {
    const now = board[t.id];
    return now && now.updatedAt >= t.updatedAt ? { ...t, ...now } : t;
  });

/** `t` as the plan's rules read it. */
export const ruled = (t: BossPlanTicket): PlanTicket => ({
  id: t.id,
  key: t.key,
  state: t.state,
  rank: t.rank,
  needs: t.needs,
  engine: t.engine,
  folder: t.folder,
  view: t.view,
  machine: t.machine ?? null,
  model: t.model ?? null,
  assigned: !!t.assignee,
  session: t.assignee?.kind === "session" && !t.sessionClosed ? t.assignee.id : null,
  starting: t.starting,
  // Held only while it still waits in To do: the board may have moved it since.
  heldBack: t.state === "todo" && !t.assignee ? (t.heldBack ?? null) : null,
});

/** Whether a revision waits on the person: the first, or a change of scope
 *  since. */
export const awaiting = (p: Pick<BossPlan, "state" | "revision" | "approvedRevision">): boolean =>
  (p.state === "proposed" || p.state === "running" || p.state === "paused") && p.approvedRevision !== p.revision;

type Stands = Pick<BossPlan, "state" | "approvedRevision" | "paused">;

/** Whether what a plan runs may have changed from `was` to `now`: it
 *  started, stopped, or a revision of it applies. Its machines' grants
 *  follow. */
export const runsOtherwise = (was: Stands | undefined, now: Stands): boolean =>
  !was || was.state !== now.state || was.approvedRevision !== now.approvedRevision || was.paused !== now.paused;

/** Why it is paused, as the person reads it after "Paused: ". */
export const PAUSED_WHY: Record<BossPlanPaused, string> = {
  person: "you paused it",
  budget: "its budget is nearly spent",
  boss_held: "its boss is held",
  restoring: "Desk is resuming its sessions",
  no_boss: "its group has no boss",
  start_failing: "its sessions keep failing to start",
  plan_limit: "by plan limit",
};

/** Why a plan is paused, as its card and the Floor have it. */
type Paused = { paused?: BossPlan["paused"]; pausedWhy?: string | null };

/** Why `p` is paused, after "Paused: ": the hub's own words when it says
 *  them (a reason Desk doesn't know, such as starts that kept failing),
 *  else Desk's for the reasons it knows, else the reason as named. */
export const pausedWhy = (p: Paused): string => {
  const said = p.pausedWhy?.trim();
  if (said) return said;
  if (!p.paused) return "";
  return (PAUSED_WHY as Record<string, string | undefined>)[p.paused] ?? p.paused.replace(/_/g, " ");
};

/** "Paused by plan limit until Fri 09:00", "Paused: you paused it": `word`
 *  and why, as a sentence reads them. A plan-limit pause says only until
 *  when, unless `whole`: then what holds it too. */
export const pausedLabel = (p: Paused, word = "Paused", whole = false): string => {
  const why = pausedWhy(p);
  if (p.paused !== "plan_limit") return `${word}: ${why}`;
  return `${word} ${whole ? why : why.split(": ")[0]}`;
};

/** The pauses the person lifts with Resume; the others lift themselves. */
export const resumable = (why: string | null): boolean => why === "person" || why === "no_boss";

/** What a plan's card says it is at, and how it is drawn. */
export const standing = (p: Pick<BossPlan, "state" | "revision" | "approvedRevision">): { text: string; look: "blocked" | "working" | "done" | "idle" } => {
  // Nothing runs until the person approves it.
  if (p.state === "proposed") return { text: "Draft — review", look: "blocked" };
  if (awaiting(p)) return { text: "A change waits for you", look: "blocked" };
  switch (p.state) {
    case "running":
      return { text: "Running", look: "working" };
    case "paused":
      return { text: "Paused", look: "blocked" };
    case "done":
      return { text: "Done", look: "done" };
    default:
      return { text: "Dropped", look: "idle" };
  }
};

/** A wave's heading: the first starts at once (side by side, when it has
 *  more than one); the last of three or more comes last; the rest come
 *  then, after what they wait on that came before. */
export const waveTitle = (
  i: number,
  all: readonly (readonly string[])[],
  tickets: ReadonlyMap<string, Pick<PlanTicket, "id" | "key" | "needs">>,
): { label: string; note: string | null } => {
  const wave = all[i] ?? [];
  if (i === 0) return { label: "Starts at once", note: wave.length > 1 ? `${wave.length} side by side` : null };
  if (i === all.length - 1 && all.length >= 3) return { label: "Last", note: null };
  const here = new Set(wave);
  const after: string[] = [];
  for (const id of wave)
    for (const n of tickets.get(id)?.needs ?? []) {
      const need = tickets.get(n);
      if (need && !here.has(n) && !after.includes(nameOf(need))) after.push(nameOf(need));
    }
  return { label: "Then", note: after.length > 0 ? `after ${after.join(", ")}` : null };
};

/** The tickets that get a worktree of their own: those that run beside an
 *  earlier one of the same wave in the same folder, as the hub's runner
 *  gives them one. */
export const ownWorktrees = (all: readonly (readonly string[])[], tickets: ReadonlyMap<string, Pick<PlanTicket, "folder">>): Set<string> => {
  const own = new Set<string>();
  for (const wave of all) {
    const seen = new Set<string>();
    for (const id of wave) {
      const folder = tickets.get(id)?.folder;
      if (!folder) continue;
      if (seen.has(folder)) own.add(id);
      seen.add(folder);
    }
  }
  return own;
};

/** "holds 4 of 4 sessions: ACM-1, ACM-2, ACM-3, ACM-4" while a plan holds
 *  as many sessions as it may run at once (`cap`), so it starts no more
 *  (the hub's `plan::full`); null while it may. */
export const full = (p: BossPlanProgress, cap: number | null): string | null => {
  const held = p.holding ?? [];
  if (!cap || held.length < cap) return null;
  return `holds ${held.length} of ${cap} ${cap === 1 ? "session" : "sessions"}: ${held.join(", ")}`;
};

/** "3 of 8 done · 3 running": how far a plan has got, in a list's line. */
export const countsLine = (p: BossPlanProgress): string => [`${p.done} of ${p.total} done`, p.doing > 0 ? `${p.doing} running` : null].filter(Boolean).join(" · ");

/** "3 of 8 done · 3 running · next ACM-16 when a slot frees", or, while it
 *  holds all it may run at once (`cap`), what holds them. */
export const progressLine = (p: BossPlanProgress, cap: number | null = null): string => {
  const held = full(p, cap);
  return [
    `${p.done} of ${p.total} done`,
    p.doing > 0 ? `${p.doing} running` : null,
    p.review > 0 ? `${p.review} in review` : null,
    held ? `${held}: the next starts when one is closed or its ticket moves on` : null,
    !held && p.next.length > 0 ? `next ${p.next.slice(0, 3).join(", ")} when a slot frees` : null,
  ]
    .filter(Boolean)
    .join(" · ");
};

/** The bar's segments, in order, with how many each is; none of none. */
export const segments = (p: BossPlanProgress): { kind: "done" | "doing" | "review" | "ready" | "blocked" | "waiting"; n: number }[] =>
  (["done", "doing", "review", "ready", "blocked", "waiting"] as const).map((kind) => ({ kind, n: p[kind] })).filter((s) => s.n > 0);

/** Whether plan `p` is finished or ended. */
export const over = (p: Pick<BossPlan, "state">): boolean => p.state === "done" || p.state === "dropped";

/** The groups a plan's tickets are shown in, in this order. */
export const GROUPS = ["doing", "ready", "waiting", "done"] as const;
export type GroupId = (typeof GROUPS)[number];

const GROUP_OF: Record<Stand, GroupId> = { doing: "doing", review: "doing", ready: "ready", blocked: "waiting", waiting: "waiting", done: "done" };

/** A plan's ticket in its group, with what it waits on or is at. */
export interface GroupRow {
  ticket: BossPlanTicket;
  why: string | null;
}

/** Why `t` waits, or where it is at, in words: dropped, what holds it,
 *  what it needs that isn't done, Backlog, review or starting. */
const whyOf = (t: BossPlanTicket, rule: PlanTicket, stand: Stand | null, byId: ReadonlyMap<string, PlanTicket>): string | null => {
  if (stand === null) return "dropped";
  if (stand === "done") return null;
  if (t.held) return `held: ${t.held}`;
  if (rule.heldBack) return `needs you: ${rule.heldBack}`;
  if (GROUP_OF[stand] === "waiting") {
    const named = (ids: readonly string[]) => ids.map((n) => (byId.has(n) ? nameOf(byId.get(n)!) : "a ticket outside the plan")).join(", ");
    const dropped = rule.needs.filter((n) => byId.get(n)?.state === "dropped");
    if (dropped.length > 0) return `after ${named(dropped)} (dropped)`;
    const unmet = rule.needs.filter((n) => byId.get(n)?.state !== "done");
    if (unmet.length > 0) return `after ${named(unmet)}`;
    return rule.state === "backlog" ? "in Backlog" : null;
  }
  if (stand === "review") return "in review";
  return rule.starting ? "starting" : null;
};

/** A plan's tickets in Doing, Ready, Waiting and Done, each in the order
 *  the plan runs them, as `progress` counts them, but for a dropped ticket:
 *  it is in Done, said dropped, though `progress` counts it nowhere. */
export const planGroups = (tickets: readonly BossPlanTicket[]): { id: GroupId; rows: GroupRow[] }[] => {
  const rules = tickets.map(ruled);
  const byId = new Map(rules.map((r) => [r.id, r] as const));
  const states = new Map(rules.map((r) => [r.id, r.state] as const));
  const ticketOf = new Map(tickets.map((t) => [t.id, t] as const));
  const placed = waves(rules)
    .flat()
    .map((id) => {
      const rule = byId.get(id)!;
      const stand = standOf(rule, states);
      const ticket = ticketOf.get(id)!;
      return { group: stand === null ? "done" : GROUP_OF[stand], row: { ticket, why: whyOf(ticket, rule, stand, byId) } };
    });
  return GROUPS.map((id) => ({ id, rows: placed.filter((p) => p.group === id).map((p) => p.row) }));
};

/** What a plan's line in a list says it needs or why it is stopped, after
 *  its counts; none while it just runs. */
export const planNote = (p: BossPlan, now: BossPlanProgress): string | null => {
  if (p.state === "proposed") return "Draft: waits for you to review it";
  if (awaiting(p)) return "A change waits for you";
  if (over(p)) return null;
  if (p.state === "paused" && p.paused) return pausedLabel(p, "Paused", true);
  if (p.held) return `New starts held: ${p.held}`;
  const held = full(now, p.limit ?? p.parallel);
  if (held) return held.charAt(0).toUpperCase() + held.slice(1);
  return now.next.length > 0 ? `Next ${now.next.slice(0, 3).join(", ")} when a slot frees` : null;
};

/** The revision `n` of `p`, when it has it. */
export const revisionOf = (p: Pick<BossPlanDetail, "revisions">, n: number): BossPlanRevision | undefined =>
  p.revisions.find((r) => r.revision === n);

/** A revision's tickets as an edit writes them: by id, with what each
 *  needs by its place in the list. */
export const draftOf = (tickets: readonly PlannedTicket[]): DraftTicket[] => {
  const place = new Map(tickets.map((t, i) => [t.id, i]));
  return tickets.map((t) => ({
    id: t.id,
    title: t.title,
    body: t.body,
    engine: t.engine,
    folder: t.folder,
    view: t.view,
    machine: t.machine ?? null,
    model: t.model ?? null,
    needs: t.needs.map((n) => place.get(n)).filter((i): i is number => i !== undefined),
  }));
};

/** `tickets` without the one at `i`: what needed it no longer does, and the
 *  places after it move up one. */
export const withoutTicket = (tickets: readonly DraftTicket[], i: number): DraftTicket[] =>
  tickets.filter((_, j) => j !== i).map((t) => ({ ...t, needs: t.needs.filter((n) => n !== i).map((n) => (n > i ? n - 1 : n)) }));

/** The tickets of `tickets` that ticket `i` may need: any but itself and
 *  those that need it, however far along (a need that loops is refused). */
export const needChoices = (tickets: readonly DraftTicket[], i: number): number[] => {
  const needsI = new Set<number>([i]);
  let grew = true;
  while (grew) {
    grew = false;
    tickets.forEach((t, j) => {
      if (!needsI.has(j) && t.needs.some((n) => needsI.has(n))) {
        needsI.add(j);
        grew = true;
      }
    });
  }
  return tickets.map((_, j) => j).filter((j) => !needsI.has(j));
};

/** Whether a ticket has started: past To do, someone has it, or its
 *  session is being started. Where it runs then can't change. */
export const started = (t: Pick<BossPlanTicket, "state" | "assignee" | "starting">): boolean =>
  !!t.assignee || t.starting || (t.state !== "backlog" && t.state !== "todo");

/** Whether `p` has sessions working on it: the drop asks what becomes of
 *  them. */
export const working = (tickets: readonly Pick<BossPlanTicket, "state">[]): boolean => tickets.some((t) => t.state === "doing" || t.state === "review");

/** Which of the plan cards in a conversation shows the plan whole: the
 *  newest one posted for it (the person's own edits and approvals post
 *  none); the others say only what changed. */
export const liveCard = (posted: readonly number[], revision: number): boolean => posted.length === 0 || revision >= Math.max(...posted);

/** A revision's goal, tickets and limit. */
export type PlanSnapshot = BossPlanRevision["snapshot"];

/** What one ticket of a revision changes from the one approved. */
export interface TicketChange {
  ticket: PlannedTicket;
  title?: { from: string; to: string };
  body?: { from: string; to: string };
  engine?: { from: Engine; to: Engine };
  folder?: { from: string; to: string };
  view?: { from: View | null; to: View | null };
  /** Null is this computer. */
  machine?: { from: string | null; to: string | null };
  /** Null is the engine's default. */
  model?: { from: string | null; to: string | null };
  /** What it needs done first, by ticket id: needs it gains and loses. */
  needs?: { added: string[]; dropped: string[] };
}

/** Everything `after` changes from `before`, the revision approved: what
 *  approving it would approve, each part shown in full. */
export interface PlanChanges {
  goal?: { from: string; to: string };
  /** Its limit of sessions at once; null is its boss's. */
  parallel?: { from: number | null; to: number | null };
  /** What it may spend; null is no budget of its own. */
  budget?: { from: PlanBudget | null; to: PlanBudget | null };
  /** The tickets in both, by id, in the order each lists them, when that
   *  changed: what starts first. */
  order?: { from: string[]; to: string[] };
  added: PlannedTicket[];
  removed: PlannedTicket[];
  changed: TicketChange[];
}

/** A ticket's folder as a plan shows it; none when it is left for Desk to
 *  find, or clone, as the ticket starts. */
export const folderShown = (folder: string): string | null => (folder.trim() ? homeShort(folder.trim()) : null);

/** How a plan says a folder left for Desk to find. */
export const FOLDER_LEFT = "a folder Desk finds";

export const changesBetween = (before: PlanSnapshot, after: PlanSnapshot): PlanChanges => {
  const was = new Map(before.tickets.map((t) => [t.id, t]));
  const now = new Set(after.tickets.map((t) => t.id));
  const changed: TicketChange[] = [];
  for (const t of after.tickets) {
    const w = was.get(t.id);
    if (!w) continue;
    const c: TicketChange = { ticket: t };
    if (w.title !== t.title) c.title = { from: w.title, to: t.title };
    if (w.body !== t.body) c.body = { from: w.body, to: t.body };
    if (w.engine !== t.engine) c.engine = { from: w.engine, to: t.engine };
    if (w.folder.trim() !== t.folder.trim()) c.folder = { from: w.folder, to: t.folder };
    if ((w.view ?? null) !== (t.view ?? null)) c.view = { from: w.view ?? null, to: t.view ?? null };
    if ((w.machine ?? null) !== (t.machine ?? null)) c.machine = { from: w.machine ?? null, to: t.machine ?? null };
    if ((w.model ?? null) !== (t.model ?? null)) c.model = { from: w.model ?? null, to: t.model ?? null };
    const added = t.needs.filter((n) => !w.needs.includes(n));
    const dropped = w.needs.filter((n) => !t.needs.includes(n));
    if (added.length || dropped.length) c.needs = { added, dropped };
    if (c.title || c.body || c.engine || c.folder || c.view || c.machine || c.model || c.needs) changed.push(c);
  }
  const from = before.parallel ?? null;
  const to = after.parallel ?? null;
  const kept = (s: PlanSnapshot) => s.tickets.map((t) => t.id).filter((id) => was.has(id) && now.has(id));
  const order = { from: kept(before), to: kept(after) };
  return {
    ...(before.goal.trim() !== after.goal.trim() ? { goal: { from: before.goal, to: after.goal } } : {}),
    ...(from !== to ? { parallel: { from, to } } : {}),
    ...(JSON.stringify(before.budget ?? null) !== JSON.stringify(after.budget ?? null) ? { budget: { from: before.budget ?? null, to: after.budget ?? null } } : {}),
    ...(order.from.join() !== order.to.join() ? { order } : {}),
    added: after.tickets.filter((t) => !was.has(t.id)),
    removed: before.tickets.filter((t) => !now.has(t.id)),
    changed,
  };
};

/** Whether a DM message's text is only its plan card's own header, as the
 *  hub writes it when a boss drafts, changes or moves a plan: the card says
 *  all of it. Anything else the boss says (its closing summary) is its own.
 *  "proposes a plan" is an older hub's wording, kept for its messages. */
export const isCardText = (text: string): boolean =>
  /^[^\n]{1,80}? (drafted a plan for you to review|proposes a plan|changed the plan|proposes a change to the plan|moved the plan to [^\n:]{1,80}):\s/.test(text.trim());

/** How often a plan's budget starts again, as said after its amount. */
const PER: Record<PlanBudget["period"], string> = {
  total: "for the whole plan",
  five_hours: "per five hours",
  day: "a day",
  week: "a week",
  month: "a month",
};

/** What a plan may spend, all of it: "$40 for the whole plan, warns at
 *  80%, pauses new starts when over"; "$10 per five hours, warns at 90%,
 *  only tells you when over". */
export const budgetText = (b: PlanBudget): string =>
  `${amountText(b.unit, b.amount)} ${PER[b.period]}, warns at ${Math.round(b.warnAt * 100)}%, ${
    b.onExceed === "pause" ? "pauses new starts when over" : "only tells you when over"
  }`;

/** The person's own cap of `amount` dollars on a plan: over the proposal's
 *  period (else the whole run), warning at `warnAt` and doing `onExceed`
 *  over it (80% and pause unless they chose otherwise). */
export const capOf = (
  amount: number,
  proposed: PlanBudget | null | undefined,
  choice: { warnAt?: number; onExceed?: PlanBudget["onExceed"] } = {},
): PlanBudget => ({
  amount,
  unit: "usd",
  period: proposed && proposed.unit === "usd" ? proposed.period : "total",
  warnAt: choice.warnAt ?? 0.8,
  onExceed: choice.onExceed ?? "pause",
});

/** Whether two budgets are the same in every part. */
export const sameBudget = (a: PlanBudget | null | undefined, b: PlanBudget | null | undefined): boolean =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** What a plan's tickets are set to, for its defaults: where each runs
 *  (null is this computer), its engine and its model (null is the
 *  engine's default). */
export type TicketDefault = "machine" | "engine" | "model";

const valueOf = (t: Pick<DraftTicket, TicketDefault>, key: TicketDefault): string | null =>
  key === "engine" ? (t.engine ?? "claude") : (t[key] ?? null);

/** The tickets a default of `key` is about: a model is an engine's, so
 *  only the tickets on the plan's default engine; the rest, every one. */
const among = <T extends Pick<DraftTicket, TicketDefault>>(tickets: readonly T[], key: TicketDefault): T[] => {
  if (key !== "model") return [...tickets];
  const engine = defaultOf(tickets, "engine");
  return tickets.filter((t) => valueOf(t, "engine") === engine);
};

/** `model` kept for a ticket now on `engine` when it is one of that
 *  engine's own (or its default); else the engine's default. */
export const modelOn = (engine: Engine, model: string | null | undefined): string | null =>
  model && ENGINE_MODELS[engine]?.some((m) => m.id === model) ? model : null;

/** A plan's default `key`: what most of its tickets have (the first's,
 *  on a tie). The hub keeps no default of its own; a ticket set otherwise
 *  has overridden it. */
export const defaultOf = (tickets: readonly Pick<DraftTicket, TicketDefault>[], key: TicketDefault): string | null => {
  const counts = new Map<string | null, number>();
  for (const t of among(tickets, key)) counts.set(valueOf(t, key), (counts.get(valueOf(t, key)) ?? 0) + 1);
  let best: string | null = key === "engine" ? "claude" : null;
  let most = 0;
  for (const [v, n] of counts) if (n > most) [best, most] = [v, n];
  return best;
};

/** `tickets` with the default `key` moved from `from` to `to`: each ticket
 *  that had the default takes the new one; one set otherwise keeps its
 *  own. Which ones moved, by place. */
export const withDefault = (tickets: readonly DraftTicket[], key: TicketDefault, from: string | null, to: string | null): { tickets: DraftTicket[]; moved: number[] } => {
  const moved: number[] = [];
  const about = new Set(among(tickets, key));
  const next = tickets.map((t, i) => {
    if (!about.has(t) || valueOf(t, key) !== from) return t;
    moved.push(i);
    if (key !== "engine") return { ...t, [key]: to };
    const engine = (to ?? "claude") as Engine;
    return { ...t, engine, model: modelOn(engine, t.model) };
  });
  return { tickets: next, moved };
};
