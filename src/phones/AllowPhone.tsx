import { useEffect, useId, useState } from "react";
import { Dialog } from "../ui/Dialog";
import { SwitchRow } from "../ui/SwitchRow";
import { type Over, type Step } from "./pairing";
import { PhoneIcon } from "./PhoneIcon";
import { MAY_RUN, MAY_RUN_OFF, MAY_RUN_ON } from "./words";

/** How long a new question takes no yes: a click on its way to what was
 *  there before allows no one. */
export const UNREAD_MS = 1_000;

/** Asks whether to let in the phone that scanned the code. It comes up by
 *  itself, so nothing in it has the keyboard: Enter allows no one, and Escape
 *  or a click outside turns the phone down. */
export function AllowPhone({
  phone,
  mayRun,
  allMayRun,
  unheard,
  onMayRun,
  onAllow,
  onDecline,
  onMakeRoom,
}: {
  phone: Extract<Step, { at: "waiting" }>;
  mayRun: boolean;
  allMayRun: boolean;
  unheard: boolean;
  onMayRun: (on: boolean) => void;
  onAllow: (mayRun: boolean) => Promise<Over | null>;
  onDecline: () => void;
  /** Sets the question aside, the phone still waiting, to remove another. */
  onMakeRoom: () => void;
}) {
  const [unread, setUnread] = useState(true);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Over | null>(null);
  const id = useId();
  useEffect(() => {
    const read = setTimeout(() => setUnread(false), UNREAD_MS);
    return () => clearTimeout(read);
  }, []);
  const allow = async () => {
    if (busy || unread) return;
    setBusy(true);
    setProblem(null);
    setProblem(await onAllow(mayRun));
    setBusy(false);
  };
  return (
    <Dialog
      onClose={onDecline}
      describedBy={`${id}-ask ${id}-words`}
      title={(id) => (
        <header className="dialog-head phone-allow-head">
          <PhoneIcon />
          <span className="dialog-title">
            <h1 id={id} className="display-lg">
              Allow {phone.name}?
            </h1>
          </span>
        </header>
      )}
    >
      <div className="dialog-scroll phone-allow">
        <p>It will see your sessions and chats, and can answer and send messages for you.</p>
        <div className="phone-words">
          <p id={`${id}-ask`}>
            <b>Does the phone show the same three words?</b>
          </p>
          <ol id={`${id}-words`} aria-labelledby={`${id}-ask`}>
            {phone.words.map((word, i) => (
              <li key={i}>{word}</li>
            ))}
          </ol>
          <p className="small muted">If they’re different, or this isn’t your phone, don’t allow it.</p>
        </div>
        <SwitchRow
          label={MAY_RUN}
          sub={mayRun ? (allMayRun ? MAY_RUN_ON : "This is off for all your phones, so it waits until you turn that back on.") : MAY_RUN_OFF}
          on={mayRun}
          onChange={onMayRun}
        />
        <div role="alert" className="phone-allow-no">
          {problem && <p className="state-blocked">{problem.said}</p>}
          {problem?.why === "too_many_phones" && (
            <button type="button" className="btn" onClick={onMakeRoom}>
              Choose one to remove
            </button>
          )}
        </div>
      </div>
      <footer className="dialog-foot">
        <button type="button" className="btn" onClick={onDecline}>
          Don’t allow
        </button>
        <span className="dialog-foot-note small state-blocked" role="status">
          {unheard && "Desk isn’t answering just now. Still trying."}
        </span>
        <button type="button" className="btn btn-signal" aria-disabled={busy || unread} onClick={() => void allow()}>
          {busy ? "Allowing…" : "They match, allow it"}
        </button>
      </footer>
    </Dialog>
  );
}
