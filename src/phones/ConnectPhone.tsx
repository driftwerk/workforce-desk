import { useEffect, useRef, useState, type ReactNode } from "react";
import { Confirm } from "../ui/Confirm";
import { AllowPhone } from "./AllowPhone";
import { over, type Pairing, type Step } from "./pairing";
import { PhoneCode } from "./PhoneCode";
import { clock } from "./words";

/** What a step says, for the screen and a screen reader. */
const saidOf = (step: Step, unheard: boolean): string => {
  switch (step.at) {
    case "making":
      return "Making a code…";
    case "spent":
      return over("expired").said;
    case "finishing":
      return unheard ? `Connecting ${step.name}… Desk isn’t answering just now. Still trying.` : `Connecting ${step.name}…`;
    case "paired":
      return `${step.name} is connected.`;
    case "over":
      return step.said;
    default:
      return "";
  }
};

/** Connecting a phone: the button that shows a code, the code while it
 *  works, the question when a phone comes, and what came of it. `keysLost`
 *  when this computer can't know its phones any more. */
export function ConnectPhone({ pairing, allMayRun, keysLost }: { pairing: Pairing; allMayRun: boolean; keysLost: boolean }) {
  const { step, left, unheard, start, stop } = pairing;
  const card = useRef<HTMLElement>(null);
  const [startingAgain, setStartingAgain] = useState(false);
  // What was pressed has gone with its step: the keyboard stays here.
  useEffect(() => {
    if (step.at !== "idle" && step.at !== "waiting" && document.activeElement === document.body) card.current?.focus();
  }, [step.at]);

  const lost = keysLost ? step.at === "idle" || step.at === "over" : step.at === "over" && step.why === "keys_lost";
  const button = (label: ReactNode) => (
    <button type="button" className="btn btn-signal" onClick={() => start()}>
      {label}
    </button>
  );
  return (
    <section ref={card} className="phone-connect" aria-labelledby="phone-connect-title" tabIndex={-1}>
      {step.at === "code" && <PhoneCode text={step.code} />}
      <div className="phone-connect-text">
        <h2 id="phone-connect-title" className="display-md">
          Connect a phone
        </h2>
        {step.at === "code" ? (
          <>
            <ol className="phone-steps">
              <li>Open Desk on your phone.</li>
              <li>
                Tap <b>Connect my computer</b>.
              </li>
              <li>Point it at this code.</li>
            </ol>
            <p className="small muted">
              It works once, for <span className="phone-left">{clock(left)}</span> more. Nothing is shared until you allow the phone here.
              {step.computer && ` Your phone will call this computer “${step.computer}”.`}
            </p>
          </>
        ) : (
          step.at === "idle" && !lost && <p className="muted">Desk shows a code for your phone to scan, then asks you before letting it in.</p>
        )}
        <p role="status" className={step.at === "code" ? "sr-only" : step.at === "paired" ? "state-done" : undefined}>
          {step.at === "code" ? "The code is ready to scan. It works for 2 minutes." : step.at === "over" && step.why === "keys_lost" ? "" : saidOf(step, unheard)}
        </p>
        {lost && (
          <div role="alert" className="phone-lost">
            <p>{over("keys_lost").said}</p>
            <p className="small muted">
              If you have a backup of Desk, restoring it brings them back. Or start again, which removes every phone connected to this computer.
            </p>
          </div>
        )}
        <div className="phone-actions">
          {lost ? (
            <button type="button" className="btn btn-danger" onClick={() => setStartingAgain(true)}>
              Start again…
            </button>
          ) : (
            <>
              {step.at === "idle" && button("Connect a phone")}
              {step.at === "spent" && button("New code")}
              {step.at === "over" && button(step.again)}
              {step.at === "paired" && button("Connect another phone")}
            </>
          )}
          {step.at === "code" && (
            <button type="button" className="btn" onClick={() => start()}>
              New code
            </button>
          )}
          {(step.at === "code" || step.at === "making") && (
            <button type="button" className="btn btn-ghost" onClick={stop}>
              {step.at === "code" ? "Hide code" : "Cancel"}
            </button>
          )}
        </div>
      </div>
      {step.at === "waiting" && <AllowPhone key={step.id} phone={step} allMayRun={allMayRun} unheard={unheard} onAllow={pairing.allow} onDecline={pairing.decline} />}
      {startingAgain && (
        <Confirm title="Remove every phone and start again?" action="Remove every phone" onConfirm={() => start(true)} onClose={() => setStartingAgain(false)}>
          <p>Every phone connected to this computer is removed, including those of anyone you share it with. This can’t be undone.</p>
          <p>Desk then shows a new code, and each phone has to be connected again.</p>
        </Confirm>
      )}
    </section>
  );
}
