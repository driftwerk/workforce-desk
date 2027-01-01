import { useKeyAsk } from "./keys";
import { keyDialogHere } from "./store";

/** A new key for a workspace that refuses the one Desk had, from what the
 *  person was told of it: made there at once where the workspace lets Desk,
 *  else pasted. The dialog keeps the record of it, as it does everywhere. */
export function KeyAsked() {
  const ask = useKeyAsk((s) => s.ask);
  const Dialog = keyDialogHere();
  if (!ask || !Dialog) return null;
  return <Dialog choice={ask.choice} why={ask.why} word="key" again pasted={ask.pasted} onKept={() => undefined} onClose={() => useKeyAsk.setState({ ask: null })} />;
}
