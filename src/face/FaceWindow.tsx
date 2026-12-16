import { useEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { deskReady, subscribe, windowBackground } from "../platform";
import { applyTheme } from "../theme/store";
import type { Theme } from "../theme/tokens";
import { faceModel, onFace } from "./api";
import type { Shown } from "./model";
import { ModelFace } from "./ModelFace";
import type { Senses } from "./motion";
import { Rig } from "./Rig";
import { NOTHING_HEARD, told, useSenses } from "./senses";
import { dragFaceWindow, faceReady, onFaceState, reportFace, resized, sizeFaceWindow, type FaceState, type Wearing } from "./window";

const opening =
  (face: string) =>
  async (box: HTMLElement): Promise<Shown> => {
    const [{ openVrm }, bytes] = await Promise.all([import("./vrm"), faceModel(face)]);
    return openVrm(box, bytes);
  };

function Model({ wearing, meanwhile, senses }: { wearing: Wearing; meanwhile: ReactNode; senses: (now: number) => Senses }) {
  const { face, id } = wearing;
  const open = useMemo(() => opening(face), [face]);
  return (
    <ModelFace
      className="talking-head"
      open={open}
      senses={senses}
      meanwhile={meanwhile}
      opened={(shown) => void reportFace({ face, id, terms: shown.terms }).catch(() => undefined)}
      failed={(failure) => void reportFace({ face, id, failure }).catch(() => undefined)}
    />
  );
}

/** Pulling the corner sizes the window, from where on the screen the pull
 *  started, once a frame. */
function Corner() {
  const from = useRef<Parameters<typeof resized>[0] | null>(null);
  const to = useRef<{ x: number; y: number } | null>(null);
  const start = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    from.current = { x: e.screenX, y: e.screenY, width: window.innerWidth, height: window.innerHeight };
  };
  const send = () => {
    if (from.current && to.current) void sizeFaceWindow(resized(from.current, to.current)).catch(() => undefined);
    to.current = null;
  };
  const pull = (e: PointerEvent<HTMLDivElement>) => {
    if (!from.current) return;
    const waiting = to.current !== null;
    to.current = { x: e.screenX, y: e.screenY };
    if (!waiting) requestAnimationFrame(send);
  };
  const stop = () => {
    send();
    from.current = null;
  };
  return <div className="face-corner" aria-hidden="true" onPointerDown={start} onPointerMove={pull} onPointerUp={stop} onPointerCancel={stop} />;
}

function Face({ state }: { state: FaceState }) {
  const heard = useRef(NOTHING_HEARD);
  useEffect(() => subscribe(onFace((e) => (heard.current = told(heard.current, e, Date.now())))), []);
  const senses = useSenses(heard, () => state.around);
  const drawn = <Rig className="talking-head" senses={senses} />;
  const drag = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button === 0) void dragFaceWindow().catch(() => undefined);
  };
  return (
    <div className="face-window" onPointerDown={drag}>
      {state.wearing ? <Model key={`${state.wearing.face}:${state.wearing.id}`} wearing={state.wearing} meanwhile={drawn} senses={senses} /> : drawn}
      <Corner />
    </div>
  );
}

/** The whole of the talking head's own window: the face the main window
 *  says to wear, in its theme, moved anywhere by dragging it and sized by
 *  pulling its corner. Shown once it has first been told. */
export function FaceWindow() {
  const [state, setState] = useState<FaceState | null>(null);
  const [theme, setTheme] = useState<Theme | null>(null);
  useEffect(() => {
    const listening = onFaceState((next) => {
      setState(next);
      setTheme((was) => (was && JSON.stringify(was) === JSON.stringify(next.theme) ? was : next.theme));
    });
    void listening.then(() => faceReady()).catch(() => undefined);
    return subscribe(listening);
  }, []);

  const shown = useRef(false);
  useEffect(() => {
    if (!theme) return;
    applyTheme(theme);
    const ground = theme.colors.raised;
    void (shown.current ? windowBackground(ground) : deskReady(ground)).catch(() => undefined);
    shown.current = true;
  }, [theme]);

  return state && <Face state={state} />;
}
