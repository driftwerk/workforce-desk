import { useState } from "react";
import { Dialog } from "../ui/Dialog";
import { SwitchRow } from "../ui/SwitchRow";
import type { Over, Step } from "./pairing";
import { PhoneIcon } from "./PhoneIcon";
import { MAY_RUN, MAY_RUN_OFF, MAY_RUN_ON } from "./words";

/** Asks whether to let in the phone that scanned the code. It comes up by
 *  itself, so nothing in it has the keyboard: Enter allows no one, and Escape
 *  or a click outside turns the phone down. */
export function AllowPhone({
  phone,
  allMayRun,
  unheard,
  onAllow,
  onDecline,
}: {
  phone: Extract<Step, { at: "waiting" }>;
  /** The switch over all phones, which this phone's own goes by too. */
  allMayRun: boolean;
  unheard: boolean;
  onAllow: (mayRun: boolean) => Promise<Over | null>;
  onDecline: () => void;
}) {
  const [mayRun, setMayRun] = useState(true);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const allow = async () => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    setProblem((await onAllow(mayRun))?.said ?? null);
    setBusy(false);
  };
  return (
    <Dialog
      onClose={onDecline}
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
          <p id="phone-words-ask">
            <b>Does the phone show the same three words?</b>
          </p>
          <ol aria-labelledby="phone-words-ask">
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
          onChange={setMayRun}
        />
      </div>
      <footer className="dialog-foot">
        <button type="button" className="btn" onClick={onDecline}>
          Don’t allow
        </button>
        <span className="dialog-foot-note small state-blocked" role="alert">
          {problem ?? (unheard ? "Desk isn’t answering just now. Still trying." : null)}
        </span>
        <button type="button" className="btn btn-signal" aria-disabled={busy} onClick={() => void allow()}>
          {busy ? "Allowing…" : "They match, allow it"}
        </button>
      </footer>
    </Dialog>
  );
}
