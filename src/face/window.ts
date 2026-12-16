import { emitTo } from "@tauri-apps/api/event";
import { getCurrentWindow, LogicalSize } from "@tauri-apps/api/window";
import { listen } from "../platform";
import type { Theme } from "../theme/tokens";
import type { Around } from "./senses";
import type { Report } from "./store";

/** The talking head's own window's label: its capability names it. */
export const FACE_WINDOW = "face";

/** What the face wears: a face's model (`face`, an agent's or the usual
 *  one), for one choice of it (`id`). */
export interface Wearing {
  face: string;
  id: string;
}

/** What the main window tells the face's window: what to wear (Desk's own
 *  drawing for none), the conversation around it, and the theme. */
export interface FaceState {
  wearing: Wearing | null;
  around: Around;
  theme: Theme;
}

export const sendFaceState = (state: FaceState): Promise<void> => emitTo(FACE_WINDOW, "face-state", state);
export const onFaceState = (f: (state: FaceState) => void) => listen<FaceState>("face-state", (e) => f(e.payload));

/** The face's window is listening, and wants to be told. */
export const faceReady = (): Promise<void> => emitTo("main", "face-ready", null);
export const onFaceReady = (f: () => void) => listen<null>("face-ready", () => f());

export const reportFace = (report: Report): Promise<void> => emitTo("main", "face-shown", report);
export const onFaceReport = (f: (report: Report) => void) => listen<Report>("face-shown", (e) => f(e.payload));

/** `apply` (which says its own failures, answering whether it applied),
 *  made to hold for the latest wish, one at a time: wishes made together
 *  come to the last of them, the first is always applied, and one that
 *  failed is tried again with the next wish. */
export const latest = (apply: (on: boolean) => Promise<boolean>): ((on: boolean) => Promise<void>) => {
  let wanted = false;
  let applied: boolean | null = null;
  let applying: Promise<void> | null = null;
  return (on) => {
    wanted = on;
    applying ??= (async () => {
      await Promise.resolve();
      while (applied !== wanted) {
        const next = wanted;
        if (!(await apply(next))) {
          applied = null;
          break;
        }
        applied = next;
      }
      applying = null;
    })();
    return applying;
  };
};

export const dragFaceWindow = (): Promise<void> => getCurrentWindow().startDragging();

export const sizeFaceWindow = ({ width, height }: Size): Promise<void> => getCurrentWindow().setSize(new LogicalSize(width, height));

export interface Size {
  width: number;
  height: number;
}

/** The least a face's window can be, as Desk's native side has it. */
export const LEAST: Size = { width: 96, height: 110 };

/** A window `from` (its size, and where on the screen a pull on its corner
 *  started) pulled to `to`: never smaller than [`LEAST`]. */
export const resized = (from: Size & { x: number; y: number }, to: { x: number; y: number }): Size => ({
  width: Math.max(LEAST.width, Math.round(from.width + to.x - from.x)),
  height: Math.max(LEAST.height, Math.round(from.height + to.y - from.y)),
});
