import { useLayoutEffect, useRef, type ReactNode } from "react";
import { Icon } from "./icons";

/** Where the person writes, as `label` says it, with what else goes with it
 *  (`beside`) before the words. */
export function Composer({ label, text, onText, onSend, beside }: { label: string; text: string; onText: (text: string) => void; onSend: () => void; beside?: ReactNode }) {
  const ready = text.trim() !== "";
  const field = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const { current } = field;
    if (!current) return;
    current.style.height = "auto";
    current.style.height = `${current.scrollHeight}px`;
  }, [text]);
  return (
    <form
      className="composer"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) onSend();
      }}
    >
      {beside}
      <textarea ref={field} aria-label={label} placeholder={label} rows={1} maxLength={20_000} value={text} onChange={(e) => onText(e.target.value)} />
      <button type="submit" aria-label="Send" disabled={!ready}>
        <Icon name="send" />
      </button>
    </form>
  );
}
