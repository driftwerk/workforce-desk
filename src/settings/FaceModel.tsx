import { chooseFaceModel } from "../face/api";
import { faceChosen, knownOf, USUAL, useFaceStore } from "../face/store";
import { useDesk } from "../hub/store";
import { useSettings } from "./store";

/** `models` with `agent`'s own as `name`, or without one for none. */
const withModel = (models: Readonly<Record<string, string>>, agent: string, name: string | null): Record<string, string> => {
  const { [agent]: _was, ...others } = models;
  return name ? { ...others, [agent]: name } : others;
};

/** Which face the talking head wears: for everyone (the usual face), Desk's
 *  own drawing or a VRM model the person chooses; for `agent`, its own
 *  model or the usual face. Says who made a model, or why it can't be
 *  shown. */
export function FaceModel({ agent }: { agent?: { key: string; name: string } }) {
  const face = agent?.key ?? USUAL;
  const model = useSettings((s) => (agent ? (s.talkingHeadModels[agent.key] ?? null) : s.talkingHeadModel));
  const set = useSettings((s) => s.set);
  const { terms, failure } = useFaceStore((s) => knownOf(s.faces, face));
  const fail = useDesk((s) => s.fail);
  const wear = (name: string | null) => {
    faceChosen(face);
    set(agent ? { talkingHeadModels: withModel(useSettings.getState().talkingHeadModels, agent.key, name) } : { talkingHeadModel: name });
  };
  const choose = () =>
    chooseFaceModel(face).then((name) => {
      if (name) wear(name);
    }, fail);
  const fallback = agent ? "The usual face" : "Desk’s own drawing";
  return (
    <section className="prov-section">
      <h2 className="field-label">{agent ? `${agent.name}’s face` : "Face"}</h2>
      <span className="small faint">{model ? `${model}, a VRM model` : fallback}</span>
      {model && failure && <span className="small state-blocked">It can’t be shown, so {agent ? "the usual face" : "Desk’s drawing"} is: {failure}</span>}
      {model && terms && <span className="small faint">{terms}</span>}
      <div className="theme-actions">
        <button type="button" className="btn" onClick={() => void choose()}>
          Choose a VRM model…
        </button>
        {model && (
          <button type="button" className="btn" onClick={() => wear(null)}>
            {agent ? "Use the usual face" : "Use Desk’s drawing"}
          </button>
        )}
      </div>
      <span className="small faint">
        {agent
          ? `The talking head wears it while you talk with ${agent.name}.`
          : "Any .vrm file: VRoid Studio makes them, and VRoid Hub and Booth share many. Desk keeps its own copy, and draws it on this computer. Each agent can have a face of its own, in their settings."}
      </span>
    </section>
  );
}
