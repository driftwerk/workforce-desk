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

/** Has the person pick a VRM model for the talking head, which Desk keeps
 *  a copy of; its file name, or null when they cancel. */
export const chooseFaceModel = (): Promise<string | null> => invoke("voice_face_choose");

/** The talking head's model, as Desk keeps it: a `.vrm` file's bytes. */
export const faceModel = (): Promise<ArrayBuffer> => invoke("voice_face_model");

export const onFace = (f: (event: FaceEvent) => void) => listen<FaceEvent>("voice-face", (e) => f(e.payload));
