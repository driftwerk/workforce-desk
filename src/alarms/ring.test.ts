import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Ringing } from "./alarm";

vi.mock("../restore/boot", () => ({ deskState: { get: () => undefined, set: () => undefined, remove: () => undefined } }));

const { ringing } = await import("./alarm");
const { clipOf, conduct, PAUSE_MS, sound } = await import("./ring");
const { dismiss, raise, resetAlarms } = await import("./store");

const NOW = 1_000_000;
const RING_MS = 2_000;

const alarm = (id: string, over: Partial<Ringing> = {}): Ringing => ({
  ...ringing({}, { id, kind: "reminder", agent: "Ada", agentKey: "dw/ada", text: "stretch", alarm: { name: id } }, Date.now())!,
  ...over,
});

const recorder = () => {
  const played: string[] = [];
  const player = { play: vi.fn(async (r: Ringing) => (played.push(r.id), RING_MS)), stop: vi.fn(async () => undefined) };
  return { played, player };
};

/** Lets the timers run on by `ms`, and what they started settle. */
const pass = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
};

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  resetAlarms();
});

afterEach(() => vi.useRealTimers());

describe("one ring", () => {
  const voice = { provider: "kokoro", voice: "af_heart" };
  it("plays the tone, the words, or the tone then the words", () => {
    const r = alarm("a", { say: "Stretch.", tone: "bell" });
    expect(clipOf({ ...r, sound: "tone" }, voice)).toEqual({ tone: "bell", say: null, voice: null });
    expect(clipOf({ ...r, sound: "voice" }, voice)).toEqual({ tone: null, say: "Stretch.", voice });
    expect(clipOf({ ...r, sound: "tone_then_voice" }, voice)).toEqual({ tone: "bell", say: "Stretch.", voice });
  });

  it("asks for the tone Desk plays itself when the voice has nothing to say", () => {
    expect(clipOf(alarm("a", { sound: "voice", say: "" }), voice)).toEqual({ tone: null, say: null, voice: null });
  });
});

describe("sounding an alarm", () => {
  it("rings again after each pause until its minutes are up, then stops", async () => {
    const { played, player } = recorder();
    const done = sound(alarm("a", { repeatMinutes: 1 }), new AbortController().signal, player);
    await pass(60_000 + RING_MS + PAUSE_MS);
    await done;
    const rings = Math.ceil(60_000 / (RING_MS + PAUSE_MS));
    expect(played).toHaveLength(rings);
  });

  it("rings once when it repeats for no minutes", async () => {
    const { played, player } = recorder();
    const done = sound(alarm("a", { repeatMinutes: 0 }), new AbortController().signal, player);
    await pass(RING_MS + PAUSE_MS);
    await done;
    expect(played).toEqual(["a"]);
  });

  it("stops a ring told to stop while it was still being made", async () => {
    let made = (_ms: number) => undefined as void;
    const player = { play: vi.fn(() => new Promise<number>((done) => (made = done))), stop: vi.fn(async () => undefined) };
    const stop = new AbortController();
    const done = sound(alarm("a", { repeatMinutes: 5 }), stop.signal, player);
    stop.abort();
    made(RING_MS);
    await done;
    expect(player.stop).toHaveBeenCalledTimes(1);
    expect(player.play).toHaveBeenCalledTimes(1);
  });

  it("stops as soon as it is told to", async () => {
    const { played, player } = recorder();
    const stop = new AbortController();
    const done = sound(alarm("a", { repeatMinutes: 5 }), stop.signal, player);
    await pass(RING_MS);
    stop.abort();
    await done;
    await pass(60_000);
    expect(played).toEqual(["a"]);
  });
});

describe("which alarm sounds", () => {
  it("sounds the newest, never a silent one, and an older one with time left again once the newer is dismissed", async () => {
    const { played, player } = recorder();
    const stop = conduct(player);
    raise(alarm("old", { repeatMinutes: 5 }));
    await pass(0);
    raise(alarm("quiet", { sound: "silent" }));
    await pass(0);
    raise(alarm("new", { repeatMinutes: 5 }));
    await pass(0);
    expect(played).toEqual(["old", "new"]);
    expect(player.stop).toHaveBeenCalledTimes(1);

    dismiss("new");
    await pass(0);
    expect(played).toEqual(["old", "new", "old"]);
    expect(player.stop).toHaveBeenCalledTimes(2);
    stop();
    expect(player.stop).toHaveBeenCalledTimes(3);
  });

  it("moves on to an older alarm once the newest has sounded out, and not to one whose time is up", async () => {
    const { played, player } = recorder();
    const stop = conduct(player);
    raise(alarm("old", { repeatMinutes: 0 }));
    await pass(0);
    raise(alarm("new", { repeatMinutes: 0 }));
    await pass(RING_MS + PAUSE_MS);
    expect(played).toEqual(["old", "new"]);
    await pass(60_000);
    expect(played).toEqual(["old", "new"]);
    stop();
  });

  it("shows, but never sounds, one left ringing when Desk last quit whose time is up", async () => {
    const { played, player } = recorder();
    raise(alarm("before", { at: NOW - 10 * 60_000, repeatMinutes: 1 }));
    raise(alarm("still", { at: NOW - 30_000, repeatMinutes: 1 }));
    const stop = conduct(player);
    await pass(0);
    expect(played).toEqual(["still"]);
    stop();
  });

  it("goes on to the next alarm when one can't be played", async () => {
    const played: string[] = [];
    const player = {
      play: vi.fn(async (r: Ringing) => {
        played.push(r.id);
        if (r.id === "broken") throw new Error("no speakers");
        return RING_MS;
      }),
      stop: vi.fn(async () => undefined),
    };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const stop = conduct(player);
    raise(alarm("fine", { repeatMinutes: 5 }));
    raise(alarm("broken"));
    await pass(0);
    expect(played).toEqual(["fine", "broken", "fine"]);
    expect(warn).toHaveBeenCalled();
    stop();
  });
});
