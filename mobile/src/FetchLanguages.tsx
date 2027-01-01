import { push } from "./nav";
import { fetchSet, setOf, useSpeech } from "./speech";
import { Button } from "./ui";
import { fetchChoices, putsOffWords, standWords, toFetch } from "./words";

/** Fetches the model for more languages than English, or says how that goes:
 *  the rest is among the voice settings. */
export function FetchLanguages() {
  const speech = useSpeech((s) => s.speech);
  const set = setOf(speech, "languages");
  if (!speech || !set || set.step.type === "ready") return null;
  const isMissing = set.step.type === "missing";
  const { wait, anyway } = fetchChoices(speech.network);
  const putsOff = isMissing && putsOffWords(speech, "languages");
  return (
    <>
      {putsOff && <p>{putsOff}</p>}
      <Button onPress={() => (isMissing ? fetchSet("languages", "free") : push({ page: "voice" }))}>{isMissing ? `${wait}: ${toFetch(set)}` : standWords(set)}</Button>
      {isMissing && anyway && <Button onPress={() => fetchSet("languages", anyway.over)}>{anyway.words}</Button>}
    </>
  );
}
