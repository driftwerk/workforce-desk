import { useEffect, useRef, useState } from "react";
import { describe, kindOf } from "../../src/attachments/kinds";
import { conversationOf } from "./keys";
import { openFile, stopOpening } from "./native";
import type { Carried } from "./outbox";
import { atHand, isLight, isPicture, picture } from "./pictures";

const nameOf = ({ filename }: Carried): string => filename || "A file";

/** A file as a card: its kind, its name and `about` it. */
export const FileFace = ({ name, type, about }: { name: string; type: string; about: string }) => (
  <>
    <span className="file-kind" aria-hidden="true">
      {kindOf(type, name).badge}
    </span>
    <span className="file-words">
      <b>{name}</b>
      <span className="muted">{about}</span>
    </span>
  </>
);

/** Opens a file in the iPhone's own viewer, or no longer, if it's on its way
 *  there; whether it is, and whether it couldn't be opened. */
const useOpening = (at: string, file: Carried): { isOpening: boolean; failed: boolean; open: () => void } => {
  const [opening, setOpening] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const open = (): void => {
    if (opening !== null) return void stopOpening(opening).catch((e: unknown) => console.warn("a file is still being opened:", e));
    const { place, agent } = conversationOf(at);
    const id = crypto.randomUUID();
    setOpening(id);
    setFailed(false);
    openFile(place, agent, file, id)
      .catch((e: unknown) => {
        console.warn("a file couldn’t be opened:", e);
        setFailed(true);
      })
      .finally(() => setOpening(null));
  };
  return { isOpening: opening !== null, failed, open };
};

const OPENING = "Opening… Tap to stop.";
const NOT_OPENED = "It couldn’t be opened. Tap to try again.";

function FileCard({ at, file }: { at: string; file: Carried }) {
  const { isOpening, failed, open } = useOpening(at, file);
  const about = isOpening ? OPENING : failed ? NOT_OPENED : describe(kindOf(file.media_type, file.filename), file.size, file.duration);
  return (
    <button type="button" className="file" aria-busy={isOpening} onClick={open}>
      <FileFace name={nameOf(file)} type={file.media_type} about={about} />
    </button>
  );
}

/** Whether it has come near what is in view. */
const useNear = (): [React.RefObject<HTMLDivElement | null>, boolean] => {
  const box = useRef<HTMLDivElement>(null);
  const [isNear, setNear] = useState(!("IntersectionObserver" in window));
  useEffect(() => {
    if (isNear || !box.current) return;
    const sight = new IntersectionObserver((all) => all.some((e) => e.isIntersecting) && setNear(true), { rootMargin: "400px" });
    sight.observe(box.current);
    return () => sight.disconnect();
  }, [isNear]);
  return [box, isNear];
};

function Picture({ at, file, online }: { at: string; file: Carried; online: boolean }) {
  const [box, isNear] = useNear();
  const [shown, setShown] = useState(() => atHand(at, file));
  const [failed, setFailed] = useState(false);
  const { isOpening, failed: notOpened, open } = useOpening(at, file);
  const comes = isNear && online && isLight(file) && shown === null;
  useEffect(() => {
    if (!comes) return;
    let isGone = false;
    setFailed(false);
    picture(at, file).then(
      (p) => !isGone && setShown(p),
      (e: unknown) => {
        console.warn("a picture couldn’t be shown:", e);
        if (!isGone) setFailed(true);
      },
    );
    return () => {
      isGone = true;
    };
  }, [at, file, comes]);
  if (shown === null && (failed || !isLight(file))) return <FileCard at={at} file={file} />;
  const { width, height } = file;
  return (
    <div ref={box} className="picture">
      <button type="button" aria-label={`Picture, ${nameOf(file)}`} aria-busy={isOpening} onClick={open} style={width && height ? { aspectRatio: `${width} / ${height}` } : undefined}>
        {shown ? <img src={shown} alt="" /> : <span className="muted">{online ? "Getting the picture…" : nameOf(file)}</span>}
      </button>
      {(isOpening || notOpened) && <p className="muted">{isOpening ? OPENING : NOT_OPENED}</p>}
    </div>
  );
}

/** The files of a message, each opened by a tap. */
export const Files = ({ at, files, online }: { at: string; files: readonly Carried[]; online: boolean }) => (
  <div className="files">{files.map((f) => (isPicture(f) ? <Picture key={f.artifact_id} at={at} file={f} online={online} /> : <FileCard key={f.artifact_id} at={at} file={f} />))}</div>
);
