import { expect, it } from "vitest";
import type { TalkTimes, VoiceMaker } from "./native";
import { seconds, usual, usualMakers, waitedIn } from "./times";

const times = (change: Partial<TalkTimes> = {}): TalkTimes => ({
  on: "2026-01-05",
  words: 700,
  decided: 600,
  judged: null,
  sent: 710,
  kept: 900,
  firstWords: 1_500,
  firstSentence: 1_800,
  firstSound: 2_100,
  voice: "kokoro",
  made: 250,
  tried: null,
  triedFor: null,
  isInterrupted: false,
  ...change,
});

it("says how long they waited, and what for", () => {
  expect(waitedIn(times())).toEqual({ on: "2026-01-05", whole: 2_100, parts: { finishing: 700, sending: 200, agent: 900, voice: 300 }, made: { by: "kokoro", in: 250 }, tried: null });
});

it("counts a step nobody told of to the one after it", () => {
  expect(waitedIn(times({ sent: null, kept: null }))?.parts).toEqual({ finishing: 700, agent: 1_100, voice: 300 });
});

it("leaves out one whose answer was never heard", () => {
  expect(waitedIn(times({ firstSound: null }))).toBeNull();
});

it("goes by the middle, which one slow answer doesn’t move", () => {
  const waits = [2_000, 2_200, 9_000].map((firstSound) => waitedIn(times({ firstSound }))!);
  expect(usual(waits).whole).toBe(2_200);
  expect(usual(waits.slice(0, 2)).whole).toBe(2_100);
  expect(seconds(2_140)).toBe("2.1\u00a0s");
});

it("compares the voices by the middle of each, and leaves out times from before they were known", () => {
  const kept = [times({ made: 400 }), times(), times({ voice: "fish_audio", made: 900 }), times({ voice: null, made: null })];
  expect(usualMakers(kept.map((t) => waitedIn(t)!))).toEqual([
    { by: "kokoro", in: 325, failed: null },
    { by: "fish_audio", in: 900, failed: null },
  ]);
});

it("counts what a voice couldn’t make apart from what it made", () => {
  const failed = (tried: VoiceMaker, triedFor: number) => times({ made: 300, tried, triedFor });
  const kept = [failed("fish_audio", 5_000), failed("openai", 40), failed("fish_audio", 100), times({ voice: "fish_audio", made: 900 })];
  expect(usualMakers(kept.map((t) => waitedIn(t)!))).toEqual([
    { by: "kokoro", in: 300, failed: null },
    { by: "fish_audio", in: 900, failed: { times: 2, after: 2_550 } },
    { by: "openai", in: null, failed: { times: 1, after: 40 } },
  ]);
});

it("tells what this iPhone asked for itself from what its computer did", () => {
  const kept = [times({ voice: "fish_audio", made: 900, byPhone: false }), times({ voice: "fish_audio", made: 500, byPhone: true })];
  expect(usualMakers(kept.map((t) => waitedIn(t)!))).toEqual([
    { by: "fish_audio", byPhone: true, in: 500, failed: null },
    { by: "fish_audio", in: 900, failed: null },
  ]);
});
