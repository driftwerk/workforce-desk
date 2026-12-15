import type { Pose } from "../motion";

/** A face on screen: shown a pose every frame, `dt` ms after the last. */
export interface Shown {
  /** Who made the model and on what terms. */
  terms: string;
  show: (pose: Pose, dt: number) => void;
  dispose: () => void;
}

/** A face the playground can show: Desk's own drawing, or a model, fetched
 *  from where its makers publish it when first chosen. */
export type Face = { id: string; label: string } & (
  | { kind: "drawn" }
  | { kind: "vrm"; url: string }
  /** `lift`: how far up the model is drawn, as a share of its box, to frame
   *  its face. */
  | { kind: "live2d"; url: string; lift: number }
);

const VRM = "https://raw.githubusercontent.com/vrm-c/vrm-specification/94e82dd346fa6cf0337c4421728640e5252dd38e/samples";
const LIVE2D = "https://raw.githubusercontent.com/Live2D/CubismWebSamples/b1de66b0b1f1cb881d95fb6158622aeb6a2827bd/Samples/Resources";

export const FACES: Face[] = [
  { id: "drawn", label: "Desk's drawing", kind: "drawn" },
  { id: "vrm-twist", label: "VRM: pixiv sample", kind: "vrm", url: `${VRM}/VRM1_Constraint_Twist_Sample/vrm/VRM1_Constraint_Twist_Sample.vrm` },
  { id: "vrm-seed", label: "VRM: Seed-san", kind: "vrm", url: `${VRM}/Seed-san/vrm/Seed-san.vrm` },
  ...(
    [
      ["Hiyori", 0.12],
      ["Haru", 0.12],
      ["Mao", 0.42],
      ["Natori", 0.12],
    ] as const
  ).map(([name, lift]): Face => ({ id: `live2d-${name}`, label: `Live2D: ${name}`, kind: "live2d", url: `${LIVE2D}/${name}/${name}.model3.json`, lift })),
];
