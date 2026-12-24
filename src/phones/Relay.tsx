import { useId, useState } from "react";
import type { PhoneRelay, RelayChoice } from "../hub/phones";
import { Confirm } from "../ui/Confirm";
import { plainError } from "../ui/plainError";
import { SegRadios } from "../ui/Segmented";

type Which = RelayChoice["choice"];

/** `text` as a relay's address, `https://` and a host, or none when it
 *  can't be one. */
export const relayAddress = (text: string): string | null => {
  const typed = text.trim();
  try {
    const at = new URL(typed.includes("://") ? typed : `https://${typed}`);
    return at.protocol === "https:" && at.href === `${at.origin}/` ? at.origin : null;
  } catch {
    return null;
  }
};

/** The relay phones come through: Desk's own, the person's, or none. A phone
 *  knows only the relay it was connected through, so with phones connected
 *  (`phones` of them) a change is asked about first. Off, nobody can say
 *  which relay that was. */
export function Relay({ relay, phones, onChoose }: { relay: PhoneRelay & { choice: Which }; phones: number; onChoose: (choice: RelayChoice) => Promise<void> }) {
  const own = relay.choice === "own" ? (relay.relay ?? "") : "";
  const [picked, setPicked] = useState<Which | null>(null);
  const [typed, setTyped] = useState<string | null>(null);
  const [asking, setAsking] = useState<RelayChoice | null>(null);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const field = useId();
  const which = picked ?? relay.choice;
  const address = typed ?? own;

  const settle = () => {
    setPicked(null);
    setTyped(null);
  };
  const put = async (choice: RelayChoice) => {
    await onChoose(choice);
    settle();
  };
  const choose = async (choice: RelayChoice) => {
    setProblem(null);
    const next = choice.choice === "own" ? choice.relay : choice.choice === "default" ? (relay.default ?? null) : null;
    if (phones > 0 && next !== relay.relay) return setAsking(choice);
    setSaving(true);
    try {
      await put(choice);
    } catch (e) {
      setProblem(plainError(e));
    } finally {
      setSaving(false);
    }
  };
  const pick = (next: Which) => {
    setProblem(null);
    if (next === relay.choice) settle();
    else if (next === "own") setPicked("own");
    else void choose({ choice: next });
  };
  const save = () => {
    const at = relayAddress(address);
    if (at) void choose({ choice: "own", relay: at });
    else setProblem("That isn’t a relay’s address. It looks like https://relay.example.com, with nothing after it.");
  };

  const off = asking?.choice === "off";
  return (
    <>
      <h2 className="field-label">Relay</h2>
      <div className="phone-relay">
        <p className="small muted">
          Phones reach this computer through a relay, which passes on encrypted messages it can’t read. Desk connects to it only for a phone you’ve connected or a code you’re showing.
        </p>
        <SegRadios
          label="Relay"
          options={[...(relay.default ? [["default", "Desk’s own"] as const] : []), ["own", "My own"], ["off", "Off"]]}
          value={which}
          onPick={pick}
          disabled={saving}
        />
        {which === "own" && (
          <form
            className="phone-relay-own"
            onSubmit={(e) => {
              e.preventDefault();
              save();
            }}
          >
            <div className="field">
              <label htmlFor={field} className="small muted">
                Your relay’s address
              </label>
              <input id={field} value={address} placeholder="https://relay.example.com" spellCheck={false} autoCapitalize="off" autoCorrect="off" onChange={(e) => setTyped(e.target.value)} />
            </div>
            <button type="submit" className="btn" disabled={saving || !address.trim() || address.trim() === own}>
              Save
            </button>
          </form>
        )}
        {which === "default" && <p className="small muted">It’s at {relay.default}.</p>}
        {problem && (
          <p role="alert" className="small state-blocked">
            {problem}
          </p>
        )}
      </div>
      {asking && (
        <Confirm title={off ? "Turn the relay off?" : relay.relay === null ? "Turn the relay on?" : "Change the relay?"} action={off ? "Turn it off" : relay.relay === null ? "Turn it on" : "Change it"} onConfirm={() => put(asking)} onClose={() => setAsking(null)}>
          {off ? (
            <p>None of your phones can reach this computer while it’s off.</p>
          ) : (
            <p>
              {relay.relay === null
                ? "A phone knows only the relay it was connected through. Any that came through a different one can’t reach this computer after this."
                : "Your phones know only the relay they were connected through, so none of them can reach this computer after this."}
            </p>
          )}
          <p>
            {off
              ? "If you choose another relay later, you’ll have to connect each phone again with a new code."
              : relay.relay === null
                ? "You’ll have to connect those again with a new code."
                : "You’ll have to connect each one again with a new code."}
          </p>
        </Confirm>
      )}
    </>
  );
}
