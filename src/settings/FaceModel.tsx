import { baseName } from "../ui/paths";
import { pickModelFile } from "./files";
import { useSettings } from "./store";

/** Which face the talking head wears: Desk's own drawing, or a VRM model
 *  the person chooses. */
export function FaceModel() {
  const model = useSettings((s) => s.talkingHeadModel);
  const set = useSettings((s) => s.set);
  return (
    <section className="prov-section">
      <h2 className="field-label">Face</h2>
      <span className="small faint">{model ? `${baseName(model)}, a VRM model` : "Desk’s own drawing"}</span>
      <div className="theme-actions">
        <button type="button" className="btn" onClick={() => void pickModelFile().then((path) => path && set({ talkingHeadModel: path }))}>
          Choose a VRM model…
        </button>
        {model && (
          <button type="button" className="btn" onClick={() => set({ talkingHeadModel: null })}>
            Use Desk’s drawing
          </button>
        )}
      </div>
      <span className="small faint">Any .vrm file: VRoid Studio makes them, and VRoid Hub and Booth share many. It’s drawn on this computer.</span>
    </section>
  );
}
