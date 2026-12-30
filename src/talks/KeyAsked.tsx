import { keyAdded, useKeyAsk } from "./keys";
import { keyDialogHere } from "./store";

/** The key the person is adding for a workspace that refuses the one Desk
 *  had, from what they were told of it. */
export function KeyAsked() {
  const ask = useKeyAsk((s) => s.ask);
  const Dialog = keyDialogHere();
  if (!ask || !Dialog) return null;
  return <Dialog choice={ask.choice} why={ask.why} word="key" again pasted={ask.pasted} onKept={() => keyAdded(ask)} onClose={() => useKeyAsk.setState({ ask: null })} />;
}
