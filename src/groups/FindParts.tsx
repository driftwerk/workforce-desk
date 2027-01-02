// What "Find a session" draws in the sidebar: the field under Needs you, the
// line above the foot that says which hidden sessions need you, and, among
// the groups, the marked matches, those that only mention it, and none.

import { useRef, type ReactNode } from "react";
import { useSettings } from "../settings/store";
import { ariaKeys, shortcutLabel } from "../shortcuts/keys";
import { useAppShortcut } from "../shortcuts/manager";
import { requestFocus, useFocusRequest } from "../shell/focus";
import { useUi } from "../shell/ui";
import { clearFind, hits, moveFind, rowPress, setFind, showNeeds, sought, toggleMore, useFind } from "./find";

/** Where focus is asked for to type in the field. */
const FIND_FOCUS = "find";

/** ⌘P goes to the field: from a text field or a terminal pane too, and from
 *  Settings, which it closes; not behind a dialog or an open menu. */
export function useFindShortcut(): void {
  useAppShortcut("findSession", () => {
    if (document.querySelector('[aria-modal="true"], [role="menu"]')) return;
    useUi.getState().closeSettings();
    requestFocus(FIND_FOCUS);
  });
}

const Lens = () => (
  <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
    <circle cx="6" cy="6" r="3.9" />
    <path d="M9 9l3.2 3.2" />
  </svg>
);

/** The field: ↑ and ↓ move among what's found, Enter opens the one selected
 *  and puts the sidebar back, Escape puts it back, and leaves the field when
 *  it's empty. */
export function FindField() {
  const input = useRef<HTMLInputElement>(null);
  const text = useFind((s) => s.text);
  const on = useFind((s) => sought(s) !== "");
  const { order, selected, says, count, needsShown } = useFind((s) => s.results);
  const keys = useSettings((s) => s.keys.findSession);
  // Asked for from anywhere (⌘P): what was typed is there to type over.
  useFocusRequest(FIND_FOCUS, {
    current: {
      focus: () => {
        input.current?.focus();
        input.current?.select();
      },
    },
  });
  return (
    <div className={`find${on ? " find-on" : ""}`} role="search">
      <Lens />
      <input
        ref={input}
        type="text"
        role="searchbox"
        aria-label="Find a session"
        aria-keyshortcuts={ariaKeys(keys)}
        placeholder="Find a session"
        title={text ? undefined : `Find a session (${shortcutLabel(keys)})`}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        value={text}
        onChange={(e) => setFind(e.target.value)}
        onKeyDown={(e) => {
          // Still composing a character: the keys are the input method's.
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "Escape") {
            // Only this: not a panel or an answer that Escape also closes.
            e.preventDefault();
            e.stopPropagation();
            if (text) clearFind();
            else input.current?.blur();
          } else if (on && (e.key === "ArrowDown" || e.key === "ArrowUp") && !e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
            e.preventDefault();
            moveFind(e.key === "ArrowUp" ? -1 : 1);
          } else if (on && e.key === "Enter") {
            e.preventDefault();
            if (!e.repeat && selected && rowPress.current?.(selected)) {
              clearFind();
              // Where it opened has the keys now.
              input.current?.blur();
            }
          }
        }}
      />
      {on && (
        <span className="find-count" aria-hidden="true">
          {count}
        </span>
      )}
      {text ? (
        <button
          type="button"
          className="icon-btn-sm find-clear"
          aria-label="Clear Find a session"
          title="Clear (Esc)"
          onClick={() => {
            clearFind();
            input.current?.focus();
          }}
        >
          <svg width="12" height="12" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
            <path d="M3.5 3.5l7 7M10.5 3.5l-7 7" />
          </svg>
        </button>
      ) : (
        <kbd aria-hidden="true">{shortcutLabel(keys)}</kbd>
      )}
      <span className="sr-only" aria-live="polite" data-find-says="">
        {on && <span>{needsShown ? `${count} that ${count === 1 ? "needs" : "need"} you. ` : count === 0 ? "No matches. " : `${count} ${count === 1 ? "match" : "matches"}. `}</span>}
        {on && selected && <span>{`${says}, ${order.indexOf(selected) + 1} of ${order.length}`}</span>}
      </span>
    </div>
  );
}

/** Keeps the pointer's press from taking focus out of the field, so typing
 *  and ↑ ↓ go on. */
const keepsFocus = (e: { preventDefault: () => void }) => e.preventDefault();

/** Above the foot: the sessions that need you which the search hides, and
 *  the way to them. */
export function FindNeeds() {
  const n = useFind((s) => s.results.hiddenNeeds);
  const shown = useFind((s) => s.results.needsShown);
  if (!n) return null;
  return (
    <button type="button" className="find-needs" onMouseDown={keepsFocus} onClick={() => showNeeds(!shown)}>
      <span className="dot dot-blocked" aria-hidden="true" />
      <span className="find-needs-says">
        {shown ? `Showing ${n} that ${n === 1 ? "needs" : "need"} you` : `${n} hidden ${n === 1 ? "session needs" : "sessions need"} you`}
      </span>{" "}
      <b>{shown ? "Back" : "Show"}</b>
    </button>
  );
}

/** `text` with what answers `q` marked. */
export function Hits({ q, text }: { q: string; text: string }) {
  const parts: ReactNode[] = [];
  let at = 0;
  for (const [from, to] of hits(q, text)) {
    parts.push(text.slice(at, from), <mark key={from}>{text.slice(from, to)}</mark>);
    at = to;
  }
  return (
    <>
      {parts}
      {text.slice(at)}
    </>
  );
}

/** The line of those that only mention what was typed, and, open, them. */
export function MoreFound({ text, count, open, children }: { text: string; count: number; open: boolean; children: ReactNode }) {
  return (
    <div className="grp">
      <button type="button" className="find-more" aria-expanded={open} onMouseDown={keepsFocus} onClick={toggleMore}>
        <span className={`grp-chevron ${open ? "open" : ""}`} aria-hidden="true">
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.8">
            <path d="M3 2l4 3-4 3" />
          </svg>
        </span>
        <span>
          {count} more {count === 1 ? "mentions" : "mention"} “{text}” in {count === 1 ? "its" : "their"} title or group
        </span>
      </button>
      {open && (
        <ul className="grp-items" aria-label={`More that mention ${text}`}>
          {children}
        </ul>
      )}
    </div>
  );
}

/** No session, by name or anything else. */
export function NoneFound({ text, onSearchSaid }: { text: string; onSearchSaid?: () => void }) {
  const keys = useSettings((s) => s.keys.searchMemory);
  return (
    <div className="find-none">
      <b>No session matches “{text}”</b>
      <span>Esc brings everything back.</span>
      {onSearchSaid && (
        <button type="button" className="btn btn-sm" onClick={onSearchSaid}>
          Search what was said <kbd>{shortcutLabel(keys)}</kbd>
        </button>
      )}
    </div>
  );
}
