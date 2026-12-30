import { useRef, useState, type ReactNode } from "react";
import { CloseButton, Dialog } from "./Dialog";
import { plainError } from "./plainError";
import { CopyDetails } from "./ProblemNote";

/** Asks before something that can't be undone: `action` runs on the red
 *  button (the signal's for `tone="signal"`), and the dialog stays open,
 *  saying why, if it fails. */
export function Confirm({
  title,
  children,
  action,
  onConfirm,
  onClose,
  disabled = false,
  over = false,
  onePress = false,
  tone = "danger",
  say = plainError,
}: {
  title: string;
  children: ReactNode;
  /** The red button's label, e.g. "Delete room". */
  action: string;
  onConfirm: () => Promise<void> | void;
  onClose: () => void;
  /** The red button can't be pressed yet (nothing to do). */
  disabled?: boolean;
  /** The answer was no, for good: the red button goes, and what was said
   *  stays to be read. */
  over?: boolean;
  /** Each press is one yes: the second click of a double click is none, and
   *  after a failure the keyboard goes to Cancel, so an Enter still held
   *  down never presses the button again. */
  onePress?: boolean;
  /** "signal" for something asked about that removes nothing: the button is
   *  the signal's, not red. */
  tone?: "danger" | "signal";
  /** A failure in the person's words. */
  say?: (e: unknown) => string;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const go = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await onConfirm();
      onClose();
    } catch (e) {
      setProblem(say(e));
      setBusy(false);
      if (onePress) cancel.current?.focus();
    }
  };
  return (
    <Dialog
      onClose={onClose}
      title={(id) => (
        <header className="dialog-head">
          <span className="dialog-title">
            <h1 id={id} className="display-lg">
              {title}
            </h1>
          </span>
          <CloseButton onClose={onClose} />
        </header>
      )}
    >
      <div className="dialog-body confirm-body">{children}</div>
      <footer className="dialog-foot">
        <span className="dialog-foot-note state-blocked">
          {problem}
          <CopyDetails text={problem} />
        </span>
        <button ref={cancel} type="button" className="btn btn-ghost" data-autofocus onClick={onClose}>
          Cancel
        </button>
        {!over && (
          <button type="button" className={`btn btn-${tone}`} disabled={busy || disabled} onClick={(e) => !(onePress && e.detail > 1) && void go()}>
            {busy ? `${action}…` : action}
          </button>
        )}
      </footer>
    </Dialog>
  );
}
