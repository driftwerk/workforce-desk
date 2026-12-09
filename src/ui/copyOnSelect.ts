// Copy on select, as Claude Code's terminal does: text selected with the
// mouse in a conversation is on the clipboard as the button is let go, so
// it pastes anywhere without ⌘C.

import { useEffect, useState } from "react";

/** How long "Copied" shows beside the pointer. */
export const COPIED_FOR_MS = 1200;

/** The text selected inside `el`, or null when nothing is, or the
 *  selection starts or ends outside it (a drag that left the pane). */
export function selectedIn(el: HTMLElement, selection: Selection | null = window.getSelection()): string | null {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const { anchorNode, focusNode } = selection;
  if (!anchorNode || !focusNode || !el.contains(anchorNode) || !el.contains(focusNode)) return null;
  const text = selection.toString();
  return text.trim() ? text : null;
}

/** Copies what the mouse selects inside `el` as the button is let go. A
 *  selection in a field (the composer, an edit) is left alone: it is
 *  being edited, not taken. Returns where to say "Copied" (beside the
 *  pointer, for a moment), or null. */
export function useCopyOnSelect(el: HTMLElement | null): { x: number; y: number } | null {
  const [copied, setCopied] = useState<{ x: number; y: number } | null>(null);
  useEffect(() => {
    if (!el) return;
    let hide: ReturnType<typeof setTimeout> | undefined;
    const up = (e: MouseEvent) => {
      if (e.button !== 0) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest("input, textarea, [contenteditable='true']")) return;
      const text = selectedIn(el);
      if (!text) return;
      const at = { x: e.clientX, y: e.clientY };
      void Promise.resolve()
        .then(() => navigator.clipboard.writeText(text))
        .then(() => {
          clearTimeout(hide);
          setCopied(at);
          hide = setTimeout(() => setCopied(null), COPIED_FOR_MS);
        })
        .catch(() => undefined);
    };
    el.addEventListener("mouseup", up);
    return () => {
      el.removeEventListener("mouseup", up);
      clearTimeout(hide);
    };
  }, [el]);
  return copied;
}
