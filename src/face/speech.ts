import type { Mouth } from "./api";

/** Mouths for a stretch of speech: the first heard at `at` (ms since the
 *  epoch), one every `step` ms. */
export interface Run {
  at: number;
  step: number;
  mouths: readonly Mouth[];
}

export const REST: Mouth = [0, 0, 0];

const end = (run: Run): number => run.at + run.step * run.mouths.length;

const playing = (run: Run, t: number): boolean => t >= run.at && t < end(run);

/** The runs still to be heard after `now`, with `run` added. */
export const withRun = (runs: readonly Run[], run: Run, now: number): Run[] => [...runs.filter((r) => end(r) > now), run];

const blend = (a: Mouth, b: Mouth, x: number): Mouth => [a[0] + (b[0] - a[0]) * x, a[1] + (b[1] - a[1]) * x, a[2] + (b[2] - a[2]) * x];

/** The mouth heard at `t`, eased from one frame to the next; at rest
 *  between runs. */
export const mouthAt = (runs: readonly Run[], t: number): Mouth => {
  const run = runs.find((r) => playing(r, t));
  if (!run) return REST;
  const x = (t - run.at) / run.step;
  const i = Math.floor(x);
  const here = run.mouths[i] ?? REST;
  return blend(here, run.mouths[i + 1] ?? here, x - i);
};

export const sounding = (runs: readonly Run[], t: number): boolean => runs.some((r) => playing(r, t));
