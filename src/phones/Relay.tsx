import { useId, useState } from "react";
import type { PhoneRelay, RelayChoice } from "../hub/phones";
import { Confirm } from "../ui/Confirm";
import { SegRadios } from "../ui/Segmented";
import { codeOf, refused } from "./pairing";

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
 *  everyone on this computer; `relay` is null when the hub can't read which
 *  was chosen, which a new choice puts right. A phone knows only the relay it
 *  was connected through, so a change that may cut any off is asked about
 *  first, by what `onRead` says of them then. So is Off, always: the arrow
 *  keys choose at once. */
export function Relay({ relay, onRead, onChoose }: { relay: (PhoneRelay & { choice: Which }) | null; onRead: () => Promise<PhoneRelay>; onChoose: (choice: RelayChoice) => Promise<void> }) {
  const own = relay?.choice === "own" ? (relay.relay ?? "") : "";
  const [picked, setPicked] = useState<Which | null>(null);
  const [typed, setTyped] = useState<string | null>(null);
  const [asking, setAsking] = useState<{ choice: RelayChoice; affects: boolean } | null>(null);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const field = useId();
  const which = picked ?? relay?.choice ?? null;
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
      const now = await onRead().catch((e: unknown) => {
        if (codeOf(e) === "relay_unread") return null;
        throw e;
      });
      const next = choice.choice === "own" ? choice.relay : now?.default ?? null;
      const affects = now?.phonesAffected !== 0;
      if (choice.choice === "off" || !now || (affects && next !== now.relay)) setAsking({ choice, affects });
      else await put(choice);
    } catch (e) {
      setProblem(why(e));
    } finally {
      setSaving(false);
    }
  };
  const pick = (next: Which) => {
    if (saving) return;
    setProblem(null);
    if (next === relay?.choice) settle();
    else if (next === "own") setPicked("own");
    else void choose({ choice: next });
  };
  const save = () => {
    if (saving) return;
    const at = relayAddress(address);
    if (at) void choose({ choice: "own", relay: at });
    else setProblem("That isn’t a relay’s address. It looks like https://relay.example.com, with nothing after it.");
  };

  const off = asking?.choice.choice === "off";
  return (
    <>
      <h2 className="field-label">Relay</h2>
      <div className="phone-relay">
        <p className="small muted">
          Phones reach this computer through a relay, which passes on encrypted messages it can’t read. Desk connects to it only for connected phones or a code being shown. After a phone is removed, it stays connected until that phone has been told, for 30 days at most.
        </p>
        <SegRadios
          label="Relay"
          options={[...(!relay || relay.default ? [["default", "Desk’s own"] as const] : []), ["own", "My own"], ["off", "Off"]]}
          value={which}
          onPick={pick}
          busy={saving}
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
            <button type="submit" className="btn" aria-disabled={saving} disabled={!address.trim() || address.trim() === own}>
              Save
            </button>
          </form>
        )}
        {which === "default" && relay?.default && <p className="small muted">It’s at {relay.default}.</p>}
        {problem && (
          <p role="alert" className="small state-blocked">
            {problem}
          </p>
        )}
      </div>
      {asking && (
        <Confirm
          title={off ? "Turn the relay off?" : "Change the relay?"}
          action={off ? "Turn it off" : "Change it"}
          onConfirm={() => put(asking.choice)}
          onClose={() => setAsking(null)}
          say={why}
        >
          <p>
            {off
              ? "No phone can reach this computer while it’s off."
              : "A phone reaches this computer only through the relay it was connected through. After this, any that came through another one can’t, and one being connected now has to start again."}
          </p>
          {asking.affects && (
            <p>
              That includes the phones of other people who share this computer. They work again {off ? "once their relay is back on" : "if you go back to their relay"}, or once they’re connected again with a new code.
            </p>
          )}
        </Confirm>
      )}
    </>
  );
}
