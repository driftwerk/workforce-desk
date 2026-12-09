// Copy on select, as Claude Code's terminal does: text selected with the
// mouse in a conversation is on the clipboard as the button is let go, so
// it pastes anywhere without ⌘C.

import { useEffect } from "react";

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
 *  being edited, not taken. */
export function useCopyOnSelect(el: HTMLElement | null): void {
  useEffect(() => {
    if (!el) return;
    const up = (e: MouseEvent) => {
      if (e.button !== 0) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest("input, textarea, [contenteditable='true']")) return;
      const text = selectedIn(el);
      if (text) void Promise.resolve().then(() => navigator.clipboard.writeText(text)).catch(() => undefined);
    };
    el.addEventListener("mouseup", up);
    return () => el.removeEventListener("mouseup", up);
  }, [el]);
}
