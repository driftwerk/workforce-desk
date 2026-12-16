import { describe, expect, it } from "vitest";
import { mouthAt, REST, sounding, withRun, type Run } from "./speech";

const run: Run = {
  at: 1000,
  step: 20,
  mouths: [
    [0.2, 0, 0],
    [0.6, 1, 0],
    [1, -1, 0.5],
  ],
};

describe("the speech the face says", () => {
  it("is at rest before a run, between its frames eased, and at rest after", () => {
    expect(mouthAt([run], 999)).toEqual(REST);
    expect(mouthAt([run], 1000)).toEqual([0.2, 0, 0]);
    const half = mouthAt([run], 1010);
    expect(half[0]).toBeCloseTo(0.4);
    expect(half[1]).toBeCloseTo(0.5);
    expect(mouthAt([run], 1045)).toEqual([1, -1, 0.5]);
    expect(mouthAt([run], 1060)).toEqual(REST);
  });

  it("knows when it is being heard", () => {
    expect(sounding([run], 999)).toBe(false);
    expect(sounding([run], 1030)).toBe(true);
    expect(sounding([run], 1060)).toBe(false);
  });

  it("keeps only what's still to be heard as runs come in", () => {
    const next: Run = { ...run, at: 1060 };
    expect(withRun([run], next, 1000)).toEqual([run, next]);
    expect(withRun([run], next, 1060)).toEqual([next]);
  });

  it("finds whichever run is being heard among several", () => {
    const later: Run = { at: 2000, step: 20, mouths: [[0.9, 0, 0]] };
    expect(mouthAt([run, later], 2005)).toEqual([0.9, 0, 0]);
  });
});
