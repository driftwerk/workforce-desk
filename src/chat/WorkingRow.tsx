import { useEffect, useState } from "react";
import { statusOf, type Working } from "./conversation";
import { Actions } from "./Actions";
import type { ToolCall } from "./types";

/** Now, a second at a time while `ticking`: what a status line's timer
 *  counts from. */
export function useNow(ticking = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [ticking]);
  return now;
}

/** What an answer on its way is doing: animated dots, and the status line,
 *  "Thinking · 12s", a tool's line or a rate limit's wait. */
export function StatusLine({ working }: { working: Working }) {
  const now = useNow();
  return (
    <span className="working-line">
      <span className="dots" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
      <span className="muted">{statusOf(working, now)}</span>
    </span>
  );
}

export function ToolChips({ tools, live = true }: { tools: ToolCall[]; live?: boolean }) {
  return (
    <Actions items={tools} live={live}>
      {(shown, first) => (
        <span className="msg-tools">
          {shown.map((t, i) => (
            <span key={first + i} className={`chip ${t.done ? "" : "chip-live"}`}>
              {t.name}
            </span>
          ))}
        </span>
      )}
    </Actions>
  );
}
