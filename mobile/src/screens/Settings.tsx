import { useState } from "react";
import { paired, useComputers } from "../computers";
import { said } from "../errors";
import { Icon } from "../icons";
import { removeComputer, renameComputer, type Computer } from "../native";
import { push } from "../nav";
import { leftIn } from "../outbox";
import { chooseTheme, useLooks, type Choice } from "../theme";
import { NO_MESSAGES, useChats } from "../chat";
import { Bar, Button, Sheet } from "../ui";
import { linkWords, lostWords } from "../words";

const LOOKS: Record<Choice, string> = { desk: "As Desk", system: "As the iPhone", night: "Night", day: "Day" };

export function Settings() {
  const computers = paired(useComputers((s) => s.list));
  const { offered, choice } = useLooks();
  const [open, setOpen] = useState<string | null>(null);
  const chosen = computers.find((c) => c.id === open);
  return (
    <main className="screen">
      <Bar title="Settings" />
      <section className="group">
        <h2 className="heading">Computers</h2>
        <ul className="card rows">
          {computers.map((c) => (
            <li key={c.id}>
              <button type="button" className="row" onClick={() => setOpen(c.id)}>
                <Icon name="computer" />
                <span className="row-words">
                  <b>{c.name}</b>
                  {c.link !== "online" && <span className="muted">{linkWords(c)}</span>}
                </span>
                {c.link === "online" && (
                  <span className="tag" data-tone="done">
                    Online
                  </span>
                )}
                <Icon name="next" size={18} />
              </button>
            </li>
          ))}
        </ul>
        <Button onPress={() => push({ page: "pair" })}>Connect another</Button>
      </section>
      <section className="group">
        <h2 className="heading">Appearance</h2>
        <div className="chips" role="group" aria-label="Appearance">
          {offered.map((m) => (
            <button key={m} type="button" aria-pressed={choice === m} onClick={() => chooseTheme(m)}>
              {LOOKS[m]}
            </button>
          ))}
        </div>
      </section>
      <section className="group">
        <h2 className="heading">Only in this trial build</h2>
        <Button onPress={() => push({ page: "voiceTrial" })}>Voice trial</Button>
      </section>
      {chosen && <ComputerSheet key={chosen.id} computer={chosen} onClose={() => setOpen(null)} />}
    </main>
  );
}

function ComputerSheet({ computer, onClose }: { computer: Computer; onClose: () => void }) {
  const [name, setName] = useState(computer.name);
  const [removing, setRemoving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const lost = useChats((s) => lostWords(leftIn(s.outboxes[computer.id] ?? NO_MESSAGES)));
  const done = (call: Promise<void>) => call.then(onClose, (e: unknown) => setProblem(said(e)));
  const words = name.trim();
  if (removing)
    return (
      <Sheet title={`Remove ${computer.name}?`} onClose={onClose}>
        <p>Everything from it is deleted from this phone. {lost}</p>
        <p>Remove this phone in Desk there too: Settings, then Phones. Until then it stays on that list.</p>
        {problem && (
          <p className="problem" role="alert">
            {problem}
          </p>
        )}
        <Button kind="danger" onPress={() => void done(removeComputer(computer.id))}>
          Remove
        </Button>
        <Button onPress={onClose}>Keep it</Button>
      </Sheet>
    );
  return (
    <Sheet title={computer.name} onClose={onClose}>
      <label className="field">
        Name on this phone
        <input value={name} maxLength={64} autoCapitalize="words" onChange={(e) => setName(e.target.value)} />
      </label>
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
      <Button kind="main" disabled={!words || words === computer.name} onPress={() => void done(renameComputer(computer.id, words))}>
        Save the name
      </Button>
      <Button kind="danger" onPress={() => setRemoving(true)}>
        Remove this computer
      </Button>
      <Button onPress={onClose}>Close</Button>
    </Sheet>
  );
}
