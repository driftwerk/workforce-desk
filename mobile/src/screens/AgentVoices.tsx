import { useState } from "react";
import { useChange } from "../change";
import { paired, useComputers } from "../computers";
import { Icon } from "../icons";
import type { Computer } from "../native";
import { push } from "../nav";
import { usePlaces, isWorkspace } from "../places";
import { Button, IconButton, Problem, Sheet } from "../ui";
import { chooseSpeaker, removeVoice, spokenIn, useSpeaker, useVoices, useVoicesHere, useVoicesOf, type CustomVoice, type Voices } from "../voices";
import { allSentWords, nameVoice, OPEN_DESK_ONCE, UPDATE_DESK } from "../voiceWords";

/** The voices of the person's agents, which their computers make. */
export function AgentVoices() {
  const computers = paired(useComputers((s) => s.list));
  if (computers.length === 0)
    return (
      <section className="group">
        <h2 className="heading">Your agents’ voices</h2>
        <p className="space muted">Connect your computer to use Fish Audio voices.</p>
        <Button onPress={() => push({ page: "pair" })}>Connect my computer</Button>
      </section>
    );
  return (
    <>
      <section className="group">
        <h2 className="heading">Your agents’ voices</h2>
        <p className="space muted">Choose an agent’s own voice from its conversation: press its name.</p>
      </section>
      {computers.map((c) => (
        <At key={c.id} computer={c} isOnly={computers.length === 1} />
      ))}
      {computers.length > 1 && <Speaker computers={computers} />}
    </>
  );
}

function At({ computer, isOnly }: { computer: Computer; isOnly: boolean }) {
  const voices = useVoicesOf(computer.id);
  const makes = useVoices((s) => s.makes[computer.id]);
  const unread = useVoices((s) => s.unread[computer.id]);
  const isOnline = computer.link === "online";
  const why = makes === false ? UPDATE_DESK : !voices ? (isOnline ? (unread ? "Your voices couldn’t be read. Desk keeps trying." : "Getting your voices…") : "They show here once your computer is connected.") : voices.movedOver ? null : OPEN_DESK_ONCE;
  return (
    <section className="group">
      {!isOnly && <h3 className="heading">{computer.name}</h3>}
      {why !== null ? <p className="space muted">{why}</p> : <Kept computer={computer.id} voices={voices!} isOnline={isOnline} />}
    </section>
  );
}

function Kept({ computer, voices, isOnline }: { computer: string; voices: Voices; isOnline: boolean }) {
  const here = useVoicesHere();
  const [removing, setRemoving] = useState<CustomVoice | null>(null);
  const standard = nameVoice(voices, here, spokenIn(voices, null));
  const spoken = [spokenIn(voices, null), ...voices.agents.map((a) => spokenIn(voices, a.voice))];
  const makers = voices.providers.filter((p) => p.hasKey && spoken.some((v) => v.provider === p.id)).map((p) => p.name);
  return (
    <>
      <ul className="card rows">
        <li>
          <button type="button" className="row" onClick={() => push({ page: "defaultVoice", computer })}>
            <span className="row-words">
              <b>Default voice</b>
              <span className="state">{standard.name}</span>
            </span>
            <Icon name="next" size={18} />
          </button>
        </li>
        {voices.custom.map((c) => (
          <li key={`${c.provider}/${c.id}`} className="with-talk">
            <div className="row">
              <span className="row-words">
                <b>{c.name}</b>
                <span className="state">{nameVoice(voices, here, { provider: c.provider, voice: c.id }).maker}</span>
              </span>
            </div>
            <IconButton icon="close" label={`Remove ${c.name}`} disabled={!isOnline} onPress={() => setRemoving(c)} />
          </li>
        ))}
      </ul>
      <p className="space muted">{allSentWords(makers)}</p>
      {voices.providers.some((p) => p.takesIds) && <Button onPress={() => push({ page: "addVoice", computer, for: null })}>Use a voice ID</Button>}
      {removing && <RemoveSheet computer={computer} voice={removing} onClose={() => setRemoving(null)} />}
    </>
  );
}

function RemoveSheet({ computer, voice, onClose }: { computer: string; voice: CustomVoice; onClose: () => void }) {
  const { busy, problem, change } = useChange(onClose, "Your computer didn’t remove it. Try again.");
  return (
    <Sheet title={`Remove ${voice.name}?`} onClose={onClose}>
      <p>Agents that use it keep it.</p>
      <Problem>{problem}</Problem>
      <Button kind="danger" busy={busy} onPress={() => void change(removeVoice(computer, voice))}>
        {busy ? "Removing…" : "Remove it"}
      </Button>
      <Button disabled={busy} onPress={onClose}>
        Keep it
      </Button>
    </Sheet>
  );
}

/** Which computer speaks for the agents of workspaces, which have none. */
function Speaker({ computers }: { computers: Computer[] }) {
  const workspace = usePlaces().find(isWorkspace);
  const speaker = useSpeaker(workspace);
  if (!workspace || !speaker) return null;
  return (
    <section className="group">
      <h2 className="heading">Who speaks for your workspaces’ agents</h2>
      <div className="chips" role="group" aria-label="Who speaks for your workspaces’ agents">
        {computers.map((c) => (
          <button key={c.id} type="button" aria-pressed={c.id === speaker.computer.id} onClick={() => chooseSpeaker(c.id)}>
            {c.name}
          </button>
        ))}
      </div>
    </section>
  );
}
