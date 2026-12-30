import { Confirm } from "../ui/Confirm";
import { hubSaid } from "../ui/hubSaid";
import { useCost } from "./ask";

export const MAY_BE_CHARGED = "This may be charged";
export const GO_AHEAD = "Go ahead, it may be charged";

/** The warning before what may be charged, while one waits on the person. */
export function CostDialog() {
  const ask = useCost((s) => s.asks[0]);
  if (!ask) return null;
  return (
    <Confirm key={ask.id} title={MAY_BE_CHARGED} action={GO_AHEAD} tone="signal" onePress say={hubSaid} onConfirm={ask.send} onClose={ask.close}>
      {ask.said.map((p) => (
        <p key={p}>{p}</p>
      ))}
    </Confirm>
  );
}
