import { useEffect, useState } from "react";
import { paired, useComputers } from "../computers";
import { Icon } from "../icons";
import { offersOf, type Computer, type Offer, type Passage, type Passing, type Stopped } from "../native";
import { back, push } from "../nav";
import { usePhoneName } from "../phone";
import { leave, through, useThrough } from "../through";
import { Button, Ended, IconButton, useStepRead } from "../ui";
import { FATES, personWords, STOPPED, stoppedWords } from "../words";
import { connect, useWorkspaces } from "../workspaces";
import { ConnectWorkspace } from "./Workspaces";

/** The screen to type an address on, in place of this one. */
const typeIt = () => {
  back();
  push({ page: "workspace" });
};

const listed = (names: string[]): string => new Intl.ListFormat("en-GB").format(names);

/** Connecting the workspaces that a computer is connected to, with nothing to
 *  type. A computer that can't do this leaves the address to be typed. */
export function ConnectThrough() {
  const computers = paired(useComputers((s) => s.list));
  const passage = useThrough();
  const [from, setFrom] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const computer = computers.find((c) => c.id === (passage?.computer ?? from)) ?? computers.find((c) => c.link === "online") ?? computers[0];
  useStepRead(passage?.way.type ?? "choosing");
  const again = () => {
    leave();
    setTries((n) => n + 1);
  };
  const done = () => {
    leave();
    back();
  };
  if (!computer) return <ConnectWorkspace />;
  if (passage?.way.type === "ended") return <NotDone why={passage.way.why} waitSecs={passage.waitSecs} onBack={done} onAgain={again} />;
  if (passage) return <Passes passage={passage} skip="Cancel" onDone={done} onAgain={again} />;
  const other = computers[(computers.indexOf(computer) + 1) % computers.length]!;
  return <Choose key={`${computer.id}/${tries}`} computer={computer} other={other === computer ? null : other} onOther={() => setFrom(other.id)} onAgain={again} />;
}

function NotDone({ why, waitSecs = null, onBack, onAgain }: { why: Stopped; waitSecs?: number | null; onBack: () => void; onAgain: () => void }) {
  if (why === "deskOld") return <ConnectWorkspace note={STOPPED.deskOld.text} />;
  return (
    <Ended {...stoppedWords(why, waitSecs)} onBack={onBack}>
      <Button kind="main" onPress={onAgain}>
        Try again
      </Button>
      <Button onPress={typeIt}>Type an address instead</Button>
    </Ended>
  );
}

function Choose({ computer, other, onOther, onAgain }: { computer: Computer; other: Computer | null; onOther: () => void; onAgain: () => void }) {
  const phone = usePhoneName();
  const [offers, setOffers] = useState<Offer[] | Stopped | null>(null);
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  useStepRead(offers === null ? "reading" : "choosing");
  useEffect(() => {
    let over = false;
    const heard = (said: Offer[] | Stopped) => over || setOffers(said);
    offersOf(computer.id).then(heard, (e: unknown) => {
      console.warn("a computer didn’t say its workspaces:", e);
      heard(typeof e === "string" && e in STOPPED ? (e as Stopped) : "failed");
    });
    return () => {
      over = true;
    };
  }, [computer.id]);
  if (typeof offers === "string") return <NotDone why={offers} onBack={back} onAgain={onAgain} />;
  const fresh = offers?.filter((o) => !o.connected) ?? [];
  const chosen = fresh.filter((o) => !left.has(o.id)).map((o) => o.id);
  const flip = (id: string) => setLeft(new Set(left.has(id) ? [...left].filter((l) => l !== id) : [...left, id]));
  return (
    <main className="screen plain">
      <IconButton icon="back" label="Back" onPress={back} />
      <h1>Connect your workspaces</h1>
      {offers === null ? (
        <p className="waiting" role="status">
          Asking {computer.name} which it has…
        </p>
      ) : (
        <p className="muted lead">
          {offers.length === 0
            ? `Desk on ${computer.name} isn’t connected to a workspace this phone can reach.`
            : fresh.length === 0
              ? `This phone is connected to all of those on ${computer.name}.`
              : `Desk on ${computer.name} is connected to these. Choose which this phone may use too.`}
        </p>
      )}
      {!!offers?.length && (
        <ul className="card rows">
          {offers.map((o) => (
            <li key={o.id}>
              <label className="row">
                <span className="row-words">
                  <b>{o.name}</b>
                  <span className="muted">{hostOf(o.address)}</span>
                </span>
                {o.connected ? (
                  <span className="tag" data-tone="done">
                    {FATES.connected.text}
                  </span>
                ) : (
                  <input type="checkbox" checked={!left.has(o.id)} onChange={() => flip(o.id)} />
                )}
              </label>
            </li>
          ))}
        </ul>
      )}
      <div className="bottom" />
      {fresh.length > 0 && (
        <Button kind="main" disabled={chosen.length === 0 || phone === null} onPress={() => through(computer.id, chosen, phone!)}>
          Connect
        </Button>
      )}
      {other && <Button onPress={onOther}>Use {other.name} instead</Button>}
      <Button onPress={typeIt}>Type an address instead</Button>
    </main>
  );
}

const hostOf = (address: string): string => address.replace(/^https:\/\//, "");

/** From the question on the computer to what came of each workspace. */
export function Passes({ passage, skip, onDone, onAgain }: { passage: Passage; skip: string; onDone: () => void; onAgain?: () => void }) {
  const { way, workspaces } = passage;
  const phone = usePhoneName();
  const hubs = useWorkspaces((s) => s.all?.hubs);
  const name = useComputers((s) => s.list?.find((c) => c.id === passage.computer)?.name) ?? "your computer";
  useStepRead(way.type);
  if (way.type === "reading" || way.type === "asking")
    return (
      <main className="screen plain">
        <IconButton icon="back" label="Back" onPress={onDone} />
        <div className="between" aria-hidden="true">
          <Icon name="phone" size={40} />
          <span />
          <Icon name="workspace" size={40} />
        </div>
        <h1>{way.type === "asking" ? "Now allow it on your computer" : "Reaching your computer"}</h1>
        {way.type === "asking" && (
          <p className="muted lead">
            Desk on {name} asks whether to connect this phone to {listed(workspaces.map((w) => w.name))}. Choose Connect there.
          </p>
        )}
        <p className="waiting" role="status">
          Waiting for your computer…
        </p>
        <div className="bottom" />
        <Button onPress={onDone}>{skip}</Button>
      </main>
    );
  const known = (w: Passing) => hubs?.find((h) => h.address === w.address && h.state !== "signedOut");
  const rows = workspaces.map((w) => ({ ...w, hub: known(w), fate: known(w) ? ("connected" as const) : w.fate }));
  const missing = rows.filter((w) => w.fate !== "connected");
  const isOver = way.type === "over";
  const signIn = (address: string) => {
    connect(address, phone!);
    push({ page: "workspace" });
  };
  const title = !isOver ? "Connecting your workspaces" : missing.length === 0 ? "Your workspaces are connected" : missing.length === rows.length ? "Not connected yet" : "Some are connected";
  return (
    <main className="screen plain">
      {isOver && missing.length === 0 && (
        <span className="badge">
          <Icon name="check" size={36} />
        </span>
      )}
      <h1>{title}</h1>
      {missing.length < rows.length && <p className="muted lead">Their agents are in Chat, beside those of your computers.</p>}
      <ul className="card rows" aria-live="polite">
        {rows.map((w) => (
          <li key={w.id}>
            <div className="row fate">
              <Icon name="workspace" />
              <span className="row-words">
                <b>{w.name}</b>
                <span className="muted">{w.hub ? personWords(w.hub) : FATES[w.fate].text}</span>
              </span>
              {w.fate === "connected" && <Icon name="check" size={20} />}
              {FATES[w.fate].signIn && (
                <Button disabled={phone === null} onPress={() => signIn(w.address)}>
                  Sign in
                </Button>
              )}
            </div>
          </li>
        ))}
      </ul>
      <div className="bottom" />
      <Button kind="main" onPress={onDone}>
        Done
      </Button>
      {isOver && missing.length > 0 && onAgain && <Button onPress={onAgain}>Try again</Button>}
    </main>
  );
}
