import { useState } from "react";
import { useChat } from "../chat/store";
import { Said, useRun } from "../calendars/run";
import { MoreIcon } from "../groups/rows";
import { useDesk } from "../hub/store";
import { useSettings } from "../settings/store";
import { SideSection } from "../shell/SideSection";
import { ariaKeys, shortcutLabel, withDigit } from "../shortcuts/keys";
import { Confirm } from "../ui/Confirm";
import { Menu } from "../ui/Menu";
import { RenameField } from "../ui/RenameField";
import type { Dashboard } from "./api";
import { OVERVIEW, dashboardsHub, deleteDashboard, newDashboard, openDashboard, openOverview, renameDashboard, shownDashboard, startsOnNeeds, useDashboards } from "./store";
import "../styles/dashboards.css";

/** Go to's first number, which opens the Overview. */
function useOverviewKey(): string | null {
  const goTo = useSettings((s) => s.keys.goTo);
  return goTo ? withDigit(goTo, 1) : null;
}

/** A row's lit state and its Go to key, as `title` and `aria-keyshortcuts`. */
const rowProps = (name: string, on: boolean, key: string | null) => ({
  className: `gi dash-row${on ? " on" : ""}`,
  "aria-current": on ? ("page" as const) : undefined,
  title: key ? `${name} (${shortcutLabel(key)})` : undefined,
  "aria-keyshortcuts": key ? ariaKeys(key) : undefined,
});

function Row({ dashboard, onMenu }: { dashboard: Dashboard; onMenu: (at: { x: number; y: number }, from: HTMLElement) => void }) {
  const shown = useDesk((s) => s.view === "dashboard");
  const picked = useDashboards((s) => shownDashboard(s)?.id === dashboard.id);
  const overview = useDashboards((s) => shownDashboard({ dashboards: s.dashboards, open: null })?.id === dashboard.id);
  const key = useOverviewKey();
  return (
    <li className="gi-wrap side-item">
      <button type="button" {...rowProps(dashboard.name, shown && picked, overview ? key : null)} onClick={() => openDashboard(dashboard.id)}>
        <span className="gi-name">{dashboard.name}</span>
      </button>
      <button
        type="button"
        className="icon-btn-sm side-more"
        aria-label={`${dashboard.name} options`}
        aria-haspopup="menu"
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          onMenu({ x: r.left, y: r.bottom }, e.currentTarget);
        }}
      >
        <MoreIcon />
      </button>
    </li>
  );
}

function Unhubbed() {
  const on = useDesk((s) => s.view === "dashboard");
  const key = useOverviewKey();
  return (
    <SideSection id="dashboards" label="Dashboards">
      <ul className="grp-items" aria-label="Dashboards">
        <li className="gi-wrap side-item">
          <button type="button" {...rowProps(OVERVIEW, on, key)} onClick={openOverview}>
            <span className="gi-name">{OVERVIEW}</span>
          </button>
        </li>
      </ul>
    </SideSection>
  );
}

/** The sidebar's Dashboards: each of yours, then a new one; while Desk's
 *  own hub isn't there to keep them, the Overview's row alone, whose view
 *  says why, or nothing while Desk starts on Needs you instead. */
export function DashboardsSection() {
  const hub = useChat(dashboardsHub);
  const needs = useChat(startsOnNeeds);
  const dashboards = useDashboards((s) => s.dashboards);
  const [menu, setMenu] = useState<{ dashboard: Dashboard; at: { x: number; y: number }; from: HTMLElement } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Dashboard | null>(null);
  const { said, run } = useRun();
  if (!hub) return needs ? null : <Unhubbed />;
  const add = () => void run(newDashboard);
  return (
    <SideSection id="dashboards" label="Dashboards" newLabel="New dashboard" onNew={add}>
      <ul className="grp-items" aria-label="Dashboards">
        {dashboards.map((d) =>
          renaming === d.id ? (
            <li key={d.id} className="gi-wrap side-item">
              <RenameField
                label={`Rename ${d.name}`}
                initial={d.name}
                mono={false}
                onDone={(name) => {
                  setRenaming(null);
                  if (name !== null) void run(() => renameDashboard(d.id, name));
                }}
              />
            </li>
          ) : (
            <Row key={d.id} dashboard={d} onMenu={(at, from) => setMenu({ dashboard: d, at, from })} />
          ),
        )}
        <li className="gi-wrap side-item">
          <button type="button" className="gi dash-row dash-row-add" onClick={add}>
            <span className="gi-name">+ New dashboard</span>
          </button>
        </li>
      </ul>
      <Said said={said} className="dash-side-said" />
      {menu && (
        <Menu
          label={`${menu.dashboard.name} options`}
          at={menu.at}
          entries={[
            { kind: "item", label: "Open", onSelect: () => openDashboard(menu.dashboard.id) },
            { kind: "item", label: "Rename…", onSelect: () => setRenaming(menu.dashboard.id) },
            { kind: "separator" },
            { kind: "item", label: "Delete dashboard…", onSelect: () => setRemoving(menu.dashboard) },
          ]}
          onClose={(refocus) => {
            if (refocus) menu.from.focus();
            setMenu(null);
          }}
        />
      )}
      {removing && (
        <Confirm title={`Delete ${removing.name}?`} action="Delete dashboard" onConfirm={() => deleteDashboard(removing.id)} onClose={() => setRemoving(null)}>
          <p className="muted">The dashboard goes; what it shows stays in your Library.</p>
        </Confirm>
      )}
    </SideSection>
  );
}
