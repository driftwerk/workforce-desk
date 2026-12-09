import type { AudioDevice, RoomVerdict } from "./api";

/** The room is loud at or above this level (dB below full scale of its
 *  median 25 ms stretch): a quiet room sits near -60, an office near -40. */
export const LOUD_ROOM_DB = -45;

/** A way to make Only my voice work in a room it didn't pass in. */
export interface Suggestion {
  text: string;
  /** What a button next to it does: turn on "Push to talk only". */
  action?: "push-to-talk";
}

const BUILT_IN = /built-?in|macbook|internal|laptop|imac|studio display/i;

const over = (c: { errors: number; trials: number }): boolean =>
  c.trials > 0 && c.errors / c.trials > 0.01;

/** What would help after a failed Test my room, from what it measured:
 *  `device` is the microphone tested, `inputs` every one connected, and
 *  `pushToTalk` whether "Push to talk only" is on already. Nothing when it
 *  passed, or when too few stretches were heard to say anything. */
export const suggest = (
  v: RoomVerdict,
  device: string | null,
  inputs: AudioDevice[],
  pushToTalk: boolean,
): Suggestion[] => {
  if (v.passed) return [];
  const loud = v.roomLevel !== null && v.roomLevel >= LOUD_ROOM_DB;
  const out: Suggestion[] = [];
  if (over(v.missed)) {
    if (loud)
      out.push({
        text: "Your room is loud. A headset, or sitting closer to the microphone, would help Desk hear you.",
      });
    else
      out.push({
        text: "Desk missed you. Try sitting closer to the microphone, then test again.",
      });
  }
  if (over(v.accepted) && !pushToTalk)
    out.push({
      text: "Desk answered other people. Push to talk avoids that: it hears only while you hold the keys.",
      action: "push-to-talk",
    });
  if (loud && device && BUILT_IN.test(device)) {
    const headset = inputs.find((d) => d.name !== device && !BUILT_IN.test(d.name));
    out.push({
      text: headset
        ? `This is the built-in microphone in a loud room. Choose ${headset.name} as the microphone, then test again.`
        : "This is the built-in microphone in a loud room. A headset would hear you much more clearly.",
    });
  }
  return out;
};
