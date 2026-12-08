import type { VoiceSpec } from "../platform";

/** How fast an agent's replies are spoken, as a multiple of its voice's own
 *  pace: the slowest, the fastest and its own. */
export const SLOWEST = 0.5;
export const FASTEST = 1.5;
export const NORMAL = 1;

/** Speeds are kept on a grid of this many steps to 1×: the slider's. */
const PER_ONE = 20;
export const GRID = 1 / PER_ONE;

/** What an agent asked to speak slower or faster moves by. */
const STEP = 0.15;

/** The speeds offered beside the slider. */
export const PRESETS: readonly number[] = [0.5, 0.75, NORMAL, 1.25, 1.5];

export type Step = "slower" | "faster";

/** `n` as a speed: on the grid, from SLOWEST to FASTEST; anything that
 *  isn't a number is the voice's own pace. */
export const asSpeed = (n: unknown): number =>
  typeof n === "number" && Number.isFinite(n) ? Math.min(FASTEST, Math.max(SLOWEST, Math.round(n * PER_ONE) / PER_ONE)) : NORMAL;

/** A step slower or faster than `from`. */
export const stepped = (from: number, step: Step): number => asSpeed(from + (step === "slower" ? -STEP : STEP));

/** Speeds as a file keeps them, read: each agent's on the grid, and none at
 *  the voice's own pace. */
export const knownSpeeds = (saved: Readonly<Record<string, unknown>> | undefined): Record<string, number> =>
  Object.fromEntries(
    Object.entries(saved ?? {})
      .map(([agent, speed]) => [agent, asSpeed(speed)] as const)
      .filter(([, speed]) => speed !== NORMAL),
  );

/** `speeds` with agent `key` at `speed`: none kept at the voice's own pace. */
export const withSpeed = (speeds: Readonly<Record<string, number>>, key: string, speed: number): Record<string, number> => {
  const { [key]: _was, ...others } = speeds;
  const now = asSpeed(speed);
  return now === NORMAL ? others : { ...others, [key]: now };
};

/** `spec` spoken at `speed`; at the voice's own pace, with none. */
export const atSpeed = (spec: VoiceSpec, speed: number): VoiceSpec => {
  const { speed: _was, ...voice } = spec;
  const now = asSpeed(speed);
  return now === NORMAL ? voice : { ...voice, speed: now };
};

/** "0.75×". */
export const speedLabel = (speed: number): string => `${asSpeed(speed)}×`;
