import { useState } from "react";
import { MoreIcon } from "../groups/rows";
import { Confirm } from "../ui/Confirm";
import { Menu } from "../ui/Menu";
import { plainError } from "../ui/plainError";
import { RenameField } from "../ui/RenameField";
import { COLOURS, type Calendar, type Problem } from "./api";
import { calColour } from "./colour";
import { changeCalendar, openAdding, removeCalendar, saveView, setShown } from "./store";

/** Calendars under their headings, in their order. */
export const grouped = (calendars: readonly Calendar[]): { group: string; calendars: Calendar[] }[] =>
  calendars.reduce<{ group: string; calendars: Calendar[] }[]>((acc, c) => {
    const at = acc.find((g) => g.group === c.group);
    if (at) at.calendars.push(c);
    else acc.push({ group: c.group, calendars: [c] });
    return acc;
  }, []);

function SaveView() {
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const [said, setSaid] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!naming)
    return (
      <button type="button" className="link small cal-save-view" onClick={() => setNaming(true)}>
        Save the ticked ones as a view…
      </button>
    );
  const save = async () => {
    setBusy(true);
    setSaid(null);
    try {
      await saveView(name.trim());
      setNaming(false);
      setName("");
    } catch (e) {
      setSaid(plainError(e));
    }
    setBusy(false);
  };
  return (
    <form
      className="cal-save-form"
      aria-label="Save as a view"
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim()) void save();
      }}
    >
      <input
        aria-label="View name"
        placeholder="Work only"
        autoFocus
        value={name}
        disabled={busy}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          e.stopPropagation();
          setNaming(false);
        }}
      />
      <button type="submit" className="btn btn-sm btn-signal" disabled={busy || !name.trim()}>
        Save
      </button>
      {said && (
        <p className="small state-blocked" role="alert">
          {said}
        </p>
      )}
    </form>
  );
}

/** The calendars a view shows, under where they come from, each with its
 *  tick and colour, and what is wrong with it. */
export function CalendarList({ calendars, problems, everything }: { calendars: readonly Calendar[]; problems: readonly Problem[]; everything: boolean }) {
  const [menu, setMenu] = useState<{ calendar: Calendar; at: { x: number; y: number }; from: HTMLElement } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Calendar | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const run = (act: Promise<void>) => {
    setSaid(null);
    act.catch((e: unknown) => setSaid(plainError(e)));
  };
  const problemOf = (c: Calendar): string | undefined => c.problem ?? problems.find((p) => p.calendar === c.id)?.said;
  return (
    <>
      {grouped(calendars).map(({ group, calendars: list }) => (
        <section key={group} className="cal-group" aria-label={group}>
          <b className="cal-group-head">{group}</b>
          {list.map((c) => (
            <div key={c.id} className="cal-cal" style={calColour(c.colour)}>
              <div className="cal-cal-row">
                {renaming === c.id ? (
                  <RenameField
                    label={`Rename ${c.name}`}
                    initial={c.name}
                    mono={false}
                    onDone={(name) => {
                      setRenaming(null);
                      if (name?.trim() && name.trim() !== c.name) run(changeCalendar(c.id, { name: name.trim() }));
                    }}
                  />
                ) : (
                  <label className="cal-cal-label" data-off={!c.shown || undefined}>
                    <input type="checkbox" checked={c.shown} aria-label={`Show ${c.name}`} onChange={(e) => run(setShown(c.id, e.target.checked))} />
                    <span className="cal-dot" aria-hidden="true" />
                    <span className="cal-cal-name">{c.name}</span>
                    {!c.writable && <span className="tiny faint">read-only</span>}
                  </label>
                )}
                <button
                  type="button"
                  className="icon-btn-sm cal-cal-more"
                  aria-label={`${c.name} options`}
                  aria-haspopup="menu"
                  onClick={(e) => {
                    const r = e.currentTarget.getBoundingClientRect();
                    setMenu({ calendar: c, at: { x: r.left, y: r.bottom }, from: e.currentTarget });
                  }}
                >
                  <MoreIcon />
                </button>
              </div>
              {problemOf(c) && <p className="tiny faint cal-cal-problem">{problemOf(c)}</p>}
            </div>
          ))}
        </section>
      ))}
      {said && (
        <p className="small state-blocked" role="alert">
          {said}
        </p>
      )}
      {everything && calendars.length > 0 && <SaveView />}
      <button type="button" className="cal-add" onClick={() => openAdding()}>
        + Add a calendar
      </button>
      {menu && (
        <Menu
          label={`${menu.calendar.name} options`}
          at={menu.at}
          entries={[
            { kind: "item", label: "Rename…", onSelect: () => setRenaming(menu.calendar.id) },
            {
              kind: "item",
              label: "Colour",
              submenu: COLOURS.map((n) => ({
                kind: "item" as const,
                label: `Colour ${n}`,
                radio: true,
                checked: menu.calendar.colour === n,
                onSelect: () => run(changeCalendar(menu.calendar.id, { colour: n })),
              })),
            },
            { kind: "separator" },
            { kind: "item", label: "Remove from Desk…", onSelect: () => setRemoving(menu.calendar) },
          ]}
          onClose={(refocus) => {
            if (refocus) menu.from.focus();
            setMenu(null);
          }}
        />
      )}
      {removing && (
        <Confirm title={`Remove ${removing.name}?`} action="Remove calendar" onConfirm={() => removeCalendar(removing.id)} onClose={() => setRemoving(null)}>
          <p className="muted">
            {removing.source.kind === "desk"
              ? "It and its events are deleted from Desk."
              : `Desk stops showing it. Nothing changes in ${removing.where}; add it again any time.`}
          </p>
        </Confirm>
      )}
    </>
  );
}
