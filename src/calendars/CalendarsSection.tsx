import { useState } from "react";
import { useChat } from "../chat/store";
import { MoreIcon } from "../groups/rows";
import { useDesk } from "../hub/store";
import { SideSection } from "../shell/SideSection";
import { Confirm } from "../ui/Confirm";
import { Menu } from "../ui/Menu";
import { plainError } from "../ui/plainError";
import { RenameField } from "../ui/RenameField";
import type { SavedView } from "./api";
import { calendarsHub, changeView, openAdding, openCalendars, removeView, useCalendars, viewFromTicked } from "./store";
import "../styles/calendars.css";

function Row({ name, view, onMenu }: { name: string; view: string | null; onMenu?: (at: { x: number; y: number }, from: HTMLElement) => void }) {
  const picked = useCalendars((s) => s.open === view);
  const on = useDesk((s) => s.view === "calendars") && picked;
  return (
    <li className="gi-wrap side-item">
      <button type="button" className={`gi cal-row${on ? " on" : ""}`} aria-current={on ? "page" : undefined} onClick={() => openCalendars(view)}>
        <span className="gi-name">{name}</span>
      </button>
      {onMenu && (
        <button
          type="button"
          className="icon-btn-sm side-more"
          aria-label={`${name} options`}
          aria-haspopup="menu"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            onMenu({ x: r.left, y: r.bottom }, e.currentTarget);
          }}
        >
          <MoreIcon />
        </button>
      )}
    </li>
  );
}

/** The sidebar's Calendars: Everything, each saved view, and adding a
 *  calendar. Shown when the hub Desk runs keeps calendars. */
export function CalendarsSection() {
  const hub = useChat(calendarsHub);
  const views = useCalendars((s) => s.views);
  const [menu, setMenu] = useState<{ view: SavedView; at: { x: number; y: number }; from: HTMLElement } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [removing, setRemoving] = useState<SavedView | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  if (!hub) return null;
  const run = (act: Promise<void>) => {
    setSaid(null);
    act.catch((e: unknown) => setSaid(plainError(e)));
  };
  return (
    <SideSection id="calendars" label="Calendars" newLabel="Add or new calendar" onNew={() => openAdding()}>
      <ul className="grp-items" aria-label="Calendars">
        <Row name="Everything" view={null} />
        {views.map((v) =>
          renaming === v.id ? (
            <li key={v.id} className="gi-wrap side-item">
              <RenameField
                label={`Rename ${v.name}`}
                initial={v.name}
                mono={false}
                onDone={(name) => {
                  setRenaming(null);
                  if (name?.trim() && name.trim() !== v.name) run(changeView(v.id, { name: name.trim() }));
                }}
              />
            </li>
          ) : (
            <Row key={v.id} name={v.name} view={v.id} onMenu={(at, from) => setMenu({ view: v, at, from })} />
          ),
        )}
        <li className="gi-wrap side-item">
          <button type="button" className="gi cal-row cal-row-add" onClick={() => openAdding()}>
            <span className="gi-name">+ Add or new calendar</span>
          </button>
        </li>
      </ul>
      {said && (
        <p className="small state-blocked cal-side-said" role="alert">
          {said}
        </p>
      )}
      {menu && (
        <Menu
          label={`${menu.view.name} options`}
          at={menu.at}
          entries={[
            { kind: "item", label: "Open", onSelect: () => openCalendars(menu.view.id) },
            { kind: "item", label: "Rename…", onSelect: () => setRenaming(menu.view.id) },
            { kind: "item", label: "Use the calendars ticked now", onSelect: () => run(viewFromTicked(menu.view.id)) },
            { kind: "separator" },
            { kind: "item", label: "Delete view…", onSelect: () => setRemoving(menu.view) },
          ]}
          onClose={(refocus) => {
            if (refocus) menu.from.focus();
            setMenu(null);
          }}
        />
      )}
      {removing && (
        <Confirm title={`Delete ${removing.name}?`} action="Delete view" onConfirm={() => removeView(removing.id)} onClose={() => setRemoving(null)}>
          <p className="muted">The view goes; its calendars and their events stay.</p>
        </Confirm>
      )}
    </SideSection>
  );
}
