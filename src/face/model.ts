import type { VRMHumanBoneName, VRMHumanoid, VRMMeta } from "@pixiv/three-vrm";
import { clamp, type Pose } from "./motion";

/** A model's face on screen: shown a pose every frame, `dt` ms after the
 *  last. */
export interface Shown {
  /** Who made the model and on what terms. */
  terms: string;
  show: (pose: Pose, dt: number) => void;
  dispose: () => void;
}

/** A bone's turn, in radians about x, y and z. */
export type Turn = [number, number, number];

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
export const turn = (p: Pose, share: number): Turn => [radians(p.pitch) * share, radians(p.yaw) * share, -radians(p.roll) * share];

/** A turn made for a model facing the camera, as a model of `version`
 *  takes it: a VRM 0.x model's bones face away, mirrored in x and z. */
export const facing =
  (version: VRMMeta["metaVersion"]) =>
  ([x, y, z]: Turn): Turn =>
    version === "0" ? [-x, y, -z] : [x, y, z];

const bothSides = (bone: "UpperArm" | "LowerArm", [x, y, z]: Turn): [VRMHumanBoneName, Turn][] => [
  [`left${bone}`, [x, y, z]],
  [`right${bone}`, [x, -y, -z]],
];

/** How a model stands at ease, out of the T-pose it is made in: arms down
 *  at its sides, a little forward, bent a little at the elbow. */
const AT_EASE: readonly [VRMHumanBoneName, Turn][] = [...bothSides("UpperArm", [-0.12, 0, -1.2]), ...bothSides("LowerArm", [0, -0.35, 0])];

/** Stands `humanoid` at ease, turned as its model takes it. */
export const standAtEase = (humanoid: VRMHumanoid, turned: (t: Turn) => Turn): void =>
  AT_EASE.forEach(([bone, t]) => humanoid.getNormalizedBoneNode(bone)?.rotation.set(...turned(t)));

/** How tall a view (degrees) shows a model's head and the tops of its
 *  shoulders, and where it is centred, from the heights of its eyes and
 *  shoulders, for a level camera `distance` in front. */
export const headAndShoulders = (eyes: number, shoulders: number, distance: number): { height: number; fov: number } => {
  const span = Math.max(eyes - shoulders, 0.1);
  const top = eyes + 0.9 * span;
  const bottom = shoulders - 0.25 * span;
  return { height: (top + bottom) / 2, fov: (2 * Math.atan((top - bottom) / 2 / distance) * 180) / Math.PI };
};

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
