import type { VRMMeta } from "@pixiv/three-vrm";
import type { Pose } from "./motion";

/** A model's face on screen: shown a pose every frame, `dt` ms after the
 *  last. */
export interface Shown {
  /** Who made the model and on what terms. */
  terms: string;
  show: (pose: Pose, dt: number) => void;
  dispose: () => void;
}

const clamp = (x: number, low = 0, high = 1): number => Math.min(Math.max(x, low), high);

const radians = (degrees: number): number => (degrees * Math.PI) / 180;

/** A model's expressions for a pose: its mouth's vowels, blink and moods.
 *  The drawn face's lids rest a little lowered, which a model's eyes show
 *  fully open; a smile never shuts the eyes, as some models' happy does. */
export const expressions = (p: Pose): Record<string, number> => ({
  aa: clamp(p.open * (1 - 0.6 * Math.abs(p.wide))),
  ee: clamp(p.open * Math.max(p.wide, 0)),
  ou: clamp(p.open * Math.max(-p.wide, 0)),
  ih: clamp(0.6 * p.bite),
  blink: clamp((p.lids - 0.1) / 0.9),
  happy: clamp(0.6 * (p.smile - 0.12), 0, 0.35),
  sad: clamp(0.8 * p.browTilt),
  surprised: clamp(p.browLift - 0.3, 0, 0.4),
});

/** A model's turn (radians, about x, y and z) for a pose, `share` of it:
 *  its front faces the camera, so turning right on screen is about +y,
 *  nodding down about +x, and a clockwise roll about -z. */
export const turn = (p: Pose, share: number): [number, number, number] => [radians(p.pitch) * share, radians(p.yaw) * share, -radians(p.roll) * share];

/** Where a model looks, beside the camera, for a pose's gaze. */
export const gaze = (p: Pose): [number, number] => [0.25 * p.gazeX, -0.2 * p.gazeY];

/** Who made a model and the terms it gives, as its own file says. */
export const termsOf = (m: VRMMeta): string =>
  (m.metaVersion === "0"
    ? [m.title, m.author && `by ${m.author}`, m.licenseName]
    : [
        m.name,
        m.authors.length > 0 && `by ${m.authors.join(", ")}`,
        m.licenseUrl,
        m.allowRedistribution === undefined ? null : m.allowRedistribution ? "may be passed on" : "may not be passed on",
        m.commercialUsage && `commercial use: ${m.commercialUsage}`,
      ]
  )
    .filter(Boolean)
    .join(" · ");
