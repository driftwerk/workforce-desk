import { useCallback, useEffect, useState } from "react";
import { useComputer } from "../computers";
import { Icon } from "../icons";
import { cancelPairing, openSettings, scanAndPair, type Pairing } from "../native";
import { back, push, show } from "../nav";
import { usePhoneName, usePhoneNames } from "../phone";
import { through, useThrough } from "../through";
import { Button, Connected, Ended, IconButton, Sheet, useStepRead } from "../ui";
import { useWorkspaces } from "../workspaces";
import { NOT_THROUGH, PAIRING_ENDS } from "../words";
import { Passes } from "./Through";
import { WorkspaceList } from "./Workspaces";

export function Welcome() {
  const connected = useWorkspaces((s) => s.locked || !!s.all?.hubs.length || !!s.all?.untold.length);
  return (
    <main className="screen plain welcome">
      <p className="wordmark">desk</p>
      <h1>Pick up where you left off</h1>
      <p className="muted lead">Start something at your computer. Carry on from here, then go back to it later.</p>
      <Button kind="main" onPress={() => push({ page: "pair" })}>
        Connect my computer
      </Button>
      {connected ? <WorkspaceList /> : <Button onPress={() => push({ page: "workspace" })}>Connect a workspace</Button>}
    </main>
  );
}

const pairingEnded = (e: unknown): Pairing => {
  console.warn("pairing failed:", e);
  return { type: "ended", why: "failed" };
};

/** What this phone is called where it is connected. */
export function NamePhone({ name, shownOn, onClose }: { name: string; shownOn: string; onClose: () => void }) {
  const [draft, setDraft] = useState(name);
  const words = draft.trim();
  const save = () => {
    usePhoneNames.getState().set(words);
    onClose();
  };
  return (
    <Sheet title="This phone’s name" onClose={onClose}>
      <label className="field">
        Shown {shownOn}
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
  const name = usePhoneName();
  const scan = useCallback(() => setTries((n) => n + 1), []);
  useStepRead(step?.type ?? "scan");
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
        {naming && name !== null && <NamePhone name={name} shownOn="on your computer" onClose={() => setNaming(false)} />}
      </main>
    );
  if (step.type === "paired") return <Paired id={step.computer} phone={name!} />;
  if (step.type === "ended") return step.why === "cancelled" ? null : <NotPaired why={step.why} onScan={scan} />;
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

/** Once connected, the computer is asked to let this phone in to its
 *  workspaces too, while the person is there. */
function Paired({ id, phone }: { id: string; phone: string }) {
  const computer = useComputer(id);
  const passage = useThrough();
  useEffect(() => through(id, null, phone), [id, phone]);
  const opens = () => show("sessions");
  if (passage?.computer === id && passage.workspaces.length > 0 && passage.way.type !== "ended") return <Passes passage={passage} skip="Skip this" onDone={opens} />;
  const why = passage?.computer === id && passage.way.type === "ended" ? passage.way.why : null;
  return (
    <Connected to={computer?.name ?? "your computer"} action="Open Desk" onPress={opens}>
      Its sessions, its boss and what needs you are here now. This phone reconnects by itself.
      {why && ` ${NOT_THROUGH[why]}`}
    </Connected>
  );
}

function NotPaired({ why, onScan }: { why: keyof typeof PAIRING_ENDS; onScan: () => void }) {
  return (
    <Ended {...PAIRING_ENDS[why]}>
      {why === "noCamera" && (
        <Button kind="main" onPress={() => void openSettings()}>
          Open the iPhone’s Settings
        </Button>
      )}
      <Button kind={why === "noCamera" ? "plain" : "main"} onPress={onScan}>
        Scan again
      </Button>
    </Ended>
  );
}
