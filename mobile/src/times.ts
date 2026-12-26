import type { TalkTimes, VoiceMaker } from "./native";

/** The parts of a wait for an answer, in the order they come. */
export type Part = "finishing" | "sending" | "agent" | "voice";

export interface Waited {
  on: string;
  /** From the person's last word to Desk's first sound, in ms. */
  whole: number;
  /** What each part took of it, as far as is known. */
  parts: Partial<Record<Part, number>>;
  /** Who made the first sentence, and in how many ms. */
  made: { by: VoiceMaker; in: number } | null;
}

/** What `times` say of a wait; none where no answer was heard. A step nobody
 *  told of counts to the one after it. */
export const waitedIn = ({ on, words, decided, judged, sent, kept, firstWords, firstSentence, firstSound, voice, made }: TalkTimes): Waited | null => {
  if (firstSound === null) return null;
  const steps: [Part, number | null][] = [
    ["finishing", Math.max(words, decided, judged ?? 0)],
    ["sending", kept ?? sent],
    ["agent", firstSentence ?? firstWords],
    ["voice", firstSound],
  ];
  const known = steps.filter((step): step is [Part, number] => step[1] !== null);
  const parts = known.map(([part, at], i) => [part, Math.max(0, at - (known[i - 1]?.[1] ?? 0))] as const);
  return { on, whole: firstSound, parts: Object.fromEntries(parts), made: voice && made !== null ? { by: voice, in: made } : null };
};

const middle = (all: readonly number[]): number => {
  const sorted = [...all].sort((a, b) => a - b);
  const at = sorted.length / 2;
  return Number.isInteger(at) ? (sorted[at - 1]! + sorted[at]!) / 2 : sorted[Math.floor(at)]!;
};

const PARTS: readonly Part[] = ["finishing", "sending", "agent", "voice"];

/** What is usual of `waits`: as many are shorter as are longer. */
export const usual = (waits: readonly Waited[]): Pick<Waited, "whole" | "parts"> => ({
  whole: middle(waits.map((w) => w.whole)),
  parts: Object.fromEntries(
    PARTS.flatMap((part) => {
      const known = waits.flatMap((w) => w.parts[part] ?? []);
      return known.length > 0 ? [[part, middle(known)] as const] : [];
    }),
  ),
});

/** How long each voice usually takes to make a first sentence, the quickest
 *  first. */
export const usualMakers = (waits: readonly Waited[]): { by: VoiceMaker; in: number }[] => {
  const made = waits.flatMap((w) => w.made ?? []);
  return [...new Set(made.map((m) => m.by))]
    .map((by) => ({ by, in: middle(made.filter((m) => m.by === by).map((m) => m.in)) }))
    .sort((a, b) => a.in - b.in);
};

export const MAKER_WORDS: Record<VoiceMaker, string> = {
  kokoro: "The built-in voice",
  fish_audio: "Fish Audio",
  elevenlabs: "ElevenLabs",
  openai: "OpenAI",
};

export const PART_WORDS: Record<Part, string> = {
  finishing: "Making out what you said",
  sending: "Getting it to the agent",
  agent: "The agent’s answer",
  voice: "Turning it into speech",
};

export const seconds = (ms: number): string => `${(ms / 1_000).toFixed(1)}\u00a0s`;
