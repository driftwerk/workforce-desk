import { useChat } from "../chat/store";
import { useDesk } from "../hub/store";
import { libraryHubs, openLibrary } from "./store";
import "../styles/library.css";

/** The Library's row in the sidebar: shown while any of your hubs keeps
 *  one. */
export function LibraryRow() {
  const shown = useChat((s) => libraryHubs(s).length > 0);
  const on = useDesk((s) => s.view === "library");
  if (!shown) return null;
  return (
    <button type="button" className={`side-unread side-library${on ? " on" : ""}`} aria-current={on ? "page" : undefined} onClick={() => openLibrary()}>
      <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true" className="side-library-icon">
        <rect x="1.5" y="2" width="3" height="10" rx="0.8" />
        <rect x="5.5" y="2" width="3" height="10" rx="0.8" />
        <path d="M9.6 2.6l2.6-.7 2 9.6-2.6.7Z" />
      </svg>
      <span className="gi-name">Library</span>
    </button>
  );
}
