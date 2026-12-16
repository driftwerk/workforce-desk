import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Senses } from "./motion";
import { useMotion } from "./useMotion";

let frames: FrameRequestCallback[] = [];
const nextFrames = (n: number, ms: number) => {
  for (let i = 0; i < n; i++) {
    act(() => {
      vi.advanceTimersByTime(ms);
      const due = frames;
      frames = [];
      due.forEach((f) => f(Date.now()));
    });
  }
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(1_000_000);
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (f: FrameRequestCallback) => frames.push(f));
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const senses =
  (engaged: boolean) =>
  (now: number): Senses => ({ now, mouth: [0, 0, 0], speaking: false, hearing: false, level: 0, engaged, mood: "neutral", hushedAt: null });

const moved = (engaged: boolean): number[] => {
  const steps: number[] = [];
  function Face() {
    useMotion(senses(engaged), (_, dt) => steps.push(dt));
    return null;
  }
  render(<Face />);
  return steps;
};

it("moves every frame in a conversation, and a few times a second while idle", () => {
  const talking = moved(true);
  nextFrames(30, 16);
  expect(talking).toHaveLength(30);
  cleanup();
  frames = [];
  const idle = moved(false);
  nextFrames(30, 16);
  expect(idle).toHaveLength(7);
  expect(idle.every((dt) => dt === 64)).toBe(true);
});

it("takes a long gap, as after a hidden window, as one short step", () => {
  const steps = moved(true);
  nextFrames(1, 16);
  nextFrames(1, 60_000);
  expect(steps).toEqual([16, 100]);
});
