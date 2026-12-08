import { describe, expect, it } from "vitest";
import { asSpeed, atSpeed, FASTEST, knownSpeeds, NORMAL, SLOWEST, speedLabel, stepped, withSpeed } from "./speed";

describe("an agent's speed", () => {
  it("is kept on the slider's grid, from the slowest to the fastest", () => {
    expect(asSpeed(0.75)).toBe(0.75);
    expect(asSpeed(0.83)).toBe(0.85);
    expect(asSpeed(0.2)).toBe(SLOWEST);
    expect(asSpeed(9)).toBe(FASTEST);
    for (const unreadable of [Number.NaN, Infinity, "0.8", null, undefined]) expect(asSpeed(unreadable)).toBe(NORMAL);
  });

  it("steps slower and faster, and no further than either end", () => {
    expect(stepped(NORMAL, "slower")).toBe(0.85);
    expect(stepped(0.85, "slower")).toBe(0.7);
    expect(stepped(0.55, "slower")).toBe(SLOWEST);
    expect(stepped(NORMAL, "faster")).toBe(1.15);
    expect(stepped(1.45, "faster")).toBe(FASTEST);
  });

  it("is read from a file as kept, none at the voice's own pace", () => {
    expect(knownSpeeds({ "local/sarah": 0.7, "local/atlas": 1, "dw/allan": 7, "x/y": "fast" })).toEqual({ "local/sarah": 0.7, "dw/allan": FASTEST });
    expect(knownSpeeds(undefined)).toEqual({});
  });

  it("is set for one agent, and dropped at the voice's own pace", () => {
    const speeds = { "local/sarah": 0.7, "local/atlas": 1.25 };
    expect(withSpeed(speeds, "local/sarah", 0.5)).toEqual({ "local/sarah": 0.5, "local/atlas": 1.25 });
    expect(withSpeed(speeds, "local/sarah", NORMAL)).toEqual({ "local/atlas": 1.25 });
    expect(withSpeed({}, "dw/allan", 0.77)).toEqual({ "dw/allan": 0.75 });
  });

  it("goes with the voice it's spoken in, and not at the voice's own pace", () => {
    const fish = { provider: "fish_audio", voice: "802e" };
    expect(atSpeed(fish, 0.8)).toEqual({ ...fish, speed: 0.8 });
    expect(atSpeed({ ...fish, speed: 0.6 }, NORMAL)).toEqual(fish);
    expect(speedLabel(0.75)).toBe("0.75×");
    expect(speedLabel(NORMAL)).toBe("1×");
  });
});
