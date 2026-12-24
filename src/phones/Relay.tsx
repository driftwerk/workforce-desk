import { useId, useState } from "react";
import type { PhoneRelay, RelayChoice } from "../hub/phones";
import { Confirm } from "../ui/Confirm";
import { SegRadios } from "../ui/Segmented";
import { refused } from "./pairing";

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

const why = (e: unknown): string => refused(e).said;

/** The relay phones come through: Desk's own, the person's, or none, for
 *  everyone on this computer. A phone knows only the relay it was connected
 *  through, so a change that cuts any off is asked about first, by what
 *  `onRead` says of them then. So is Off, always: the arrow keys choose at
 *  once. Off, nobody can say which relay a phone came through. */
export function Relay({ relay, onRead, onChoose }: { relay: PhoneRelay & { choice: Which }; onRead: () => Promise<PhoneRelay>; onChoose: (choice: RelayChoice) => Promise<void> }) {
  const own = relay.choice === "own" ? (relay.relay ?? "") : "";
  const [picked, setPicked] = useState<Which | null>(null);
  const [typed, setTyped] = useState<string | null>(null);
  const [asking, setAsking] = useState<{ choice: RelayChoice; now: PhoneRelay } | null>(null);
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
    setSaving(true);
    try {
      const now = await onRead();
      const next = choice.choice === "own" ? choice.relay : (now.default ?? null);
      if (choice.choice === "off" || (now.phonesAffected !== 0 && next !== now.relay)) setAsking({ choice, now });
      else await put(choice);
    } catch (e) {
      setProblem(why(e));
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

  const off = asking?.choice.choice === "off";
  const on = !off && asking?.now.relay === null;
  return (
    <>
      <h2 className="field-label">Relay</h2>
      <div className="phone-relay">
        <p className="small muted">
          Phones reach this computer through a relay, which passes on encrypted messages it can’t read. Desk connects to it only for connected phones or a code being shown. After a phone is removed, it stays connected until that phone has been told, for 30 days at most.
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
        {which === "default" && relay.default && <p className="small muted">It’s at {relay.default}.</p>}
        {problem && (
          <p role="alert" className="small state-blocked">
            {problem}
          </p>
        )}
      </div>
      {asking && (
        <Confirm
          title={off ? "Turn the relay off?" : on ? "Turn the relay on?" : "Change the relay?"}
          action={off ? "Turn it off" : on ? "Turn it on" : "Change it"}
          onConfirm={() => put(asking.choice)}
          onClose={() => setAsking(null)}
          say={why}
        >
          <p>
            {off
              ? "No phone can reach this computer while it’s off."
              : on
                ? "A phone knows only the relay it was connected through. Any that came through a different one can’t reach this computer after this."
                : "Phones know only the relay they were connected through, so none of them can reach this computer after this, nor one being connected now."}
          </p>
          {asking.now.phonesAffected !== 0 && (
            <p>
              That includes the phones of other people who share this computer.{" "}
              {off
                ? "If another relay is chosen later, each phone has to be connected again with a new code."
                : on
                  ? "Any that can’t reach it has to be connected again with a new code."
                  : "Each has to be connected again with a new code."}
            </p>
          )}
        </Confirm>
      )}
    </>
  );
}
