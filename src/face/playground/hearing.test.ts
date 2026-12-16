import { describe, expect, it } from "vitest";
import { gate, HANG_MS, loudness, QUIET, START_MS, type Gate } from "./hearing";

const through = (levels: number[], from: Gate = QUIET, every = 20): Gate[] => {
  const out: Gate[] = [];
  levels.reduce((g, level, i) => {
    const next = gate(g, level, 0.02, i * every);
    out.push(next);
    return next;
  }, from);
  return out;
};

describe("the playground's ear", () => {
  it("measures loudness as RMS, silence as nothing", () => {
    expect(loudness(new Float32Array([0.5, -0.5, 0.5, -0.5]))).toBeCloseTo(0.5);
    expect(loudness(new Float32Array())).toBe(0);
  });

  it("takes speech only once it has lasted, so a click is not speech", () => {
    expect(through([0.1, 0, 0, 0]).some((g) => g.speaking)).toBe(false);
    const steps = START_MS / 20 + 1;
    expect(through(Array(steps).fill(0.1)).at(-1)?.speaking).toBe(true);
  });

  it("holds through a short pause and lets go after a long one", () => {
    const talking: Gate = { speaking: true, since: null };
    const pause = Array(HANG_MS / 20 - 2).fill(0.005);
    expect(through([...pause, 0.1, ...pause], talking).every((g) => g.speaking)).toBe(true);
    expect(through(Array(HANG_MS / 20 + 1).fill(0.005), talking).at(-1)?.speaking).toBe(false);
  });

  it("keeps hearing speech that falls a little below the threshold", () => {
    const talking: Gate = { speaking: true, since: null };
    expect(through(Array(60).fill(0.015), talking).every((g) => g.speaking)).toBe(true);
  });
});
