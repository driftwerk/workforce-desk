/** How loud some microphone samples are (their RMS), as voice measures it
 *  for the face. */
export const loudness = (samples: Float32Array): number =>
  samples.length ? Math.sqrt(samples.reduce((sum, x) => sum + x * x, 0) / samples.length) : 0;

/** Whether the person is taken to be speaking, and since when the level
 *  has been saying otherwise. */
export interface Gate {
  speaking: boolean;
  since: number | null;
}

export const QUIET: Gate = { speaking: false, since: null };

/** Above the threshold this long, the person is speaking. */
export const START_MS = 80;
/** Under `HUSH_SHARE` of it this long, they have stopped. */
export const HANG_MS = 600;
export const HUSH_SHARE = 0.6;

/** The gate after a `level` heard at `now`: a stand-in for voice's speech
 *  detection, from loudness alone. */
export const gate = (g: Gate, level: number, threshold: number, now: number): Gate => {
  const turning = g.speaking ? level < threshold * HUSH_SHARE : level > threshold;
  if (!turning) return g.since === null ? g : { ...g, since: null };
  const since = g.since ?? now;
  return now - since >= (g.speaking ? HANG_MS : START_MS) ? { speaking: !g.speaking, since: null } : { ...g, since };
};
