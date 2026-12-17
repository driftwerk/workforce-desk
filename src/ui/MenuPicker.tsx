import { useRef, useState } from "react";
import { Menu, type MenuEntry } from "./Menu";

/** A choice shown as a button, `chosen` on it, whose `entries` open in a
 *  menu under it; `describedBy` names what says more about it. */
export function MenuPicker({ label, chosen, entries, describedBy }: { label: string; chosen: string; entries: MenuEntry[]; describedBy?: string }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={button}
        type="button"
        className="btn menu-picker"
        aria-haspopup="menu"
        aria-expanded={at !== null}
        aria-label={`${label}: ${chosen}`}
        aria-describedby={describedBy}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setAt({ x: r.left, y: r.bottom + 4 });
        }}
      >
        <span className="menu-picker-name">{chosen}</span>
        <svg width="10" height="10" viewBox="0 0 10 10" fill="currentColor" aria-hidden="true">
          <path d="M1 3.5 5 7.5 9 3.5Z" />
        </svg>
      </button>
      {at && (
        <Menu
          label={label}
          at={at}
          entries={entries}
          onClose={(refocus) => {
            setAt(null);
            if (refocus) button.current?.focus();
          }}
        />
      )}
    </>
  );
}
