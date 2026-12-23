/** Back to the newest message from further up: how many have come since,
 *  once any have; `endKey` where End does it too. */
export function JumpPill({ arrived = 0, endKey = false, onClick }: { arrived?: number; endKey?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      className="jump-pill"
      title={endKey ? "Jump to latest (End)" : "Jump to latest"}
      aria-label={arrived > 0 ? `Jump to latest, ${arrived} new` : "Jump to latest"}
      aria-live="polite"
      onClick={onClick}
    >
      <span aria-hidden="true">↓</span> {arrived > 0 ? `${arrived} new` : "Jump to latest"}
    </button>
  );
}
