import { useShallow } from "zustand/react/shallow";
import { useChat } from "../chat/store";
import { useDesk } from "../hub/store";
import "../styles/notices.css";
import { Badge } from "../ui/Badge";
import { noticeHubs, showHistory, useNotices } from "./sync";

/** Notifications' row in the sidebar, beside Unread: how many of yours
 *  wait for you across your hubs; it opens History. Shown while any of
 *  your hubs keeps notifications. */
export function NoticesRow() {
  const hubs = useChat(useShallow(noticeHubs));
  const waiting = useNotices((s) => hubs.reduce((n, h) => n + (s.unseen[h.id] ?? 0), 0));
  const on = useDesk((s) => s.view === "notices");
  if (!hubs.length) return null;
  const says = `${waiting} unseen`;
  return (
    <button
      type="button"
      className={`side-unread side-notices${on ? " on" : ""}`}
      aria-current={on ? "page" : undefined}
      title={waiting ? `Notifications: ${says}` : "Notifications"}
      onClick={() => showHistory(null)}
    >
      <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true" className="side-notices-icon">
        <path d="M3.5 9.5V6.5a3.5 3.5 0 0 1 7 0v3l1 1.5h-9l1-1.5ZM5.8 12.5a1.3 1.3 0 0 0 2.4 0" />
      </svg>
      <span className="gi-name">Notifications</span>
      {waiting > 0 && <Badge count={waiting} says={says} />}
    </button>
  );
}
