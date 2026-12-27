import { useLayoutEffect, useRef, type ReactNode } from "react";
import { Icon } from "./icons";

/** Where the person writes, as `label` says it, with what else goes with it
 *  (`beside`) before the words; `carries`, where that can go without any, and
 *  `holds`, while it can’t go yet, `locked`, nor be written on. */
export function Composer({
  label,
  text,
  onText,
  onSend,
  onFiles,
  beside,
  carries = false,
  holds = false,
  locked = false,
}: {
  label: string;
  text: string;
  onText: (text: string) => void;
  onSend: () => void;
  /** Files, and no words, were pasted where the words go. */
  onFiles?: () => void;
  beside?: ReactNode;
  carries?: boolean;
  holds?: boolean;
  locked?: boolean;
}) {
  const ready = !holds && !locked && (carries || text.trim() !== "");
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
      <textarea
        ref={field} aria-label={label} placeholder={label} rows={1} maxLength={20_000} disabled={locked} value={text} onChange={(e) => onText(e.target.value)}
        onPaste={(e) => {
          if (!onFiles || e.clipboardData.files.length === 0 || e.clipboardData.getData("text") !== "") return;
          e.preventDefault();
          onFiles();
        }}
      />
      <button type="submit" aria-label="Send" disabled={!ready}>
        <Icon name="send" />
      </button>
    </form>
  );
}
