import type { Pose } from "../motion";

const clamp = (x: number, low = 0, high = 1): number => Math.min(Math.max(x, low), high);

const radians = (degrees: number): number => (degrees * Math.PI) / 180;

/** How shut the eyes are, 0 to 1: the drawn face's lids rest a little
 *  lowered, which a model's eyes show fully open. */
const shut = (p: Pose): number => clamp((p.lids - 0.1) / 0.9);

/** A VRM model's expressions for a pose: its mouth's vowels, blink and
 *  moods. */
export const vrmExpressions = (p: Pose): Record<string, number> => ({
  aa: clamp(p.open * (1 - 0.6 * Math.abs(p.wide))),
  ee: clamp(p.open * Math.max(p.wide, 0)),
  ou: clamp(p.open * Math.max(-p.wide, 0)),
  ih: clamp(0.6 * p.bite),
  blink: shut(p),
  happy: clamp(0.6 * (p.smile - 0.12), 0, 0.35),
  sad: clamp(0.8 * p.browTilt),
  surprised: clamp(p.browLift - 0.3, 0, 0.4),
});

/** A VRM model's neck and head turn (radians, about x, y and z) for a
 *  pose: the head takes most of it. Its front faces the camera, so turning
 *  right on screen is about +y, nodding down about +x, and a clockwise roll
 *  about -z. */
export const vrmTurn = (p: Pose, share: number): [number, number, number] => [radians(p.pitch) * share, radians(p.yaw) * share, -radians(p.roll) * share];

/** Where a VRM model looks, beside the camera, for a pose's gaze. */
export const vrmGaze = (p: Pose): [number, number] => [0.25 * p.gazeX, -0.2 * p.gazeY];

/** A Live2D model's standard parameters for a pose. */
export const live2dParameters = (p: Pose): Record<string, number> => {
  const eye = 1 - shut(p);
  return {
    ParamAngleX: 3 * p.yaw,
    ParamAngleY: -3 * p.pitch,
    ParamAngleZ: -3 * p.roll,
    ParamBodyAngleX: p.yaw,
    ParamEyeLOpen: eye,
    ParamEyeROpen: eye,
    ParamEyeBallX: p.gazeX,
    ParamEyeBallY: -p.gazeY,
    ParamBrowLY: p.browLift,
    ParamBrowRY: p.browLift,
    ParamBrowLForm: -p.browTilt,
    ParamBrowRForm: -p.browTilt,
    ParamMouthOpenY: clamp(1.2 * p.open),
    ParamMouthForm: clamp(1.4 * p.smile + 0.3 * p.wide, -1, 1),
    ParamBreath: (p.breath + 1) / 2,
  };
};
