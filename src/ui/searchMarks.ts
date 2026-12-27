import { useEffect, useState } from "react";

// Marking what a search found where it is shown: its words in the messages
// of a pane, with the CSS Custom Highlight API.

const HIGHLIGHTS = "CSS" in globalThis && "highlights" in CSS;

/** Counts each settled change to what `pane` shows while `watching`:
 *  edits, deletes, a reply growing and markdown rendered late, which no
 *  state alone sees. */
export function usePaneChanges(pane: HTMLElement | null, watching: boolean): number {
  const [changed, setChanged] = useState(0);
  useEffect(() => {
    if (!pane || !watching || typeof MutationObserver === "undefined") return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const seen = new MutationObserver(() => {
      // Settled, not per token of an answer streaming in.
      clearTimeout(timer);
      timer = setTimeout(() => setChanged((n) => n + 1), 150);
    });
    seen.observe(pane, { childList: true, subtree: true, characterData: true });
    return () => {
      clearTimeout(timer);
      seen.disconnect();
    };
  }, [pane, watching]);
  return changed;
}

/** The marks a search's words get, and those of the match chosen. */
export interface MarkNames {
  all: string;
  current: string;
}

const DM_MARKS: MarkNames = { all: "dm-search", current: "dm-search-current" };

/** The marks of a search inside a thread. */
export const FIND_MARKS: MarkNames = { all: "thread-find", current: "thread-find-current" };

/** Marks the words of `terms` in `pane`'s messages, and those in message
 *  `current` as the one chosen, with the CSS Custom Highlight API (an
 *  engine without it marks nothing), under `names`. Cleared when the search
 *  closes. */
export function useSearchMarks(pane: HTMLElement | null, terms: readonly string[], current: string | null, version: unknown, names: MarkNames = DM_MARKS): void {
  const key = terms.join("\u0000");
  const changed = usePaneChanges(pane, terms.length > 0);
  useEffect(() => {
    if (!HIGHLIGHTS || !pane) return;
    const all: Range[] = [];
    const cur: Range[] = [];
    if (terms.length) {
      for (const row of pane.querySelectorAll<HTMLElement>("[data-message-id]")) {
        const body = row.querySelector(".msg-body") ?? row;
        const walk = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
        for (let node = walk.nextNode(); node; node = walk.nextNode()) {
          const text = node.textContent?.toLowerCase() ?? "";
          for (const t of terms) {
            for (let at = text.indexOf(t); at >= 0; at = text.indexOf(t, at + t.length)) {
              const r = document.createRange();
              r.setStart(node, at);
              r.setEnd(node, at + t.length);
              (row.dataset.messageId === current ? cur : all).push(r);
            }
          }
        }
      }
    }
    const reg = (CSS as unknown as { highlights: Map<string, unknown> }).highlights;
    const H = (globalThis as unknown as { Highlight: new () => unknown }).Highlight;
    if (!terms.length) return;
    const add = (all: Range[]) => {
      const h = new H();
      for (const r of all) (h as unknown as { add: (r: Range) => void }).add(r);
      return h;
    };
    reg.set(names.all, add(all));
    reg.set(names.current, add(cur));
    return () => {
      reg.delete(names.all);
      reg.delete(names.current);
    };
    // `terms` is read through `key`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pane, key, current, version, changed, names.all, names.current]);
}
