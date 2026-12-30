import { useLayoutEffect, useRef } from "react";
import { useSwapped } from "./layout";
import { putThreadAway } from "./store";

/** The row of thread `key` in the list, else the list's search field. */
const listPlaceOf = (key: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`.threads-list .threads-row[data-thread="${CSS.escape(key)}"]`) ?? document.querySelector<HTMLElement>(".threads-list .threads-search input");

/** The way back from thread `thread` (its key) to the list while it shows
 *  in the list's place: focus left in the list comes to it, and goes back
 *  to the thread's row. */
export function BackToThreads({ thread }: { thread: string }) {
  const swapped = useSwapped();
  const ref = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (swapped && document.activeElement?.closest(".threads")) ref.current?.focus();
  }, [swapped]);
  if (!swapped) return null;
  return (
    <button
      ref={ref}
      type="button"
      className="threads-icon-btn threads-back"
      aria-label="Back to Threads"
      title="Back to Threads"
      onClick={() => {
        putThreadAway();
        requestAnimationFrame(() => listPlaceOf(thread)?.focus());
      }}
    >
      <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M19 12H5M11 6l-6 6 6 6" />
      </svg>
    </button>
  );
}
