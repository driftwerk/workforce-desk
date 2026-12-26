import type { NetworkKind, SpeechModels } from "./native";
import { cancelFetch, fetchSet, setOf, useSpeech } from "./speech";
import { Button, useStepRead } from "./ui";
import { fetchChoices, fetchedWords, MODEL_WORDS, pausedWords, sizeWords, toFetch } from "./words";

/** What a spoken conversation needs and this phone lacks: its size, fetching
 *  it, and how that goes. Nothing once it's all here. */
export function FetchVoice() {
  const speech = useSpeech((s) => s.speech);
  const set = setOf(speech, "talk");
  return speech && set ? <Stand set={set} network={speech.network} /> : null;
}

/** How a step is told apart from the one before it, to be read out. */
const stepOf = ({ step }: SpeechModels): string => {
  switch (step.type) {
    case "settling":
      return "fetching";
    case "waiting":
      return step.why;
    case "stopped":
      return step.why.type;
    default:
      return step.type;
  }
};

function Stand({ set, network }: { set: SpeechModels; network: NetworkKind }) {
  useStepRead(stepOf(set), ".fetch h2");
  if (set.step.type === "ready") return null;
  return (
    <section className="card fetch">
      {set.step.type === "missing" ? <Offer set={set} network={network} /> : <Under set={set} network={network} />}
    </section>
  );
}

/** The models of `set`, with the size of each. */
export function Parts({ set }: { set: SpeechModels }) {
  return (
    <ul className="sizes">
      {set.parts.map((part) => (
        <li key={part.does}>
          <span>{MODEL_WORDS[part.does]}</span>
          <span className="muted">{part.here && set.step.type !== "ready" ? "Here already" : sizeWords(part.bytes)}</span>
        </li>
      ))}
    </ul>
  );
}

function Offer({ set, network }: { set: SpeechModels; network: NetworkKind }) {
  const { note, wait, anyway } = fetchChoices(network);
  return (
    <>
      <div>
        <h2>{set.here > 0 ? `Desk needs the rest of its voice: ${toFetch(set)}` : `Desk needs to fetch its voice first: ${toFetch(set)}`}</h2>
        <p className="muted">It’s fetched once, and stays on this phone.</p>
      </div>
      <Parts set={set} />
      {note && <p>{note}</p>}
      <Button kind="main" onPress={() => fetchSet(set.name, "free")}>
        {wait}
      </Button>
      {anyway && <Button onPress={() => fetchSet(set.name, anyway.over)}>{anyway.words}</Button>}
    </>
  );
}

/** A fetching under way, or held up. */
function Under({ set, network }: { set: SpeechModels; network: NetworkKind }) {
  const { step } = set;
  const paused = step.type === "waiting" || step.type === "stopped" ? pausedWords(step, network, set.over) : null;
  const { anyway } = fetchChoices(network);
  const isCostly = step.type === "waiting" && step.why === "costly";
  return (
    <>
      <div>
        <h2>{paused?.title ?? "Fetching Desk’s voice"}</h2>
        <p className="muted">{paused?.text ?? "Keep Desk open. If you leave it or lock the phone, it goes on once you’re back."}</p>
      </div>
      <div className="fetched">
        <progress value={set.here} max={set.bytes} data-paused={paused ? true : undefined} aria-label="Fetched" />
        <p className="muted">{step.type === "settling" ? `${fetchedWords(set)}. Checking what came…` : fetchedWords(set)}</p>
      </div>
      {isCostly && anyway && <Button onPress={() => fetchSet(set.name, anyway.over)}>{anyway.words}</Button>}
      {paused?.again && (
        <Button kind="main" onPress={() => fetchSet(set.name, set.over)}>
          {step.type === "waiting" ? "Try now" : "Try again"}
        </Button>
      )}
      <Button onPress={cancelFetch}>Cancel</Button>
      <p className="muted">If you cancel, a part that isn’t all here yet is removed.</p>
    </>
  );
}
