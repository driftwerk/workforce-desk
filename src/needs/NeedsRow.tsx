import { useEffect } from "react";
import { useShallow } from "zustand/react/shallow";
import { useChat } from "../chat/store";
import { useFloorTick } from "../floor/store";
import { useDesk } from "../hub/store";
import { Badge, needsYou } from "../ui/Badge";
import { useNeedsRead, useShown } from "./shown";
import { needsHubs, openNeedsPage, readAllNeeds, READ_EVERY_MS } from "./store";

/** Needs you's row in the sidebar, beside Unread and Notifications: how
 *  many things wait on you across your hubs, in the colour waiting on you
 *  is while work is held up; it opens Needs you's page. A hub that couldn't
 *  be read is one quiet mark on it. Every list is read again once a minute
 *  and when Desk comes back to the front, whatever is open. */
export function NeedsRow() {
  const hubs = useChat(useShallow(needsHubs));
  const ids = hubs.map((h) => h.id).join(",");
  const waiting = useShown().filter((s) => !s.snoozed);
  const blocking = waiting.some((s) => s.blocking);
  const { failed } = useNeedsRead();
  const on = useDesk((s) => s.view === "needs");
  useFloorTick(true);
  useEffect(() => {
    const read = () => void readAllNeeds();
    const every = setInterval(read, READ_EVERY_MS);
    window.addEventListener("focus", read);
    return () => {
      clearInterval(every);
      window.removeEventListener("focus", read);
    };
  }, [ids]);
  const says = needsYou(waiting.length);
  const unread = failed.map((f) => f.hub.label).join(", ");
  return (
    <button
      type="button"
      className={`side-unread side-needs${on ? " on" : ""}`}
      aria-current={on ? "page" : undefined}
      title={[waiting.length ? `Needs you: ${says}` : "Needs you", unread && `Couldn’t check ${unread}`].filter(Boolean).join(" · ")}
      onClick={openNeedsPage}
    >
      <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true" className="side-row-icon">
        <circle cx="7" cy="7" r="5.25" />
        <path d="M7 4.2v3.3M7 9.6v.2" strokeLinecap="round" />
      </svg>
      <span className="gi-name">Needs you</span>
      {unread && (
<span className="side-needs-unread" role="img" aria-label={`Couldn’t check ${unread}`} />
      )}
      {waiting.length > 0 && <Badge count={waiting.length} says={says} tone={blocking ? "needs" : undefined} />}
    </button>
  );
}
