import { useState } from "react";
import { useChat } from "../chat/store";
import { Said, useRun } from "../calendars/run";
import { MoreIcon } from "../groups/rows";
import { useDesk } from "../hub/store";
import { SideSection } from "../shell/SideSection";
import { Confirm } from "../ui/Confirm";
import { Menu } from "../ui/Menu";
import { RenameField } from "../ui/RenameField";
import type { Dashboard } from "./api";
import { dashboardsHub, deleteDashboard, newDashboard, openDashboard, renameDashboard, useDashboards } from "./store";
import "../styles/dashboards.css";

function Row({ dashboard, onMenu }: { dashboard: Dashboard; onMenu: (at: { x: number; y: number }, from: HTMLElement) => void }) {
  const shown = useDesk((s) => s.view === "dashboard");
  const picked = useDashboards((s) => s.open === dashboard.id);
  const on = shown && picked;
  return (
    <li className="gi-wrap side-item">
      <button type="button" className={`gi dash-row${on ? " on" : ""}`} aria-current={on ? "page" : undefined} onClick={() => openDashboard(dashboard.id)}>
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

/** The sidebar's Dashboards: each of yours, then a new one. Shown when
 *  Desk's own hub keeps your Library. */
export function DashboardsSection() {
  const hub = useChat(dashboardsHub);
  const dashboards = useDashboards((s) => s.dashboards);
  const [menu, setMenu] = useState<{ dashboard: Dashboard; at: { x: number; y: number }; from: HTMLElement } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Dashboard | null>(null);
  const { said, run } = useRun();
  if (!hub) return null;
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
