import { useEffect, useState } from "react";
import { dayName } from "../../../src/floor/time";
import { useChange } from "../change";
import { FetchVoice, Parts } from "../FetchVoice";
import { Icon } from "../icons";
import { removeModels, talkTimes, type SpeechModels } from "../native";
import { useMyVoice } from "../myVoice";
import { mineWords } from "../myVoiceWords";
import { push } from "../nav";
import { setOf, useSpeech } from "../speech";
import { MAKER_WORDS, PART_WORDS, seconds, usual, usualMakers, waitedIn, type Part, type Waited } from "../times";
import { Bar, Button, Problem, Sheet } from "../ui";
import { sizeWords } from "../words";
import { AgentVoices } from "./AgentVoices";

const NOT_REMOVED = "Desk couldn’t remove all of it. Try again.";
const IN_USE = "A conversation is using it. You can remove it once that has ended.";

/** Desk's voice on this phone: fetching it, the space it takes, and removing
 *  it; and whom Desk listens to. */
export function Voice() {
  const speech = useSpeech((s) => s.speech);
  const mine = useMyVoice((s) => s.mine);
  const [removing, setRemoving] = useState(false);
  const set = setOf(speech, "talk");
  const onDisk = (speech?.onDisk ?? 0) - (setOf(speech, "myVoice")?.here ?? 0);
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
      {speech && set && isResting && onDisk > 0 && (
        <section className="group">
          <h2 className="heading">Space</h2>
          <p className="space">It takes up {sizeWords(onDisk)} on this phone.</p>
          <Button kind="danger" disabled={speech.inUse} onPress={() => setRemoving(true)}>
            Remove it
          </Button>
          {speech.inUse && <p className="space muted">{IN_USE}</p>}
          {removing && <RemoveSheet set={set} onDisk={onDisk} inUse={speech.inUse} onClose={() => setRemoving(false)} />}
        </section>
      )}
      <section className="group">
        <h2 className="heading">Whom Desk listens to</h2>
        <ul className="card rows">
          <li>
            <button type="button" className="row" onClick={() => push({ page: "myVoice" })}>
              <Icon name="voice" />
              <span className="row-words">
                <b>Only my voice</b>
                {mine && <span className="muted">{mineWords(mine)}</span>}
              </span>
              <Icon name="next" size={18} />
            </button>
          </li>
        </ul>
      </section>
      <AgentVoices />
      <Quickness />
      <button type="button" className="link" onClick={() => push({ page: "licences" })}>
        Licences
      </button>
    </main>
  );
}

/** How many of the last answers are gone by, and how many are each shown. */
const [USUAL_OF, SHOWN] = [50, 5];

/** How long the person waited for the last answers, and what for. */
function Quickness() {
  const [waits, setWaits] = useState<Waited[]>([]);
  useEffect(() => {
    talkTimes().then(
      (all) => setWaits(all.flatMap((times) => waitedIn(times) ?? []).slice(-USUAL_OF)),
      (e: unknown) => console.warn("how long answers took couldn’t be read:", e),
    );
  }, []);
  if (waits.length === 0)
    return (
      <section className="group">
        <h2 className="heading">How quickly it answers</h2>
        <p className="space muted">Once you’ve talked with an agent, this shows how long you waited, and what for.</p>
      </section>
    );
  const { whole, parts } = usual(waits);
  return (
    <section className="group">
      <h2 className="heading">How quickly it answers</h2>
      <div className="card fetch">
        <div>
          <h3>Usually {seconds(whole)}</h3>
          <p className="muted">From when you stop talking to when you hear the answer.</p>
        </div>
        <PartList parts={parts} />
      </div>
      <Makers waits={waits} />
      <h3 className="heading">The last {waits.length === 1 ? "one" : Math.min(waits.length, SHOWN)}</h3>
      <ul className="card rows">
        {waits
          .slice(-SHOWN)
          .reverse()
          .map(({ on, whole, parts }, i) => (
            <li key={i}>
              <details className="waited">
                <summary>
                  <b>{seconds(whole)}</b>
                  <span className="muted">{dayName(`${on}T12:00:00`)}</span>
                  <Icon name="next" size={18} />
                </summary>
                <PartList parts={parts} />
              </details>
            </li>
          ))}
      </ul>
      <p className="space muted">Only times are kept, never what was said.</p>
    </section>
  );
}

/** How long each voice takes to make the first sentence of an answer. */
function Makers({ waits }: { waits: readonly Waited[] }) {
  const makers = usualMakers(waits);
  return (
    makers.length > 0 && (
      <div className="card fetch">
        <h3>Making the first sentence</h3>
        <ul className="sizes">
          {makers.map(({ by, in: took, failed }) => (
            <li key={by}>
              <span>
                {MAKER_WORDS[by]}
                {failed && (
                  <small className="muted">
                    Failed {failed.times === 1 ? "once" : `${failed.times} times`}, after {seconds(failed.after)}
                  </small>
                )}
              </span>
              {took !== null && <span className="muted">usually {seconds(took)}</span>}
            </li>
          ))}
        </ul>
      </div>
    )
  );
}

const PartList = ({ parts }: Pick<Waited, "parts">) => (
  <ul className="sizes">
    {(Object.keys(PART_WORDS) as Part[]).map(
      (part) =>
        parts[part] !== undefined && (
          <li key={part}>
            <span>{PART_WORDS[part]}</span>
            <span className="muted">{seconds(parts[part])}</span>
          </li>
        ),
    )}
  </ul>
);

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
