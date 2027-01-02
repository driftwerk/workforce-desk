// A sidebar section (Grids, Rooms, Boards, Calendars, Apps, Groups, Recently ended): its name
// with a chevron that opens and closes it, its "+" where things are made in it, and what it lists. Closed, its header shows
// what's for you inside, so nothing is hidden silently. Whether each is
// closed is remembered in this browser's storage.

import { useId, useRef, useState, type ReactNode } from "react";
import { create } from "zustand";
import type { Badge } from "../unread/badges";
import { Menu, type MenuEntry } from "../ui/Menu";
import { Marks } from "../unread/Marks";

export type SectionId = "grids" | "rooms" | "boards" | "calendars" | "dashboards" | "apps" | "groups" | "ended";

export const SECTIONS_KEY = "desk.sidebar.closed";

const readClosed = (): Partial<Record<SectionId, boolean>> => {
  try {
    const v = JSON.parse(localStorage.getItem(SECTIONS_KEY) ?? "{}") as unknown;
    if (!v || typeof v !== "object") return {};
    return Object.fromEntries(Object.entries(v).filter(([, c]) => c === true)) as Partial<Record<SectionId, boolean>>;
  } catch {
    return {};
  }
};

export const useSections = create<{ closed: Partial<Record<SectionId, boolean>> }>(() => ({ closed: readClosed() }));

/** Opens or closes section `id`, and remembers it. */
export const setSectionOpen = (id: SectionId, open: boolean): void => {
  if (!useSections.getState().closed[id] === open) return;
  const closed = { ...useSections.getState().closed };
  if (open) delete closed[id];
  else closed[id] = true;
  useSections.setState({ closed });
  try {
    localStorage.setItem(SECTIONS_KEY, JSON.stringify(closed));
  } catch {
    // Not kept (storage off or full): it is still closed until Desk restarts.
  }
};

/** Reads what was remembered again (for tests). */
export const reloadSections = (): void => useSections.setState({ closed: readClosed() });

function Plus() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <path d="M7 2v10M2 7h10" />
    </svg>
  );
}

export function SideSection({
  id,
  label,
  className = "",
  newLabel,
  onNew,
  newMenu,
  badge,
  marks,
  title,
  bare = false,
  children,
}: {
  id: SectionId;
  label: string;
  className?: string;
  /** The "+"'s label, as "New room"; a section nothing is made in has none. */
  newLabel?: string;
  onNew?: () => void;
  /** More than one way to make one: the "+" opens these (the first is
   *  `onNew`'s) instead of making one at once. */
  newMenu?: MenuEntry[];
  /** What's for you inside, shown on the header while it's closed. */
  badge?: Badge;
  /** In place of `badge`: what draws it, drawn only while it's closed (so
   *  an open section doesn't read what only its closed header shows). */
  marks?: ReactNode;
  /** The header's tooltip, as "Boards (⌘B)". */
  title?: string;
  /** Only what it lists, without its header and whether or not it is closed
   *  (which stays as it was). */
  bare?: boolean;
  children: ReactNode;
}) {
  const open = useSections((s) => !s.closed[id]) || bare;
  const body = useId();
  const plus = useRef<HTMLButtonElement>(null);
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  return (
    <div className={`side-section ${className}`.trim()} role="region" aria-label={label}>
      {!bare && (
        <span className="side-label side-label-action side-head">
          <button type="button" className="side-toggle" title={title} aria-expanded={open} aria-controls={open ? body : undefined} onClick={() => setSectionOpen(id, !open)}>
            <span className={`grp-chevron ${open ? "open" : ""}`} aria-hidden="true">
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.8">
                <path d="M3 2l4 3-4 3" />
              </svg>
            </span>
            <span className="side-toggle-name">{label}</span>
            {!open && (marks ?? (badge && <Marks badge={badge} />))}
          </button>
          {newLabel && (
            <button
              ref={plus}
              type="button"
              className="icon-btn-sm"
              aria-label={newLabel}
              title={newLabel}
              aria-haspopup={newMenu ? "menu" : undefined}
              aria-expanded={newMenu ? !!menuAt : undefined}
              onClick={() => {
                // What's made shows in it.
                setSectionOpen(id, true);
                if (!newMenu) return onNew?.();
                const r = plus.current?.getBoundingClientRect();
                setMenuAt({ x: r?.left ?? 0, y: r?.bottom ?? 0 });
              }}
            >
              <Plus />
            </button>
          )}
          {newMenu && menuAt && (
            <Menu
              label={newLabel ?? label}
              at={menuAt}
              entries={newMenu}
              onClose={(refocus) => {
                if (refocus) plus.current?.focus();
                setMenuAt(null);
              }}
            />
          )}
        </span>
      )}
      {open && (
        <div id={body} className="side-section-body">
          {children}
        </div>
      )}
    </div>
  );
}
