import { useDesk } from "../hub/store";
import { muteSessions, untilWords, useMutedNow } from "./muted";

/** That you turned the notifications of the session keyed `session` off,
 *  shown as `name`, and until when: a click turns them back on. Nothing
 *  while they're on. */
export function MutedMark({ session, name, className = "" }: { session: string; name: string; className?: string }) {
  const muted = useMutedNow(session);
  if (!muted) return null;
  const off = `Notifications are off ${muted.by === "project" ? "with its project " : ""}${untilWords(muted.until)}`;
  return (
    <button
      type="button"
      className={`icon-btn-sm muted-mark ${className}`}
      aria-label={`Turn ${name}’s notifications back on`}
      title={`${off}. Click to turn them back on.`}
      onClick={() => {
        const s = useDesk.getState().sessions[session];
        if (s) void muteSessions([s], "off");
      }}
    >
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M4.2 6.2v2.6L3 11h8M12 9.5 11.8 8.8V6a3.8 3.8 0 0 0-6.4-2.8M6.8 13a1.3 1.3 0 0 0 2.4 0M2.5 2.5l11 11" />
      </svg>
    </button>
  );
}
