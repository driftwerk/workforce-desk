import { describe, expect, it } from "vitest";
import { draw, mouthPath } from "./draw";
import { still } from "./motion";

const points = (d: string): number[] => d.match(/-?\d+(\.\d+)?/g)!.map(Number);

/** The lips' gap at the middle: the lower curve's control below the upper's. */
const gap = (d: string): number => {
  const p = points(d);
  return p[7]! - p[3]!;
};
const width = (d: string): number => {
  const p = points(d);
  return p[4]! - p[0]!;
};

describe("drawing the face", () => {
  it("parts the lips as far as the mouth is open", () => {
    expect(gap(mouthPath(0, 0, 0))).toBeLessThan(6);
    expect(gap(mouthPath(1, 0, 0))).toBeGreaterThan(30);
  });

  it("spreads the lips for a wide mouth and draws them in for a round one", () => {
    expect(width(mouthPath(0.5, 1, 0))).toBeGreaterThan(width(mouthPath(0.5, 0, 0)));
    expect(width(mouthPath(0.5, -1, 0))).toBeLessThan(width(mouthPath(0.5, 0, 0)));
  });

  it("lifts the corners for a smile and drops them for a frown", () => {
    const corner = (smile: number) => points(mouthPath(0, 0, smile))[1]!;
    expect(corner(1)).toBeLessThan(corner(0));
    expect(corner(-1)).toBeGreaterThan(corner(0));
  });

  it("moves every part and hides the teeth at rest", () => {
    const d = draw(still(0).pose);
    expect(Object.values(d.moves).every((t) => !t.includes("NaN"))).toBe(true);
    expect(d.teeth).toBe("0");
  });

  it("all but closes the eyes when the lids are shut", () => {
    const shut = draw({ ...still(0).pose, lids: 1 });
    expect(shut.moves.eyeLeft).toContain("scale(1 0.1)");
  });
});
