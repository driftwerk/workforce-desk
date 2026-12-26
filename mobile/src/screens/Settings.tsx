import { useState } from "react";
import { useChange } from "../change";
import { paired, useComputers } from "../computers";
import { Icon } from "../icons";
import { removeComputer, renameComputer, type Computer } from "../native";
import { push } from "../nav";
import { leftWith, NO_PARCELS, useParcels } from "../parcels";
import { setOf, useSpeech } from "../speech";
import { chooseTheme, useLooks, type Choice } from "../theme";
import { NO_MESSAGES, useChats } from "../chat";
import { useTells } from "../tell";
import { Bar, Button, NameField, Problem, Sheet } from "../ui";
import { linkWords, lostWords, standWords } from "../words";
import { WorkspaceList } from "./Workspaces";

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
        {computers.length > 0 && (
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
        )}
        <Button onPress={() => push({ page: "pair" })}>{computers.length > 0 ? "Connect another" : "Connect my computer"}</Button>
      </section>
      <WorkspaceList />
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
        <h2 className="heading">This app</h2>
        <ul className="card rows">
          <VoiceRow />
          <li>
            <button type="button" className="row" onClick={() => push({ page: "licences" })}>
              <Icon name="licences" />
              <span className="row-words">
                <b>Licences</b>
              </span>
              <Icon name="next" size={18} />
            </button>
          </li>
        </ul>
      </section>
      {chosen && <ComputerSheet key={chosen.id} computer={chosen} onClose={() => setOpen(null)} />}
    </main>
  );
}

function VoiceRow() {
  const set = setOf(
    useSpeech((s) => s.speech),
    "talk",
  );
  return (
    <li>
      <button type="button" className="row" onClick={() => push({ page: "voice" })}>
        <Icon name="voice" />
        <span className="row-words">
          <b>Voice</b>
          {set && <span className="muted">{standWords(set)}</span>}
        </span>
        <Icon name="next" size={18} />
      </button>
    </li>
  );
}

function ComputerSheet({ computer, onClose }: { computer: Computer; onClose: () => void }) {
  const [removing, setRemoving] = useState(false);
  const { busy, problem, change } = useChange(onClose);
  const toAgents = useChats((s) => s.outboxes[computer.id] ?? NO_MESSAGES);
  const toSessions = useTells((s) => s.boxes[computer.id] ?? NO_MESSAGES);
  const parcels = useParcels((s) => s[computer.id] ?? NO_PARCELS);
  const lost = lostWords(leftWith([...toAgents, ...toSessions], parcels));
  if (removing)
    return (
      <Sheet title={`Remove ${computer.name}?`} onClose={onClose}>
        <p>Everything from it is deleted from this phone. {lost}</p>
        <p>Remove this phone in Desk there too: Settings, then Phones. Until then it stays on that list.</p>
        <Problem>{problem}</Problem>
        <Button kind="danger" busy={busy} onPress={() => void change(removeComputer(computer.id))}>
          Remove
        </Button>
        <Button onPress={onClose}>Keep it</Button>
      </Sheet>
    );
  return (
    <Sheet title={computer.name} onClose={onClose}>
      <Problem>{problem}</Problem>
      <NameField name={computer.name} onSave={(name) => void change(renameComputer(computer.id, name))} />
      <Button kind="danger" onPress={() => setRemoving(true)}>
        Remove this computer
      </Button>
      <Button onPress={onClose}>Close</Button>
    </Sheet>
  );
}
