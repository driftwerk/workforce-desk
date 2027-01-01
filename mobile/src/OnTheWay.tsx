import { AttachedFace } from "./Attach";
import { sendFilesAgain, takeFilesBack } from "./chat";
import type { Parcel } from "./parcels";
import { isReached, type Place } from "./places";
import { asRead, STANDS } from "./Unsent";

const standing = ({ files, why, isHandedOver }: Parcel, online: boolean): string => {
  if (why) return `${STANDS[isHandedOver ? "unsure" : "refused"]}: ${why}`;
  if (!online) return "Waiting to send";
  const there = files.filter((f) => f.carried).length;
  if (files.length === 1) return files[0]!.preview ? "Sending the picture…" : "Sending the file…";
  return `Sending ${Math.min(there + 1, files.length)} of ${files.length} files…`;
};

/** The messages whose files are still on their way; `quiet`, where VoiceOver
 *  isn’t to speak of them by itself. */
export const OnTheWay = ({ place, parcels, quiet = false }: { place: Place; parcels: readonly Parcel[]; quiet?: boolean }) =>
  parcels.map((p) => (
    <div key={p.id} className="outgoing">
      <div className="files">
        {p.files.map((f) => (
          <div key={f.id} className={f.preview ? "picture" : "file"} role="img" aria-label={f.name}>
            <AttachedFace file={f} />
          </div>
        ))}
      </div>
      {p.text !== "" && <p className="bubble">{asRead(p.text)}</p>}
      <p className={p.why ? "problem" : "muted"} role={quiet ? undefined : "status"}>
        {standing(p, isReached(place))}
      </p>
      {p.why && (
        <button type="button" className="link" onClick={() => void sendFilesAgain(place.id, p.id)}>
          {p.isHandedOver ? "Send again" : "Try again"}
        </button>
      )}
      {(p.why || !p.isHandedOver) && (
        <button type="button" className="link" onClick={() => void takeFilesBack(place.id, p.id)}>
          {p.isHandedOver ? "Leave it" : "Don’t send"}
        </button>
      )}
    </div>
  ));
