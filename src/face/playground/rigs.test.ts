import { describe, expect, it } from "vitest";
import { still, type Pose } from "../motion";
import { live2dParameters, vrmExpressions, vrmGaze, vrmTurn } from "./rigs";

const rest = still(0).pose;
const pose = (p: Partial<Pose>): Pose => ({ ...rest, ...p });

describe("a model's face, from the face's pose", () => {
  it("rests with the mouth shut and the eyes open", () => {
    expect(vrmExpressions(rest)).toMatchObject({ aa: 0, ee: 0, ou: 0, blink: 0 });
    expect(live2dParameters(rest)).toMatchObject({ ParamMouthOpenY: 0, ParamEyeLOpen: 1, ParamEyeROpen: 1 });
  });

  it("says a spread vowel with ee, a rounded one with ou, an open one with aa", () => {
    expect(vrmExpressions(pose({ open: 0.8, wide: 1 }))).toMatchObject({ ee: 0.8, ou: 0 });
    expect(vrmExpressions(pose({ open: 0.8, wide: -1 }))).toMatchObject({ ee: 0, ou: 0.8 });
    expect(vrmExpressions(pose({ open: 0.8, wide: 0 })).aa).toBeCloseTo(0.8);
  });

  it("blinks with the lids, and shows mood without shutting the eyes for a smile", () => {
    expect(vrmExpressions(pose({ lids: 1 })).blink).toBe(1);
    expect(live2dParameters(pose({ lids: 1 })).ParamEyeLOpen).toBe(0);
    expect(vrmExpressions(pose({ smile: 0.7 })).happy).toBeLessThanOrEqual(0.35);
    expect(vrmExpressions(pose({ browTilt: 0.85 })).sad).toBeGreaterThan(0.6);
  });

  it("turns, nods and looks the way the drawn face does", () => {
    const [nod, turn, roll] = vrmTurn(pose({ yaw: 10, pitch: 5, roll: 4 }), 1);
    expect(turn).toBeGreaterThan(0);
    expect(nod).toBeGreaterThan(0);
    expect(roll).toBeLessThan(0);
    expect(vrmGaze(pose({ gazeX: 1, gazeY: 1 }))).toEqual([0.25, -0.2]);
    expect(live2dParameters(pose({ pitch: 5, gazeY: 1 }))).toMatchObject({ ParamAngleY: -15, ParamEyeBallY: -1 });
  });
});
