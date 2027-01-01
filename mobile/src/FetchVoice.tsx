import { useEffect, useRef, useState } from "react";
import type { ModelSet, NetworkKind, SpeechModels } from "./native";
import { cancelFetch, fetchSet, setOf, useSpeech } from "./speech";
import { Button, readHeading } from "./ui";
import { fetchChoices, fetchedWords, MODEL_WORDS, pausedWords, putsOffWords, SET_WORDS, sizeWords, toFetch } from "./words";

/** What this phone lacks of a set, what a spoken conversation needs if none is
 *  named: its size, fetching it, and how that goes. Nothing once it's all
 *  here. */
export function FetchVoice({ name = "talk" }: { name?: ModelSet }) {
  const speech = useSpeech((s) => s.speech);
  const set = setOf(speech, name);
  return speech && set ? <Stand set={set} network={speech.network} putsOff={putsOffWords(speech, name)} /> : null;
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

/** How long a step may take to follow what the person tapped. */
const FOLLOWS_MS = 2_000;

const titleOf = (set: SpeechModels, network: NetworkKind): string => {
  const { step } = set;
  const { starts, within, needs, needsRest } = SET_WORDS[set.name];
  switch (step.type) {
    case "missing":
      return `${set.here > 0 ? needsRest : needs}: ${toFetch(set)}`;
    case "ready":
      return `${starts} is on this phone`;
    case "fetching":
    case "settling":
      return `Fetching ${within}`;
    default:
      return pausedWords(set, step, network).title;
  }
};

/** Has VoiceOver go to each step that follows the person's own tap, and only
 *  speak of one that came by itself: they may be on a button. */
const useSteps = (name: ModelSet, step: string, title: string): { told: string | null; taps: () => void } => {
  const was = useRef(step);
  const tappedAt = useRef(-Infinity);
  const [told, tell] = useState<string | null>(null);
  useEffect(() => {
    if (was.current === step) return;
    was.current = step;
    const isTheirs = performance.now() - tappedAt.current < FOLLOWS_MS;
    tappedAt.current = -Infinity;
    if (isTheirs) readHeading(`.fetch[data-set="${name}"] h2`);
    tell(isTheirs ? null : title);
  }, [name, step, title]);
  return { told, taps: () => void (tappedAt.current = performance.now()) };
};

function Stand({ set, network, putsOff }: { set: SpeechModels; network: NetworkKind; putsOff: string | null }) {
  const { told, taps } = useSteps(set.name, stepOf(set), titleOf(set, network));
  return (
    <>
      <p className="heard" role="status">
        {told}
      </p>
      {set.step.type !== "ready" && (
        <section className="card fetch" data-set={set.name} onClickCapture={taps}>
          {set.step.type === "missing" ? <Offer set={set} network={network} putsOff={putsOff} /> : <Under set={set} network={network} />}
        </section>
      )}
    </>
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

function Offer({ set, network, putsOff }: { set: SpeechModels; network: NetworkKind; putsOff: string | null }) {
  const { note, wait, anyway } = fetchChoices(network);
  return (
    <>
      <div>
        <h2>{titleOf(set, network)}</h2>
        <p className="muted">It’s fetched once, and stays on this phone.</p>
      </div>
      <Parts set={set} />
      {putsOff && <p>{putsOff}</p>}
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
  const paused = step.type === "waiting" || step.type === "stopped" ? pausedWords(set, step, network) : null;
  const { anyway } = fetchChoices(network);
  const isCostly = step.type === "waiting" && step.why === "costly";
  return (
    <>
      <div>
        <h2>{titleOf(set, network)}</h2>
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
