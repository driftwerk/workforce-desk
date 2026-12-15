import { chooseFaceModel } from "../face/api";
import { faceChosen, useFaceStore } from "../face/store";
import { useDesk } from "../hub/store";
import { useSettings } from "./store";

/** Which face the talking head wears: Desk's own drawing, or a VRM model
 *  the person chooses, with who made it, or why it can't be shown. */
export function FaceModel() {
  const model = useSettings((s) => s.talkingHeadModel);
  const set = useSettings((s) => s.set);
  const { terms, failure } = useFaceStore();
  const fail = useDesk((s) => s.fail);
  const choose = () =>
    chooseFaceModel().then((name) => {
      if (!name) return;
      faceChosen();
      set({ talkingHeadModel: name });
    }, fail);
  const drawing = () => {
    faceChosen();
    set({ talkingHeadModel: null });
  };
  return (
    <section className="prov-section">
      <h2 className="field-label">Face</h2>
      <span className="small faint">{model ? `${model}, a VRM model` : "Desk’s own drawing"}</span>
      {model && failure && <span className="small state-blocked">It can’t be shown, so Desk’s drawing is: {failure}</span>}
      {model && terms && <span className="small faint">{terms}</span>}
      <div className="theme-actions">
        <button type="button" className="btn" onClick={() => void choose()}>
          Choose a VRM model…
        </button>
        {model && (
          <button type="button" className="btn" onClick={drawing}>
            Use Desk’s drawing
          </button>
        )}
      </div>
      <span className="small faint">Any .vrm file: VRoid Studio makes them, and VRoid Hub and Booth share many. Desk keeps its own copy, and draws it on this computer.</span>
    </section>
  );
}
