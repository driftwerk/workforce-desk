import type { Mouth } from "../api";

/** The mouths Desk's lips make for some speech: one every `step` ms. */
export interface Lips {
  step: number;
  mouths: Mouth[];
}

/** A voice the computer can read text in. */
export interface Speaker {
  name: string;
  locale: string;
}

const mono = (audio: AudioBuffer): Float32Array<ArrayBuffer> => {
  const out = new Float32Array(audio.length);
  for (let c = 0; c < audio.numberOfChannels; c++) audio.getChannelData(c).forEach((x, i) => (out[i] = (out[i] ?? 0) + x / audio.numberOfChannels));
  return out;
};

const failed = async (r: Response): Promise<never> => {
  throw new Error((await r.text()) || `${r.status} ${r.statusText}`);
};

/** The mouths for `audio`, from Desk's own lips (run by the playground's
 *  server). */
export const lipsFor = async (audio: AudioBuffer): Promise<Lips> => {
  const r = await fetch(`/face/lips?rate=${audio.sampleRate}`, { method: "POST", body: mono(audio) });
  return r.ok ? ((await r.json()) as Lips) : failed(r);
};

/** `text` read aloud by the computer's own voice `speaker` (its default if
 *  empty). */
export const said = async (ctx: AudioContext, text: string, speaker: string): Promise<AudioBuffer> => {
  const r = await fetch("/face/say", { method: "POST", body: JSON.stringify({ text, voice: speaker }) });
  return r.ok ? ctx.decodeAudioData(await r.arrayBuffer()) : failed(r);
};

/** The computer's English voices, or null where it can't read text aloud. */
export const speakers = async (): Promise<Speaker[] | null> => {
  const r = await fetch("/face/voices");
  return r.ok ? ((await r.json()) as Speaker[]) : null;
};

/** When speech started `delay` s from now, through an output `latency` s
 *  behind, is heard (ms since the epoch), moved by `nudge` ms. */
export const heardAt = (now: number, delay: number, latency: number, nudge: number): number => now + (delay + latency) * 1000 + nudge;

/** `mouths` opened `gain` times as far, never past fully open. */
export const louder = (mouths: readonly Mouth[], gain: number): Mouth[] => mouths.map(([open, wide, bite]) => [Math.min(open * gain, 1), wide, bite]);
