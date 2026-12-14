import { createPortal } from "react-dom";
import { useCopyOnSelect } from "./copyOnSelect";

/** "Copied", beside the pointer where a selection was copied. */
export function CopiedHint({ at }: { at: { x: number; y: number } | null }) {
  if (!at) return null;
  return createPortal(
    <span className="copied-hint" role="status" style={{ left: at.x + 12, top: at.y + 12 }}>
      Copied
    </span>,
    document.body,
  );
}

/** Copies what the mouse selects in the conversation pane `el`, as Claude
 *  Code does, and says "Copied" beside the pointer. */
export function CopyOnSelect({ el }: { el: HTMLElement | null }) {
  return <CopiedHint at={useCopyOnSelect(el)} />;
}
