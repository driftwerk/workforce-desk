import { refreshRichTheme } from "@workforce/rich";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { useShallow } from "zustand/react/shallow";
import { useChat } from "../chat/store";
import { Said, useRun } from "../calendars/run";
import { paneJustDragged, startPaneDrag, useDragPress, useGridDrag } from "../grids/drag";
import { laidOut, splitterKey, splitters, STEPS, type LibraryContent, type Pane, type Rect } from "../grids/engine";
import { useFloorTick } from "../floor/store";
import { PresetRadios, SplitterHandle } from "../grids/GridView";
import { libraryOf, type Item } from "../library/api";
import { linksOf } from "../library/feeds";
import { shownKey, useShown, useShownItem, type ShownState } from "../library/shown";
import { libraryHubs, useLibrary, type Held } from "../library/store";
import { SEARCH_WAIT_MS } from "../library/Library";
import { WidgetCard } from "../library/WidgetCard";
import { makeAsk, sourceOf, statusOf, unreachableText } from "../library/words";
import { NeedsView } from "../needs/NeedsView";
import { useOverviewReads } from "../overview/store";
import { allThemes, useTheme, useThemeStore } from "../theme/store";
import { cssVariables, derive } from "../theme/tokens";
import { dimVariables } from "../theme/xterm";
import { askDeskTo, useCanAskDesk } from "../ui/askDesk";
import { RenameField } from "../ui/RenameField";
import { DESK_THEME, type Dashboard } from "./api";
import { contentOf, DASHBOARD_PRESETS, libraryIn, panesOf, presetOfPanes } from "./layout";
import {
  closeArea,
  dashboardsHub,
  emptyArea,
  layOutAs,
  moveEdge,
  newDashboard,
  placeOn,
  readDashboards,
  renameDashboard,
  setEditing,
  setTheme,
  shownDashboard,
  startsOnNeeds,
  unparkArea,
  useDashboards,
} from "./store";
import "../styles/library.css";
import "../styles/dashboards.css";

// A dashboard: its areas on a grid of twelfths, each showing a widget or an
// app of a Library, drawn in the dashboard's theme. Edit layout shows a
// drawer of what can be added (dragged onto an area, or clicked into the
// next free one), the layouts, the edges between areas to drag, and what's
// kept aside for want of room.

/** How dashboard theme `id` is drawn: Desk's own (nothing set), a theme's
 *  tokens, or Desk's own because the theme is gone. */
export function useDashboardLook(id: string): { style?: CSSProperties; dark?: boolean; missing: boolean } {
  const custom = useThemeStore((s) => s.custom);
  return useMemo(() => {
    if (id === DESK_THEME) return { missing: false };
    const spec = allThemes(custom).find((t) => t.id === id);
    if (!spec) return { missing: true };
    const theme = derive(spec);
    return { style: { ...cssVariables(theme), ...dimVariables(theme) } as CSSProperties, dark: theme.dark, missing: false };
  }, [id, custom]);
}

const percent = (n: number): string => `${(n / STEPS) * 100}%`;

const placed = (r: Rect): CSSProperties => ({ left: percent(r.x), top: percent(r.y), width: percent(r.w), height: percent(r.h) });

const KIND: Record<Item["kind"], string> = { widget: "Widget", app: "App", feed: "Feed" };

/** The version a placement is pinned to; none when it follows the
 *  published one. */
const pinnedOf = (c: Pick<LibraryContent, "follow">): number | undefined => (c.follow === "published" ? undefined : Number(c.follow));

/** What `c` shows, read from its hub as inline items are. */
const useShownContent = (c: Pick<LibraryContent, "hub" | "item" | "follow">): ShownState | undefined => useShownItem(c.hub, c.item, pinnedOf(c));

/** "3 widgets · 1 app": what a dashboard shows, by kind. */
export const showsLine = (shown: readonly (ShownState | undefined)[]): string => {
  const ready = shown.flatMap((s) => (s?.detail ? [s.detail.entry.kind] : []));
  const n = (kind: Item["kind"], one: string, many: string) => {
    const count = ready.filter((k) => k === kind).length;
    return `${count} ${count === 1 ? one : many}`;
  };
  return `${n("widget", "widget", "widgets")} · ${n("app", "app", "apps")}`;
};

/** The words for what an area shows when it can't show it. */
function Unshown({ dashboard, area, said }: { dashboard: string; area: string; said: string }) {
  return (
    <div className="dash-unshown">
      <p className="small muted">{said}</p>
      <button type="button" className="btn btn-ghost" onClick={() => void emptyArea(dashboard, area)}>
        Remove
      </button>
    </div>
  );
}

/** What area `pane` shows: the item, drawn; or why it can't be. */
function Placed({ dashboard, pane, shows, editing }: { dashboard: string; pane: Pane; shows: LibraryContent; editing: boolean }) {
  const hub = useChat((s) => s.hubs.find((h) => h.id === shows.hub));
  const shown = useShownContent(shows);
  const press = useDragPress();
  if (!hub) return <Unshown dashboard={dashboard} area={pane.id} said="This is on a hub Desk isn’t linked to any more." />;
  if (shown?.gone) return <Unshown dashboard={dashboard} area={pane.id} said="This was removed from the Library." />;
  const detail = shown?.detail;
  if (!detail && shown?.refused) return <Unshown dashboard={dashboard} area={pane.id} said={shown.refused} />;
  if (!detail && shown?.unreached) return <Unshown dashboard={dashboard} area={pane.id} said={`${unreachableText(hub.label)} It shows here once it’s back.`} />;
  if (!detail) return <p className="small muted dash-reading">Reading…</p>;
  const { entry } = detail;
  const spec = detail.shown?.spec ?? detail.spec;
  const draft = statusOf(entry).tone === "working";
  return (
    <>
      {editing && (
        <div
          className="dash-area-bar"
          onPointerDown={(e) => press(e, (x, y) => startPaneDrag({ gridId: dashboard, paneId: pane.id }, shows, entry.name, x, y))}
        >
          <span className="dash-area-grip" aria-hidden="true">
            ⠿
          </span>
          <span className="small dash-area-name">{entry.name}</span>
          <button type="button" className="icon-btn-sm" aria-label={`Take ${entry.name} off this dashboard`} onClick={() => void emptyArea(dashboard, pane.id)}>
            ×
          </button>
        </div>
      )}
      <WidgetCard
        hubId={hub.id}
        spec={spec}
        name={entry.name}
        source={sourceOf(entry.wired)}
        links={linksOf(entry)}
        badge={
          <>
            {draft && <span className="status-chip status-chip-sm tone-working">Draft</span>}
            {shows.follow !== "published" && <span className="status-chip status-chip-sm">Version {shows.follow}</span>}
          </>
        }
      />
    </>
  );
}

/** One area: what it shows, where it is; while laid out, its drop zones. */
function AreaBox({ dashboard, pane, editing, alone }: { dashboard: string; pane: Pane & { rect: Rect }; editing: boolean; alone: boolean }) {
  const shows = libraryIn(pane);
  const zone = useGridDrag((s) => (s.over?.kind === "area" && s.over.dashboard === dashboard && s.over.area === pane.id ? s.over.zone : null));
  const lifted = useGridDrag((s) => s.item?.from?.gridId === dashboard && s.item.from.paneId === pane.id);
  return (
    <section
      className={`dash-area${editing ? " dash-editing" : ""}${lifted ? " dash-lifted" : ""}`}
      style={placed(pane.rect)}
      data-drop-area={pane.id}
      data-dashboard={dashboard}
      aria-label={shows ? undefined : "Empty area"}
    >
      {shows ? (
        <Placed dashboard={dashboard} pane={pane} shows={shows} editing={editing} />
      ) : (
        <div className="dash-empty-area">
          {editing ? <span className="small faint">Drop a widget or an app here</span> : null}
          {editing && !alone && (
            <button type="button" className="icon-btn-sm dash-close-area" aria-label="Close this area" onClick={() => void closeArea(dashboard, pane.id)}>
              ×
            </button>
          )}
        </div>
      )}
      {zone && <div className={`dash-zone dash-zone-${zone}`} aria-hidden="true" />}
    </section>
  );
}

/** The name of what a parked area shows. */
function ParkedName({ shows }: { shows: LibraryContent }) {
  const name = useShownContent(shows)?.detail?.entry.name;
  return <span className="small">{name ?? "Something kept aside"}</span>;
}

/** What a layout had no room for, kept until there is. */
function KeptAside({ dashboard, panes }: { dashboard: string; panes: readonly Pane[] }) {
  const parked = panes.filter((p) => !p.rect && libraryIn(p));
  if (!parked.length) return null;
  return (
    <div className="dash-aside" role="region" aria-label={`Kept aside (${parked.length})`}>
      <span className="small faint">Kept aside ({parked.length})</span>
      <ul>
        {parked.map((p) => (
          <li key={p.id}>
            <ParkedName shows={libraryIn(p)!} />
            <button type="button" className="link small strong" onClick={() => void unparkArea(dashboard, p.id)}>
              Put back
            </button>
            <button type="button" className="link small" onClick={() => void emptyArea(dashboard, p.id)}>
              Remove
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The widgets and apps of your Libraries whose words match `q`, read
 *  again as typing stops and whenever a Library is. */
function usePickable(q: string): { found: Held[]; reading: boolean } {
  const hubs = useChat(useShallow(libraryHubs));
  const read = useLibrary((s) => s.items);
  const [found, setFound] = useState<{ q: string; held: Held[] } | null>(null);
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      void Promise.all(
        hubs.map((hub) =>
          libraryOf(hub)
            .list({ status: null, q })
            .then((items) => items.filter((i) => i.kind !== "feed").map((item) => ({ hubId: hub.id, item })))
            .catch((e: unknown) => {
              console.warn(`couldn’t read the Library on ${hub.label}:`, e);
              return [];
            }),
        ),
      ).then((all) => live && setFound({ q, held: all.flat() }));
    }, SEARCH_WAIT_MS);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [hubs, q, read]);
  return { found: found?.held ?? [], reading: found?.q !== q };
}

/** One widget or app to add: dragged onto an area, or clicked into the
 *  next free one. */
function Pickable({ dashboard, held, on }: { dashboard: string; held: Held; on: boolean }) {
  const press = useDragPress();
  const shows = contentOf({ hub: held.hubId, item: held.item.id, follow: "published" });
  const meta = [KIND[held.item.kind], sourceOf(held.item.wired), on ? "on this dashboard" : ""].filter(Boolean).join(" · ");
  return (
    <li>
      <button
        type="button"
        className="dash-pick"
        data-drag-handle
        onPointerDown={(e) => press(e, (x, y) => startPaneDrag(undefined, shows, held.item.name, x, y))}
        onClick={() => !paneJustDragged() && void placeOn(dashboard, shows)}
      >
        <b className="dash-pick-name">{held.item.name}</b>
        <span className="small faint">{meta}</span>
      </button>
    </li>
  );
}

/** The layouts: the one the dashboard is now is checked. */
function Layouts({ dashboard, panes }: { dashboard: string; panes: readonly Pane[] }) {
  return <PresetRadios presets={DASHBOARD_PRESETS} now={presetOfPanes(panes)} onPick={(p) => void layOutAs(dashboard, p)} className="dash-presets" />;
}

/** Edit layout's drawer: what can be added, and the layouts. */
function Drawer({ dashboard, panes }: { dashboard: Dashboard; panes: readonly Pane[] }) {
  const [q, setQ] = useState("");
  const { found, reading } = usePickable(q);
  const canAsk = useCanAskDesk();
  const on = new Set(dashboard.placements.map((p) => `${p.hub}/${p.item}`));
  return (
    <aside className="screen-side dash-drawer" aria-label="Add to this dashboard">
      <h2 className="dash-drawer-title">Add to this dashboard</h2>
      <p className="small muted">Drag onto an area, or onto its edge to split it. A click puts it in the next free area.</p>
      <input type="search" className="lib-search dash-search" placeholder="Search the library" aria-label="Search the library" value={q} onChange={(e) => setQ(e.target.value)} />
      <ul className="dash-picks" aria-label="Widgets and apps">
        {found.map((h) => (
          <Pickable key={`${h.hubId}/${h.item.id}`} dashboard={dashboard.id} held={h} on={on.has(`${h.hubId}/${h.item.id}`)} />
        ))}
      </ul>
      {!found.length && <p className="small muted">{reading ? "Reading your Library…" : q.trim() ? "Nothing matches that." : "No widgets or apps yet."}</p>}
      {canAsk && (
        <button type="button" className="btn dash-ask" onClick={() => askDeskTo(makeAsk("widget"))}>
          Ask Desk to make a new widget…
        </button>
      )}
      <h3 className="lib-aside-label">Layout</h3>
      <Layouts dashboard={dashboard.id} panes={panes} />
    </aside>
  );
}

/** The chip that follows the pointer while an item of a Library is
 *  dragged. */
function DragChip() {
  const name = useGridDrag((s) => (s.item?.content.kind === "library" ? s.item.name : null));
  const at = useGridDrag((s) => s.at);
  if (!name || !at) return null;
  return createPortal(
    <div className="drag-chip gpane-chip" style={{ left: at.x + 12, top: at.y + 8 }} aria-hidden="true">
      {name}
    </div>,
    document.body,
  );
}

/** The dashboard's name; double-click (or Enter) to rename it. */
function Name({ dashboard }: { dashboard: Dashboard }) {
  const [editing, setEditingName] = useState(false);
  const { said, run } = useRun();
  if (editing) {
    return (
      <RenameField
        label="Dashboard name"
        initial={dashboard.name}
        mono={false}
        onDone={(name) => {
          setEditingName(false);
          if (name !== null) void run(() => renameDashboard(dashboard.id, name));
        }}
      />
    );
  }
  return (
    <>
      <h1
      className="display-lg dash-name"
      title="Double-click to rename"
      tabIndex={0}
      onDoubleClick={() => setEditingName(true)}
      onKeyDown={(e) => e.key === "Enter" && setEditingName(true)}
    >
      {dashboard.name}
      </h1>
      <Said said={said} />
    </>
  );
}

function ThemePick({ dashboard, missing }: { dashboard: Dashboard; missing: boolean }) {
  const custom = useThemeStore((s) => s.custom);
  const desk = useTheme();
  return (
    <label className="dash-theme small">
      <span className="faint">Theme</span>
      <select value={dashboard.theme} onChange={(e) => void setTheme(dashboard.id, e.target.value)}>
        <option value={DESK_THEME}>Desk’s theme ({desk.spec.name})</option>
        {missing && <option value={dashboard.theme}>{dashboard.theme} (not on this Desk)</option>}
        {allThemes(custom).map((t) => (
          <option key={t.id} value={t.id}>
            {t.name}
          </option>
        ))}
      </select>
    </label>
  );
}

function Board({ dashboard }: { dashboard: Dashboard }) {
  const { editing, said } = useDashboards(useShallow((s) => ({ editing: s.editing, said: s.said })));
  const look = useDashboardLook(dashboard.theme);
  const panes = useMemo(() => panesOf(dashboard), [dashboard]);
  const shown = laidOut(panes);
  const lines = useShown(useShallow((s) => dashboard.placements.map((p) => s.items[shownKey(p.hub, p.item, pinnedOf(p))])));
  const area = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => refreshRichTheme(), [look.style]);
  return (
    <main className="screen dashboard" aria-label={dashboard.name} style={look.style} data-theme={look.dark === undefined ? undefined : look.dark ? "dark" : "light"}>
      <div className="dash-main">
        <header className="screen-head dash-head">
          <div className="dash-title">
            <Name dashboard={dashboard} />
            <span className="small muted">{showsLine(lines)} · updated live</span>
          </div>
          <span className="lib-gap" />
          <ThemePick dashboard={dashboard} missing={look.missing} />
          <button type="button" className={`btn ${editing ? "btn-signal" : ""} dash-edit`} aria-pressed={editing} onClick={() => setEditing(!editing)}>
            {editing ? "Done" : "Edit layout"}
          </button>
        </header>
        {look.missing && <p className="small muted dash-note">The theme “{dashboard.theme}” isn’t on this Desk any more, so it’s drawn in Desk’s own.</p>}
        <Said said={said} className="dash-note" />
        <div className="dash-canvas">
          <div className="dash-inner" ref={area}>
            {shown.map((p) => (
              <AreaBox key={p.id} dashboard={dashboard.id} pane={p} editing={editing} alone={shown.length === 1} />
            ))}
            {editing &&
              splitters(panes).map((s) => (
                <SplitterHandle key={splitterKey(s)} panes={panes} splitter={s} area={area} label="Resize areas" onMove={(to) => void moveEdge(dashboard.id, s, to)} />
              ))}
          </div>
        </div>
        {editing && <KeptAside dashboard={dashboard.id} panes={panes} />}
      </div>
      {editing && <Drawer dashboard={dashboard} panes={panes} />}
      <DragChip />
    </main>
  );
}

/** The Dashboards view: the dashboard picked, else the Overview (see
 *  `shownDashboard`); on a computer without a hub of its own, what needs
 *  you on the others (see `startsOnNeeds`); else a way to one. */
export function DashboardView() {
  const hub = useChat(dashboardsHub);
  const needs = useChat(startsOnNeeds);
  const { listed, dashboard } = useDashboards(useShallow((s) => ({ listed: s.listed, dashboard: shownDashboard(s) })));
  const { said, run } = useRun();
  // Where Desk starts: what waits on you (from the hubs whose links don't
  // say when it moves), the overview and the overseer are read every minute.
  useFloorTick(true);
  useOverviewReads();
  useEffect(() => {
    if (hub && !listed) void readDashboards().catch((e: unknown) => console.warn("couldn’t read your dashboards:", e));
  }, [hub, listed]);
  if (dashboard) return <Board key={dashboard.id} dashboard={dashboard} />;
  if (needs) return <NeedsView />;
  const words = !hub
    ? "Dashboards need Desk’s own hub, which isn’t running just now."
    : !listed
      ? "Reading your dashboards…"
      : "No dashboards yet. Make one, then add widgets and apps from your Library.";
  return (
    <main className="screen dashboard dash-none" aria-label="Dashboards">
      <p className="muted">{words}</p>
      {hub && listed && (
        <button type="button" className="btn btn-signal" onClick={() => void run(newDashboard)}>
          New dashboard
        </button>
      )}
      <Said said={said} />
    </main>
  );
}
