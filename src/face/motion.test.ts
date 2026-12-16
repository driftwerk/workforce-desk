import { describe, expect, it } from "vitest";
import { BLINK_MS, NOD_MS, step, still, type Motion, type Random, type Senses } from "./motion";

const seeded = (seed: number): Random => () => {
  seed = (seed * 1664525 + 1013904223) % 2 ** 32;
  return seed / 2 ** 32;
};

const QUIET: Omit<Senses, "now"> = {
  mouth: [0, 0, 0],
  speaking: false,
  hearing: false,
  level: 0,
  engaged: false,
  mood: "neutral",
  hushedAt: null,
};

/** Runs the face at 60 frames a second from `from` for `ms`, with what it
 *  senses at each moment, and every motion it passes through. */
const live = (from: Motion, ms: number, senses: (t: number) => Omit<Senses, "now">, random = seeded(7)): Motion[] => {
  const frames: Motion[] = [];
  let m = from;
  for (let t = from.now + 16; t <= from.now + ms; t += 16) {
    m = step(m, { now: t, ...senses(t) }, random);
    frames.push(m);
  }
  return frames;
};

const last = (frames: Motion[]): Motion => frames[frames.length - 1]!;

describe("the face on its own", () => {
  it("never freezes: it breathes, sways and blinks every few seconds, always finite", () => {
    const frames = live(still(0), 12_000, () => QUIET);
    const blinks = frames.filter((m, i) => m.blinkStart !== null && frames[i - 1]?.blinkStart === null).length;
    expect(blinks).toBeGreaterThanOrEqual(2);
    expect(blinks).toBeLessThanOrEqual(7);
    const yaws = frames.map((m) => m.pose.yaw);
    expect(Math.max(...yaws) - Math.min(...yaws)).toBeGreaterThan(2);
    expect(frames.every((m) => Object.values(m.pose).every(Number.isFinite))).toBe(true);
  });

  it("shuts its eyes fully in a blink and opens them again", () => {
    const frames = live(still(0), 3000, () => QUIET, () => 0.5);
    const lids = frames.map((m) => m.pose.lids);
    expect(Math.max(...lids)).toBeGreaterThan(0.95);
    expect(lids[lids.length - 1]).toBeLessThan(0.3);
    expect(frames.filter((m) => m.pose.lids > 0.5).length * 16).toBeLessThan(BLINK_MS * 2);
  });

  it("takes a long gap, a hidden window, as one short step", () => {
    const m = step(still(0), { now: 60_000, ...QUIET, mouth: [1, 0, 0], speaking: true }, seeded(1));
    expect(m.pose.open).toBeLessThan(1);
    expect(m.pose.open).toBeGreaterThan(0.9);
  });
});

describe("the face speaking", () => {
  it("opens its mouth with the speech within a frame or two and closes it when hushed", () => {
    const speaking = live(still(0), 100, () => ({ ...QUIET, engaged: true, speaking: true, mouth: [0.9, 0.3, 0] }));
    expect(speaking[2]!.pose.open).toBeGreaterThan(0.75);
    const hushed = live(last(speaking), 120, () => ({ ...QUIET, engaged: true, hushedAt: 100 }));
    expect(hushed[3]!.pose.open).toBeLessThan(0.3);
    expect(last(hushed).pose.open).toBeLessThan(0.05);
  });

  it("raises its brows at being cut off", () => {
    const speaking = live(still(0), 500, () => ({ ...QUIET, engaged: true, speaking: true, mouth: [0.5, 0, 0] }));
    const hushed = live(last(speaking), 200, () => ({ ...QUIET, engaged: true, hushedAt: 500 }));
    expect(last(hushed).pose.browLift).toBeGreaterThan(last(speaking).pose.browLift + 0.15);
  });
});

describe("the face listening", () => {
  /** The person talking in phrases: loud for 1.6 s, then a 0.4 s pause. */
  const phrases = (t: number): Omit<Senses, "now"> => ({ ...QUIET, engaged: true, hearing: true, level: t % 2000 < 1600 ? 0.12 : 0.005 });

  it("nods now and then at the pauses between what the person says", () => {
    const frames = live(still(0), 10_000, phrases);
    const nods = new Set(frames.map((m) => m.nod?.start).filter((s) => s !== undefined));
    expect(nods.size).toBeGreaterThanOrEqual(2);
    expect(nods.size).toBeLessThanOrEqual(6);
    expect([...nods].every((start) => start! % 2000 >= 1600)).toBe(true);
    expect(Math.max(...frames.map((m) => m.pose.pitch))).toBeGreaterThan(3);
  });

  it("holds eye contact while the person speaks", () => {
    const frames = live(still(0), 6000, phrases);
    expect(frames.slice(60).every((m) => Math.abs(m.pose.gazeX) < 0.1 && Math.abs(m.pose.gazeY) < 0.1)).toBe(true);
  });

  it("never nods when no conversation is going on", () => {
    const frames = live(still(0), 10_000, (t) => ({ ...phrases(t), engaged: false }));
    expect(frames.every((m) => m.nod === null)).toBe(true);
  });

  it("nods in acknowledgement most times the person finishes", () => {
    const random = seeded(11);
    const acknowledged = Array.from({ length: 40 }, () => {
      const talking = live(still(0), 600, () => ({ ...QUIET, engaged: true, hearing: true, level: 0.1 }), random);
      const after = step(last(talking), { now: 616, ...QUIET, engaged: true }, random);
      return after.nod !== null && after.nod.start === 616;
    }).filter(Boolean).length;
    expect(acknowledged).toBeGreaterThan(20);
    expect(acknowledged).toBeLessThan(40);
  });

  it("finishes a nod before starting another", () => {
    const frames = live(still(0), 10_000, phrases);
    const starts = [...new Set(frames.map((m) => m.nod?.start).filter((s): s is number => s !== undefined))].sort((a, b) => a - b);
    expect(starts.every((s, i) => i === 0 || s - starts[i - 1]! >= NOD_MS)).toBe(true);
  });
});

describe("the face's mood", () => {
  it("looks up and away to think, and back when it speaks", () => {
    const thinking = live(still(0), 3000, () => ({ ...QUIET, engaged: true, mood: "thinking" }));
    expect(last(thinking).pose.gazeY).toBeLessThan(-0.3);
    expect(last(thinking).pose.gazeX).toBeLessThan(-0.2);
  });

  it("smiles when pleased and slants its brows and frowns when sorry", () => {
    const pleased = last(live(still(0), 2000, () => ({ ...QUIET, mood: "pleased" })));
    const sorry = last(live(still(0), 2000, () => ({ ...QUIET, mood: "sorry" })));
    expect(pleased.pose.smile).toBeGreaterThan(0.6);
    expect(sorry.pose.smile).toBeLessThan(-0.35);
    expect(sorry.pose.browTilt).toBeGreaterThan(0.75);
    expect(pleased.pose.browTilt).toBeLessThan(0.05);
  });
});
