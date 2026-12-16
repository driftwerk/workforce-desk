import { describe, expect, it } from "vitest";
import { heardAt, louder } from "./voice";

describe("the playground's voice", () => {
  it("places speech where it is heard: after the start's delay, the output's latency and the nudge", () => {
    expect(heardAt(1000, 0.05, 0.02, 0)).toBeCloseTo(1070);
    expect(heardAt(1000, 0.05, 0.02, -30)).toBeCloseTo(1040);
  });

  it("opens the mouth further, never past fully open, and leaves its shape", () => {
    expect(
      louder(
        [
          [0.4, -0.5, 0.2],
          [0.8, 0.5, 0],
        ],
        2,
      ),
    ).toEqual([
      [0.8, -0.5, 0.2],
      [1, 0.5, 0],
    ]);
  });
});
