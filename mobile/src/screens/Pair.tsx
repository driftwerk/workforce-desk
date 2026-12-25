import { useCallback, useEffect, useState } from "react";
import { useComputer } from "../computers";
import { Icon } from "../icons";
import { cancelPairing, openSettings, scanAndPair, type Pairing } from "../native";
import { back, show } from "../nav";
import { readPhoneName, usePhoneName } from "../phone";
import { Button, IconButton, Sheet } from "../ui";
import { PAIRING_ENDS } from "../words";

export function Welcome({ onConnect }: { onConnect: () => void }) {
  return (
    <main className="screen plain welcome">
      <p className="wordmark">desk</p>
      <h1>Pick up where you left off</h1>
      <p className="muted lead">Start something at your computer. Carry on from here, then go back to it later.</p>
      <Button kind="main" onPress={onConnect}>
        Connect my computer
      </Button>
    </main>
  );
}

const pairingEnded = (e: unknown): Pairing => {
  console.warn("pairing failed:", e);
  return { type: "ended", why: "failed" };
};

/** What this phone is called on the computer. */
function NamePhone({ name, onClose }: { name: string; onClose: () => void }) {
  const [draft, setDraft] = useState(name);
  const words = draft.trim();
  const save = () => {
    usePhoneName.getState().set(words);
    onClose();
  };
  return (
    <Sheet title="This phone’s name" onClose={onClose}>
      <label className="field">
        Shown on your computer
        <input value={draft} maxLength={64} autoCapitalize="words" onChange={(e) => setDraft(e.target.value)} />
      </label>
      <Button kind="main" disabled={!words} onPress={save}>
        Save the name
      </Button>
      <Button onPress={onClose}>Close</Button>
    </Sheet>
  );
}

/** Scanning a computer's code, comparing the three words, and connected. */
export function Pair() {
  const [step, setStep] = useState<Pairing | null>(null);
  const [tries, setTries] = useState(0);
  const [naming, setNaming] = useState(false);
  const name = usePhoneName((s) => s.name);
  const scan = useCallback(() => setTries((n) => n + 1), []);
  useEffect(() => void readPhoneName(), []);
  // The code may be in sight already: nothing is scanned under an old name.
  useEffect(() => {
    if (name === null || naming) return;
    let over = false;
    const heard = (said: Pairing) => over || setStep(said);
    setStep(null);
    scanAndPair(name, heard).catch((e: unknown) => heard(pairingEnded(e)));
    return () => {
      over = true;
      cancelPairing().catch((e: unknown) => console.warn("pairing wasn’t stopped:", e));
    };
  }, [name, naming, tries]);
  useEffect(() => {
    document.documentElement.toggleAttribute("data-camera", step === null);
    return () => document.documentElement.removeAttribute("data-camera");
  }, [step]);
  useEffect(() => {
    if (step?.type === "ended" && step.why === "cancelled") back();
  }, [step]);

  if (step === null)
    return (
      <main className="screen plain scan">
        <IconButton icon="back" label="Back" onPress={back} />
        <h1>Scan the code on your computer</h1>
        <div className="viewfinder" />
        <section className="card">
          <p className="muted">In Desk on your computer</p>
          <p>
            Open <b>Settings</b>, then <b>Phones</b>, then <b>Connect a phone</b>.
          </p>
        </section>
        {name !== null && (
          <Button onPress={() => setNaming(true)}>This phone is “{name}”. Change its name</Button>
        )}
        {naming && name !== null && <NamePhone name={name} onClose={() => setNaming(false)} />}
      </main>
    );
  if (step.type === "paired") return <Connected id={step.computer} />;
  if (step.type === "ended") return step.why === "cancelled" ? null : <Ended why={step.why} onScan={scan} />;
  return (
    <main className="screen plain">
      <IconButton icon="back" label="Back" onPress={back} />
      <div className="between" aria-hidden="true">
        <Icon name="phone" size={40} />
        <span />
        <Icon name="computer" size={40} />
      </div>
      {step.type === "words" ? (
        <>
          <h1>Now allow it on your computer</h1>
          <p className="muted lead">Check that it shows the same three words. If they differ, choose Don’t allow there.</p>
          <ul className="three-words">
            {step.words.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </>
      ) : (
        <h1>Reaching your computer</h1>
      )}
      <p className="waiting" role="status">
        Waiting for your computer…
      </p>
      <p className="muted bottom">What you send between them is locked on one and only unlocked on the other. The relay can’t read it.</p>
      <Button onPress={back}>Cancel</Button>
    </main>
  );
}

function Connected({ id }: { id: string }) {
  const computer = useComputer(id);
  return (
    <main className="screen plain">
      <span className="badge">
        <Icon name="check" size={36} />
      </span>
      <h1>You’re connected to {computer?.name ?? "your computer"}</h1>
      <p className="muted lead">Its sessions, its boss and what needs you are here now. This phone reconnects by itself.</p>
      <div className="bottom" />
      <Button kind="main" onPress={() => show("sessions")}>
        Open Desk
      </Button>
    </main>
  );
}

function Ended({ why, onScan }: { why: keyof typeof PAIRING_ENDS; onScan: () => void }) {
  const { title, text } = PAIRING_ENDS[why];
  return (
    <main className="screen plain">
      <IconButton icon="back" label="Back" onPress={back} />
      <h1>{title}</h1>
      <p className="muted lead">{text}</p>
      <div className="bottom" />
      {why === "noCamera" && (
        <Button kind="main" onPress={() => void openSettings()}>
          Open the iPhone’s Settings
        </Button>
      )}
      <Button kind={why === "noCamera" ? "plain" : "main"} onPress={onScan}>
        Scan again
      </Button>
    </main>
  );
}
