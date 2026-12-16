/** A face the playground can show: Desk's own drawing, or a VRM model,
 *  fetched from where its makers publish it when first chosen. */
export type Face = { id: string; label: string } & ({ kind: "drawn" } | { kind: "vrm"; url: string });

const VRM = "https://raw.githubusercontent.com/vrm-c/vrm-specification/94e82dd346fa6cf0337c4421728640e5252dd38e/samples";

export const FACES: Face[] = [
  { id: "drawn", label: "Desk's drawing", kind: "drawn" },
  { id: "vrm-twist", label: "VRM: pixiv sample", kind: "vrm", url: `${VRM}/VRM1_Constraint_Twist_Sample/vrm/VRM1_Constraint_Twist_Sample.vrm` },
  { id: "vrm-seed", label: "VRM: Seed-san", kind: "vrm", url: `${VRM}/Seed-san/vrm/Seed-san.vrm` },
];
