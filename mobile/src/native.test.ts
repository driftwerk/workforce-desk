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
  await passes(0);
  expect(vi.getTimerCount()).toBe(0);
  await passes(10_000);
  expect(heard()).toEqual([[1], [2]]);
});

it("asks again when it can’t tell whether it was heard, and not once it was refused", async () => {
  const { invoke } = native as unknown as { invoke: () => Promise<unknown> };
  let calls = 0;
  const fails = (e: unknown) => () => {
    calls++;
    return Promise.reject(e);
  };
  Object.assign(native, { invoke: fails(new TypeError("Load failed")) });
  await expect(page.holdToTalk(false, false)).rejects.toThrow("Load failed");
  await passes(500);
  expect(calls).toBe(2);
  Object.assign(native, { invoke: fails("No conversation is going on.") });
  await passes(1_000);
  expect(calls).toBe(3);
  expect(vi.getTimerCount()).toBe(0);
  Object.assign(native, { invoke });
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
