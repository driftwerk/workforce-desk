import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { computer } from "../dev/data";
import { SharedHub } from "../dev/hub";
import { StubNative } from "../dev/native";

let native: StubNative;
let page: typeof import("./native");

const unmutes = (at: number) => ({ at, what: "mute", on: false });
const holds = (at: number, on: boolean, drops = false) => ({ at, what: "hold", on, drops });
const heard = () => native.talkHears.map((asks) => asks.map((a) => a.at));
const passes = (ms: number) => vi.advanceTimersByTimeAsync(ms);
/** What it is asked for from now on is only answered, or refused, by hand. */
const answersByHand = () => {
  const calls: { cmd: string; end?: number; at: number[]; answers: () => void; fails: (e: unknown) => void }[] = [];
  const invoke = (cmd: string, { asks = [], at: end }: { asks?: { at: number }[]; at?: number }) =>
    new Promise<void>((answers, fails) => calls.push({ cmd, end, at: asks.map((a) => a.at), answers, fails }));
  Object.assign(native, { invoke });
  return calls;
};
const starts = () => page.startTalk("mac", "desk", [], "held");

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  native = new StubNative().install();
  native.add(computer("mac"), new SharedHub({}).as("sam"));
  page = await import("./native");
  await page.followTalk(() => undefined);
  await starts();
  await passes(0);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("asks again, with what is asked for next, for all that wasn’t answered", async () => {
  await Promise.all([page.muteTalk(false), page.holdToTalk(true, false)]);
  expect(native.talkHears).toEqual([[unmutes(1)], [unmutes(1), holds(2, true)]]);
  native.losesAsks = 2;
  void page.holdToTalk(false, true);
  void page.holdToTalk(true, false);
  await page.holdToTalk(false, false);
  expect(native.talkHears.at(-1)).toEqual([holds(3, false, true), holds(4, true), holds(5, false)]);
  await passes(0);
  expect(vi.getTimerCount()).toBe(0);
});

it.each([
  [1, 500],
  [2, 1_500],
])("asks again by itself when letting go is lost %i times, until that is answered", async (lost, after) => {
  await page.holdToTalk(true, false);
  native.losesAsks = lost;
  void page.holdToTalk(false, false);
  await passes(after - 1);
  expect(heard()).toEqual([[1]]);
  await passes(1);
  expect(native.talkHears.at(-1)).toEqual([holds(2, false)]);
  await passes(1);
  expect(vi.getTimerCount()).toBe(0);
  await passes(10_000);
  expect(heard()).toEqual([[1], [2]]);
});

it("asks again when it can’t tell whether it was heard, and not once it was refused", async () => {
  const calls = answersByHand();
  const letsGo = expect(page.holdToTalk(false, false)).rejects.toBe("No conversation is going on.");
  calls[0]!.fails(new TypeError("Load failed"));
  await passes(500);
  expect(calls).toHaveLength(2);
  calls[1]!.fails("No conversation is going on.");
  await letsGo;
  expect(vi.getTimerCount()).toBe(0);
});

it.each(["answered", "refused"])("asks again for what came after what was %s", async (how) => {
  const calls = answersByHand();
  const presses = page.holdToTalk(true, false).catch((e: unknown) => e);
  let isLetGo = false;
  void page.holdToTalk(false, false).then(() => (isLetGo = true));
  if (how === "answered") calls[0]!.answers();
  else calls[0]!.fails("No.");
  expect(await presses).toBe(how === "answered" ? undefined : "No.");
  await passes(500);
  expect(calls.map((c) => c.at)).toEqual([[1], [1, 2], [2]]);
  expect(isLetGo).toBe(false);
  calls[2]!.answers();
  await passes(0);
  expect(isLetGo).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

it("settles what was asked once a repeat is answered, it is over, or the next begins", async () => {
  native.losesAsks = 1;
  const letsGo = page.holdToTalk(false, false);
  await passes(500);
  await letsGo;
  native.losesAsks = 2;
  const mutes = page.muteTalk(true);
  native.talks({ phase: "ended", why: "asked" });
  await passes(1);
  await mutes;
  const unmutes = page.muteTalk(false);
  await starts();
  await unmutes;
});

it("ends with all that wasn’t answered, or it could come too late", async () => {
  await page.holdToTalk(true, false);
  native.losesAsks = 9;
  void page.holdToTalk(false, true);
  await page.endTalk();
  expect(native.talkEndsWith).toEqual([holds(2, false, true)]);
  await passes(0);
  expect(vi.getTimerCount()).toBe(0);
  native.losesAsks = 0;
  await starts();
  await page.endTalk();
  expect(native.talkEndsWith).toEqual([]);
});

it("ends again by itself until that is answered, with what is asked for meanwhile", async () => {
  const calls = answersByHand();
  const said = () => calls.map((c) => [c.cmd, c.end, c.at]);
  let isEnded = false;
  void page.endTalk().then(() => (isEnded = true));
  await passes(499);
  expect(said()).toEqual([["talk_end", 1, []]]);
  calls[0]!.fails(new TypeError("Load failed"));
  await passes(1);
  void page.holdToTalk(false, true);
  await passes(500);
  expect(said().slice(1)).toEqual([
    ["talk_end", 1, []],
    ["talk_end", 1, [2]],
    ["talk_end", 1, [2]],
  ]);
  expect(isEnded).toBe(false);
  await passes(1_000);
  expect(calls).toHaveLength(5);
  calls[4]!.answers();
  await passes(0);
  expect(isEnded).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

it("ends no more once it is shown to be over, and says what came before the next begins", async () => {
  const calls = answersByHand();
  const ends = page.endTalk();
  native.talks({ phase: "ended", why: "asked" });
  await passes(0);
  await ends;
  await passes(5_000);
  expect(calls).toHaveLength(1);
  void starts();
  void page.endTalk();
  expect(calls.slice(1).map((c) => [c.cmd, c.end])).toEqual([
    ["talk_start", 1],
    ["talk_end", 2],
  ]);
});

it("asks no more once the conversation is over, nor of the next one", async () => {
  native.losesAsks = 9;
  void page.holdToTalk(false, false);
  await passes(500);
  native.talks({ phase: "ended", why: "asked" });
  await passes(0);
  expect(vi.getTimerCount()).toBe(0);
  void page.muteTalk(true);
  await starts();
  await passes(0);
  expect(vi.getTimerCount()).toBe(0);
  native.losesAsks = 0;
  await page.muteTalk(false);
  expect(native.talkHears).toEqual([[unmutes(3)]]);
});
