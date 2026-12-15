import { invoke, listen } from "../platform";

/** How open (0–1), wide (-1 rounded to 1 spread) and bitten (0–1) a mouth is. */
export type Mouth = readonly [open: number, wide: number, bite: number];

/** What voice tells the face (`voice-face`): mouths for speech about to be
 *  heard, from `at` (ms since the epoch) one every `step` ms; that it was
 *  stopped; when the person starts and stops speaking, and how loud they are. */
export type FaceEvent =
  | { kind: "speak"; at: number; step: number; mouths: Mouth[] }
  | { kind: "hush" }
  | { kind: "hearing"; speaking: boolean }
  | { kind: "level"; level: number };

/** Whether the face is on screen: voice tells it nothing otherwise. */
export const showFace = (on: boolean): Promise<void> => invoke("voice_face", { on });

/** The talking head's chosen model, as its `.vrm` file's bytes. */
export const faceModel = (): Promise<ArrayBuffer> => invoke("voice_face_model");

export const onFace = (f: (event: FaceEvent) => void) => listen<FaceEvent>("voice-face", (e) => f(e.payload));
