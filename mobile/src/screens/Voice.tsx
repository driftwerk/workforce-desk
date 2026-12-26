import { useState } from "react";
import { useChange } from "../change";
import { FetchVoice, Parts } from "../FetchVoice";
import { removeModels, type SpeechModels } from "../native";
import { push } from "../nav";
import { setOf, useSpeech } from "../speech";
import { Bar, Button, Problem, Sheet } from "../ui";
import { sizeWords } from "../words";

const NOT_REMOVED = "Desk couldn’t remove all of it. Try again.";
const IN_USE = "A conversation is using it. You can remove it once that has ended.";

/** Desk's voice on this phone: fetching it, the space it takes, and removing
 *  it. */
export function Voice() {
  const speech = useSpeech((s) => s.speech);
  const [removing, setRemoving] = useState(false);
  const set = setOf(speech, "talk");
  const isResting = set?.step.type === "ready" || set?.step.type === "missing";
  return (
    <main className="screen">
      <Bar title="Voice" />
      <FetchVoice />
      {speech && set?.step.type === "ready" && (
        <section className="card fetch">
          <div>
            <h2>Desk’s voice is on this phone</h2>
            <p className="muted">It isn’t in the phone’s backups.</p>
          </div>
          <Parts set={set} />
        </section>
      )}
      {speech && set && isResting && speech.onDisk > 0 && (
        <section className="group">
          <h2 className="heading">Space</h2>
          <p className="space">It takes up {sizeWords(speech.onDisk)} on this phone.</p>
          <Button kind="danger" disabled={speech.inUse} onPress={() => setRemoving(true)}>
            Remove it
          </Button>
          {speech.inUse && <p className="space muted">{IN_USE}</p>}
          {removing && <RemoveSheet set={set} onDisk={speech.onDisk} inUse={speech.inUse} onClose={() => setRemoving(false)} />}
        </section>
      )}
      <button type="button" className="link" onClick={() => push({ page: "licences" })}>
        Licences
      </button>
    </main>
  );
}

function RemoveSheet({ set, onDisk, inUse, onClose }: { set: SpeechModels; onDisk: number; inUse: boolean; onClose: () => void }) {
  const { busy, problem, change } = useChange(onClose, NOT_REMOVED);
  const remove = async () => {
    if (!(await removeModels(set.name))) throw new Error("a conversation uses the speech models");
  };
  return (
    <Sheet title="Remove Desk’s voice?" onClose={onClose}>
      <p>
        It frees {sizeWords(onDisk)}. You can fetch it again: {sizeWords(set.bytes)}.
      </p>
      <Problem>{inUse ? IN_USE : problem}</Problem>
      <Button kind="danger" busy={busy} disabled={inUse} onPress={() => void change(remove())}>
        {busy ? "Removing…" : "Remove it"}
      </Button>
      <Button disabled={busy} onPress={onClose}>
        Keep it
      </Button>
    </Sheet>
  );
}
