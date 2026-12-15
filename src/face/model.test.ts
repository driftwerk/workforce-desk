import type { VRM0Meta, VRM1Meta } from "@pixiv/three-vrm";
import { describe, expect, it } from "vitest";
import { expressions, gaze, termsOf, turn } from "./model";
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

describe("a model's terms", () => {
  it("say who made it, its licence and what it allows", () => {
    const one = { metaVersion: "1", name: "Atlas", authors: ["Someone"], licenseUrl: "https://vrm.dev/licenses/1.0/", allowRedistribution: false, commercialUsage: "personalNonProfit" } as VRM1Meta;
    expect(termsOf(one)).toBe("Atlas · by Someone · https://vrm.dev/licenses/1.0/ · may not be passed on · commercial use: personalNonProfit");
    const zero = { metaVersion: "0", title: "Old", author: "Someone", licenseName: "CC0" } as VRM0Meta;
    expect(termsOf(zero)).toBe("Old · by Someone · CC0");
  });
});
