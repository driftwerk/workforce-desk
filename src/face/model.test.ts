import { VRMHumanoid, type VRM0Meta, type VRM1Meta, type VRMHumanBoneName, type VRMHumanBones, type VRMMeta } from "@pixiv/three-vrm";
import { Object3D, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import { expressions, facing, gaze, headAndShoulders, standAtEase, termsOf, turn, type Turn } from "./model";
import { still, type Pose } from "./motion";

const rest = still(0).pose;
const pose = (p: Partial<Pose>): Pose => ({ ...rest, ...p });

describe("a model's face, from the face's pose", () => {
  it("rests with the mouth shut and the eyes open", () => {
    expect(expressions(rest)).toMatchObject({ aa: 0, ee: 0, ou: 0, blink: 0 });
  });

  it("says a spread vowel with ee, a rounded one with ou, an open one with aa", () => {
    expect(expressions(pose({ open: 0.8, wide: 1 }))).toMatchObject({ ee: 0.8, ou: 0 });
    expect(expressions(pose({ open: 0.8, wide: -1 }))).toMatchObject({ ee: 0, ou: 0.8 });
    expect(expressions(pose({ open: 0.8, wide: 0 })).aa).toBeCloseTo(0.8);
  });

  it("blinks with the lids, and smiles without shutting its eyes", () => {
    expect(expressions(pose({ lids: 1 })).blink).toBe(1);
    expect(expressions(pose({ smile: 0.7 })).happy).toBeLessThanOrEqual(0.35);
    expect(expressions(pose({ browTilt: 0.85 })).sad).toBeGreaterThan(0.6);
  });

  it("turns, nods and looks the way the drawn face does", () => {
    const [nod, sideways, roll] = turn(pose({ yaw: 10, pitch: 5, roll: 4 }), 1);
    expect(sideways).toBeGreaterThan(0);
    expect(nod).toBeGreaterThan(0);
    expect(roll).toBeLessThan(0);
    expect(gaze(pose({ gazeX: 1, gazeY: 1 }))).toEqual([0.25, -0.2]);
  });
});

type Bones = Partial<Record<VRMHumanBoneName | "crown" | "nose", Object3D>>;

/** A T-posed model as a file of `version` holds it (a 0.x one facing away),
 *  then turned to face the camera, as Desk shows it. */
const tPosed = (version: VRMMeta["metaVersion"]) => {
  const ahead = version === "0" ? -1 : 1;
  const root = new Object3D();
  const bones: Bones = {};
  const grow = (name: keyof Bones, parent: Object3D, [x, y, z]: Turn) => {
    const bone = new Object3D();
    bone.position.set(x, y, z);
    parent.add(bone);
    bones[name] = bone;
    return bone;
  };
  const hips = grow("hips", root, [0, 1, 0]);
  const chest = grow("chest", grow("spine", hips, [0, 0.1, 0]), [0, 0.15, 0]);
  const head = grow("head", grow("neck", chest, [0, 0.25, 0]), [0, 0.1, 0]);
  grow("crown", head, [0, 0.2, 0]);
  grow("nose", head, [0, 0.05, 0.1 * ahead]);
  for (const [side, x] of [["left", ahead], ["right", -ahead]] as const) {
    const upper = grow(`${side}UpperArm`, chest, [0.18 * x, 0.2, 0]);
    grow(`${side}Hand`, grow(`${side}LowerArm`, upper, [0.28 * x, 0, 0]), [0.25 * x, 0, 0]);
  }
  const humanoid = new VRMHumanoid(Object.fromEntries(Object.entries(bones).map(([name, node]) => [name, { node }])) as VRMHumanBones);
  if (version === "0") root.rotation.y = Math.PI;
  const at = (name: keyof Bones) => {
    humanoid.update();
    root.updateMatrixWorld(true);
    return bones[name]!.getWorldPosition(new Vector3());
  };
  return { humanoid, at, turned: facing(version) };
};

describe.each(["0", "1"] as const)("a VRM %s.x model's body", (version) => {
  it("stands at ease: arms down at its sides, a little forward and bent, clear of its body", () => {
    const model = tPosed(version);
    standAtEase(model.humanoid, model.turned);
    const arm = (side: "left" | "right", seen: (v: Vector3) => Vector3) => ({
      shoulder: seen(model.at(`${side}UpperArm`)),
      elbow: seen(model.at(`${side}LowerArm`)),
      hand: seen(model.at(`${side}Hand`)),
    });
    const left = arm("left", (v) => v);
    const right = arm("right", (v) => v.setX(-v.x));
    for (const { shoulder, elbow, hand } of [left, right]) {
      expect(shoulder.x).toBeGreaterThan(0);
      expect(elbow.y).toBeLessThan(shoulder.y - 0.24);
      expect(hand.y).toBeLessThan(elbow.y - 0.15);
      expect(elbow.x).toBeGreaterThan(shoulder.x);
      expect(hand.x).toBeGreaterThan(shoulder.x);
      expect(elbow.z).toBeGreaterThan(shoulder.z);
      expect(hand.z).toBeGreaterThan(elbow.z);
    }
    expect(right.hand.distanceTo(left.hand)).toBeCloseTo(0);
  });

  it("turns, nods and tilts its head the way the drawn face does", () => {
    const model = tPosed(version);
    const crown = model.at("crown");
    const nose = model.at("nose");
    const head = model.humanoid.getNormalizedBoneNode("head")!;
    head.rotation.set(...model.turned(turn(pose({ yaw: 20 }), 1)));
    expect(model.at("nose").x).toBeGreaterThan(nose.x + 0.02);
    head.rotation.set(...model.turned(turn(pose({ pitch: 20 }), 1)));
    expect(model.at("crown").z).toBeGreaterThan(crown.z + 0.05);
    head.rotation.set(...model.turned(turn(pose({ roll: 20 }), 1)));
    expect(model.at("crown").x).toBeGreaterThan(crown.x + 0.05);
  });
});

describe("a model's framing", () => {
  it.each([
    ["a grown-up", 1.45, 1.23],
    ["a child", 1.05, 0.9],
  ])("shows %s's head and the tops of its shoulders, and little more", (_, eyes, shoulders) => {
    const { height, distance } = headAndShoulders(eyes, shoulders, 20);
    const half = distance * Math.tan(Math.PI / 18);
    const span = eyes - shoulders;
    expect(height + half).toBeGreaterThan(eyes + 0.6 * span);
    expect(height - half).toBeLessThan(shoulders);
    expect(height - half).toBeGreaterThan(shoulders - 0.4 * span);
  });
});

describe("a model's terms", () => {
  it("say who made it, its licence and what it allows", () => {
    const one = { metaVersion: "1", name: "Atlas", authors: ["Someone"], licenseUrl: "https://vrm.dev/licenses/1.0/", allowRedistribution: false, commercialUsage: "personalNonProfit" } as VRM1Meta;
    expect(termsOf(one)).toBe("Atlas · by Someone · https://vrm.dev/licenses/1.0/ · may not be passed on · commercial use: personalNonProfit");
    const zero = { metaVersion: "0", title: "Old", author: "Someone", licenseName: "CC0" } as VRM0Meta;
    expect(termsOf(zero)).toBe("Old · by Someone · CC0");
  });
});
