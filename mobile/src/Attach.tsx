import { useEffect, useState } from "react";
import { describe, kindOf } from "../../src/attachments/kinds";
import { attach, detach, lookAt, MAX_FILES, NOTHING, useAttaching } from "./attaching";
import { FileFace } from "./Files";
import { Icon, type IconName } from "./icons";
import { canPasteFiles, openSettings, type AttachFrom, type Attached } from "./native";
import { Button, Sheet } from "./ui";

const FROM: readonly [AttachFrom, string, IconName][] = [
  ["photos", "Photos", "photos"],
  ["camera", "Camera", "camera"],
  ["files", "Files", "file"],
  ["paste", "Paste", "paste"],
];

/** Has the person attach something to what they write at `at`; where nothing
 *  can be, `cannot` says why. */
export function AttachButton({ at, cannot }: { at: string; cannot: string | null }) {
  const [asked, ask] = useState(false);
  const isChoosing = useAttaching((s) => (s[at] ?? NOTHING).isChoosing);
  return (
    <>
      <button type="button" className="attach" aria-label="Add a photo or file" aria-busy={isChoosing} disabled={isChoosing} onClick={() => ask(true)}>
        <Icon name="add" />
      </button>
      {asked && <AttachSheet at={at} cannot={cannot} onClose={() => ask(false)} />}
    </>
  );
}

function AttachSheet({ at, cannot, onClose }: { at: string; cannot: string | null; onClose: () => void }) {
  const [canPaste, setCanPaste] = useState(false);
  useEffect(() => {
    if (cannot === null) canPasteFiles().then(setCanPaste, (e: unknown) => console.warn("what was copied isn’t known:", e));
  }, [cannot]);
  if (cannot !== null)
    return (
      <Sheet title="Add a photo or file" onClose={onClose}>
        <p>{cannot}</p>
        <Button onPress={onClose}>OK</Button>
      </Sheet>
    );
  return (
    <Sheet title="Add a photo or file" onClose={onClose}>
      <div className="attach-from">
        {FROM.filter(([from]) => from !== "paste" || canPaste).map(([from, name, icon]) => (
          <button
            key={from}
            type="button"
            onClick={() => {
              onClose();
              void attach(at, from);
            }}
          >
            <Icon name={icon} size={26} />
            {name}
          </button>
        ))}
      </div>
      <p className="muted">Up to {MAX_FILES} at a time, 25 MB each. Pictures are made smaller, and where they were taken is left out. Videos and other files go as they are, and may tell where they were made.</p>
      <Button onPress={onClose}>Cancel</Button>
    </Sheet>
  );
}

/** What a file waiting to go looks like. */
export const AttachedFace = ({ file: { name, type, size, preview } }: { file: Attached }) => (preview ? <img src={preview} alt="" /> : <FileFace name={name} type={type} about={describe(kindOf(type, name), size)} />);

/** What goes with what the person writes at `at`, before it's sent. */
export function AttachedList({ at }: { at: string }) {
  const { files, isChoosing, problem, needsCamera } = useAttaching((s) => s[at] ?? NOTHING);
  return (
    <>
      {files.length > 0 && (
        <ul className="attached" aria-label="Goes with your message">
          {files.map((f) => (
            <li key={f.id}>
              <button type="button" className={f.preview ? "attached-picture" : "file"} aria-label={`Look at ${f.name}`} onClick={() => void lookAt(at, f)}>
                <AttachedFace file={f} />
              </button>
              <button type="button" className="detach" aria-label={`Remove ${f.name}`} onClick={() => detach(at, f)}>
                <span>
                  <Icon name="close" size={14} />
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {isChoosing && (
        <p className="muted attach-says" role="status">
          Getting it ready…
        </p>
      )}
      {problem && (
        <p className="problem attach-says" role="alert">
          {problem}
        </p>
      )}
      {needsCamera && (
        <p className="problem attach-says" role="alert">
          Desk can’t use the camera.{" "}
          <button type="button" className="link" onClick={() => void openSettings()}>
            Allow it in Settings
          </button>
        </p>
      )}
    </>
  );
}
