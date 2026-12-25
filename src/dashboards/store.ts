import { create } from "zustand";
import { useChat } from "../chat/store";
import type { HubAccount } from "../chat/types";
import {
  applyPreset,
  close,
  findContent,
  movePaneTo,
  place,
  replace,
  shiftSplitter,
  split,
  unpark,
  without,
  type LibraryContent,
  type Pane,
  type Splitter,
  type Zone,
} from "../grids/engine";
import { useDesk } from "../hub/store";
import { needsHubs } from "../needs/store";
import { LIBRARY_FEATURE } from "../library/api";
import { useUi } from "../shell/ui";
import { plainError } from "../ui/plainError";
import { dashboardsOf, type Dashboard, type Plan } from "./api";
import { areaId, NEW_PRESET, panesOf, planOf, withPanes, type DashboardPreset } from "./layout";

// Your dashboards on Desk's own hub: read when its link opens and whenever
// it says your Library changed, and changed here at once. Each change is
// saved over the revision Desk last had; changes made while one is being
// saved go together in the next, and when someone saved the dashboard
// meanwhile Desk shows it as it is now and says so.

interface DashboardsState {
  /** Whether they've been read at least once. */
  listed: boolean;
  dashboards: Dashboard[];
  /** The dashboard the view shows. */
  open: string | null;
  /** Whether the open dashboard is being laid out. */
  editing: boolean;
  /** What the open dashboard's last save says, in words. */
  said: string | null;
}

const initial = (): DashboardsState => ({ listed: false, dashboards: [], open: null, editing: false, said: null });

export const useDashboards = create<DashboardsState>(initial);

/** The name a dashboard gets when nobody named it. */
export const FIRST_NAME = "My dashboard";

/** Desk's own hub, when it keeps your Library (and so your dashboards). */
export const dashboardsHub = (s: { hubs: readonly HubAccount[]; hubFeatures: Record<string, ReadonlySet<string>> }): HubAccount | undefined =>
  s.hubs.find((h) => h.local && s.hubFeatures[h.id]?.has(LIBRARY_FEATURE));

/** Where Desk starts on a computer with no hub of its own (Windows before
 *  WSL, a Desk only linked to others) while another hub lists what needs
 *  you: there, so their work shows rather than a setup card. A hub of its
 *  own still starting is waited for. */
export const startsOnNeeds = (s: { hubs: readonly HubAccount[]; hubFeatures: Record<string, ReadonlySet<string>> }): boolean =>
  !s.hubs.some((h) => h.local) && needsHubs(s).length > 0;

const api = () => {
  const hub = dashboardsHub(useChat.getState());
  if (!hub) throw new Error("Dashboards need Desk’s own hub, which isn’t running just now.");
  return dashboardsOf(hub);
};

const byName = (a: Dashboard, b: Dashboard): number => a.name.localeCompare(b.name, undefined, { sensitivity: "base" });

/** Dashboard `id` as Desk has it. */
const dashboardIn = (s: Pick<DashboardsState, "dashboards">, id: string | null): Dashboard | undefined =>
  id === null ? undefined : s.dashboards.find((d) => d.id === id);

/** The name of the dashboard every person starts with, which the hub
 *  knows it by, whatever its case. */
export const OVERVIEW = "Overview";

const isOverview = (d: Dashboard): boolean => d.name.toLowerCase() === OVERVIEW.toLowerCase();

/** The dashboard the view shows: the one picked, else the Overview, else
 *  the first. */
export const shownDashboard = (s: Pick<DashboardsState, "dashboards" | "open">): Dashboard | undefined =>
  dashboardIn(s, s.open) ?? s.dashboards.find(isOverview) ?? s.dashboards[0];

/** The plans waiting to be saved, by dashboard, and the dashboards being
 *  saved now. */
const waiting = new Map<string, Plan>();
const saving = new Set<string>();

const busy = (id: string): boolean => waiting.has(id) || saving.has(id);

/** `d` in place of the dashboard with its id (added when there's none). */
const keep = (d: Dashboard): void =>
  useDashboards.setState((s) => ({ dashboards: [...s.dashboards.filter((x) => x.id !== d.id), d].sort(byName) }));

const say = (id: string, said: string | null): void => useDashboards.setState((s) => (shownDashboard(s)?.id === id ? { said } : s));

/** Reads your dashboards again; those with changes not yet saved stay as
 *  they are here. */
export async function readDashboards(): Promise<void> {
  const read = await api().list();
  useDashboards.setState((s) => {
    const dashboards = read.map((d) => (busy(d.id) ? (dashboardIn(s, d.id) ?? d) : d)).sort(byName);
    const open = s.open && dashboards.some((d) => d.id === s.open) ? s.open : null;
    return { listed: true, dashboards, open, editing: open ? s.editing : false };
  });
}

/** Hub `hub` says your Library changed: when it's Desk's own, your
 *  dashboards are read again. */
export async function dashboardsMoved(hub: HubAccount): Promise<void> {
  if (dashboardsHub(useChat.getState())?.id !== hub.id) return;
  await readDashboards().catch((e: unknown) => console.warn("couldn’t read your dashboards:", e));
}

/** Saves what's waiting for dashboard `id`, one save at a time. */
async function flush(id: string): Promise<void> {
  const plan = waiting.get(id);
  const at = dashboardIn(useDashboards.getState(), id);
  if (saving.has(id) || !plan || !at) return;
  waiting.delete(id);
  saving.add(id);
  const failed = await api()
    .save(id, at.revision, plan)
    .then((kept) => {
      if (kept.stale) waiting.delete(id);
      const now = dashboardIn(useDashboards.getState(), id);
      keep(waiting.has(id) && now ? { ...now, revision: kept.dashboard.revision } : kept.dashboard);
      say(id, kept.stale ? (kept.said ?? null) : null);
      return null;
    })
    .catch((e: unknown) => plainError(e));
  saving.delete(id);
  if (failed === null) return waiting.has(id) ? flush(id) : undefined;
  waiting.delete(id);
  await readDashboards().catch(() => undefined);
  say(id, failed);
}

/** Changes dashboard `id` by `change` (nothing when it answers null), at
 *  once here, then saves it. */
export function changeDashboard(id: string, change: (plan: Plan) => Plan | null): Promise<void> {
  const d = dashboardIn(useDashboards.getState(), id);
  const before = d && (waiting.get(id) ?? planOf(d));
  const plan = before && change(before);
  if (!d || !plan || JSON.stringify(plan) === JSON.stringify(before)) return Promise.resolve();
  keep({ ...d, ...plan });
  waiting.set(id, plan);
  return flush(id);
}

/** Changes dashboard `id`'s areas by `change`, one of grids/engine.ts's. */
export const changeAreas = (id: string, change: (panes: Pane[]) => Pane[] | null): Promise<void> =>
  changeDashboard(id, (plan) => {
    const panes = change(panesOf(plan));
    return panes && withPanes(plan, panes);
  });

/** Opens dashboard `id`. */
export function openDashboard(id: string): void {
  useDashboards.setState((s) => {
    const same = shownDashboard(s)?.id === id;
    return { open: id, editing: same && s.editing, said: same ? s.said : null };
  });
  useUi.getState().closeSettings();
  useDesk.getState().setView("dashboard");
}

/** Opens the Overview: where Desk starts, ⌘1, and what a kept Floor pane
 *  opens. */
export function openOverview(): void {
  useDashboards.setState({ open: null, editing: false, said: null });
  useUi.getState().closeSettings();
  useDesk.getState().setView("dashboard");
}

export const setEditing = (editing: boolean): void => useDashboards.setState({ editing });

/** "My dashboard", else "My dashboard 2" and on: the first not taken. */
export const freeName = (taken: readonly string[], base = FIRST_NAME): string => {
  const lower = new Set(taken.map((t) => t.toLowerCase()));
  for (let n = 1; ; n++) {
    const name = n === 1 ? base : `${base} ${n}`;
    if (!lower.has(name.toLowerCase())) return name;
  }
};

/** A new dashboard, opened to be laid out. */
export async function newDashboard(): Promise<Dashboard> {
  const made = await api().create(freeName(useDashboards.getState().dashboards.map((d) => d.name)), NEW_PRESET);
  keep(made);
  openDashboard(made.id);
  setEditing(true);
  return made;
}

/** Renames dashboard `id`; refused in words when another of yours has
 *  that name. */
export async function renameDashboard(id: string, name: string): Promise<void> {
  const to = name.trim();
  if (useDashboards.getState().dashboards.some((d) => d.id !== id && d.name.toLowerCase() === to.toLowerCase())) {
    throw new Error(`You already have a dashboard called “${to}”; choose another name.`);
  }
  return changeDashboard(id, (plan) => (to && to !== plan.name ? { ...plan, name: to } : null));
}

export const setTheme = (id: string, theme: string): Promise<void> => changeDashboard(id, (plan) => (plan.theme === theme ? null : { ...plan, theme }));

/** Deletes dashboard `id`; what it showed stays in the Library. */
export async function deleteDashboard(id: string): Promise<void> {
  await api().remove(id);
  waiting.delete(id);
  useDashboards.setState((s) => ({
    dashboards: s.dashboards.filter((d) => d.id !== id),
    ...(s.open === id ? { open: null, editing: false, said: null } : {}),
  }));
}

/** Shows `shown` on dashboard `id`: in its first empty area, else beside
 *  its largest. Nothing changes when it's there already. */
export const placeOn = (id: string, shown: LibraryContent): Promise<void> =>
  changeAreas(id, (panes) => (findContent(panes, shown) ? null : place(panes, { id: areaId(), content: shown })));

/** Puts `shown` in area `area` of dashboard `id`: on its middle in place of
 *  what it showed, on a side in a new area split off it. It leaves
 *  wherever else it was on the dashboard. */
export const dropOnArea = (id: string, area: string, zone: Zone, shown: LibraryContent): Promise<void> =>
  changeAreas(id, (panes) => {
    const there = findContent(panes, shown);
    if (there?.id === area) return null;
    const rest = there ? without(panes, shown) : panes;
    if (zone === "center") return rest.some((p) => p.id === area) ? replace(rest, area, shown) : null;
    return split(rest, area, zone, { id: areaId(), content: shown });
  });

/** Moves area `area` of dashboard `id` onto area `target`: its middle
 *  swaps the two, a side splits it. */
export const moveArea = (id: string, area: string, target: string, zone: Zone): Promise<void> =>
  changeAreas(id, (panes) => movePaneTo(panes, area, target, panes.find((p) => p.id === area)?.rect ? zone : "center", areaId));

/** Takes what area `area` shows off dashboard `id`: a parked one goes, one
 *  laid out stays, empty. */
export const emptyArea = (id: string, area: string): Promise<void> =>
  changeAreas(id, (panes) => (panes.find((p) => p.id === area)?.rect ? replace(panes, area, null) : panes.filter((p) => p.id !== area)));

/** Closes empty area `area`: its neighbours take its room. */
export const closeArea = (id: string, area: string): Promise<void> => changeAreas(id, (panes) => close(panes, area));

/** Brings parked area `area` back: into the first empty area, else beside
 *  the largest. */
export const unparkArea = (id: string, area: string): Promise<void> => changeAreas(id, (panes) => unpark(panes, area));

/** Lays dashboard `id` out as `preset`: what doesn't fit parks. */
export const layOutAs = (id: string, preset: DashboardPreset): Promise<void> => changeAreas(id, (panes) => applyPreset(panes, preset, areaId));

/** Moves splitter `s` of dashboard `id` to a line or by a step. */
export const moveEdge = (id: string, s: Splitter, to: { at: number } | { by: number }): Promise<void> => changeAreas(id, (panes) => shiftSplitter(panes, s, to));

/** Adds a widget or an app of a Library to a dashboard: `dashboard`, else
 *  the one open, else your only one (a new one when you have none). The
 *  dashboard it went on is answered; refused in words when you have
 *  several and none is named or open. */
export async function addToDashboard(widget: { hub: string; item: string; version?: number }, dashboard?: string): Promise<string> {
  if (!useDashboards.getState().listed) await readDashboards();
  const { dashboards, open } = useDashboards.getState();
  const id = dashboard ?? (dashboards.length === 1 ? dashboards[0]!.id : (dashboardIn(useDashboards.getState(), open)?.id ?? null));
  const target = id ?? (dashboards.length ? null : (await api().create(FIRST_NAME, NEW_PRESET)).id);
  if (!target) throw new Error("You have several dashboards; say which one.");
  if (!dashboardIn(useDashboards.getState(), target)) await readDashboards();
  if (!dashboardIn(useDashboards.getState(), target)) throw new Error("There’s no such dashboard of yours.");
  await placeOn(target, { kind: "library", hub: widget.hub, item: widget.item, follow: widget.version ? `${widget.version}` : "published" });
  return target;
}

/** For a test: forget what was read. */
export function resetDashboards(): void {
  waiting.clear();
  saving.clear();
  useDashboards.setState(initial());
}
