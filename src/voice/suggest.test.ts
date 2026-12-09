import { describe, expect, it } from "vitest";
import type { Counted, RoomVerdict } from "./api";
import { CHIP_MS, SOMEONE_EVERY_MS, chip, shown } from "./heard";
import { suggest } from "./suggest";

const rate = (errors: number, trials: number): Counted => ({ errors, trials, upper: 0.05 });

const verdict = (over: Partial<RoomVerdict> = {}): RoomVerdict => ({
  passed: false,
  missed: rate(0, 142),
  accepted: rate(0, 610),
  missedShort: rate(0, 20),
  acceptedShort: rate(0, 150),
  roomVoices: 18,
  referenceVoices: 592,
  overlap: null,
  roomLevel: -60,
  speechAboveRoom: 20,
  ...over,
});

const MAC = { id: "mac", name: "MacBook Pro Microphone", isDefault: true };
const JABRA = { id: "jabra", name: "Jabra Evolve2", isDefault: false };

describe("what would help after a room didn't pass", () => {
  it("says nothing when it passed", () => {
    expect(suggest(verdict({ passed: true, missed: rate(5, 100) }), MAC.name, [MAC], false)).toEqual([]);
  });

  it("suggests a headset or sitting closer when missing you in a loud room", () => {
    const [tip] = suggest(verdict({ missed: rate(5, 142), roomLevel: -38 }), "USB Mic", [], false);
    expect(tip?.text).toMatch(/headset, or sitting closer/);
    expect(tip?.action).toBeUndefined();
  });

  it("only asks to sit closer when missing you in a quiet room", () => {
    const [tip] = suggest(verdict({ missed: rate(5, 142) }), "USB Mic", [], false);
    expect(tip?.text).toMatch(/closer to the microphone/);
    expect(tip?.text).not.toMatch(/headset/);
  });

  it("suggests push to talk, with its button, when answering someone else", () => {
    const [tip] = suggest(verdict({ accepted: rate(9, 600) }), "USB Mic", [], false);
    expect(tip?.text).toMatch(/Push to talk/);
    expect(tip?.action).toBe("push-to-talk");
    expect(suggest(verdict({ accepted: rate(9, 600) }), "USB Mic", [], true)).toEqual([]);
  });

  it("names the connected headset when the built-in microphone is in a loud room", () => {
    const tips = suggest(verdict({ roomLevel: -40 }), MAC.name, [MAC, JABRA], false);
    expect(tips.map((t) => t.text)).toEqual([
      "This is the built-in microphone in a loud room. Choose Jabra Evolve2 as the microphone, then test again.",
    ]);
    expect(suggest(verdict({ roomLevel: -40 }), MAC.name, [MAC], false)[0]?.text).toMatch(/A headset would hear you/);
    expect(suggest(verdict({ roomLevel: -60 }), MAC.name, [MAC, JABRA], false)).toEqual([]);
  });
});

describe("the live chip", () => {
  it("says who was heard, in the person's tone or muted", () => {
    expect(chip("you")).toEqual({ text: "Heard you", tone: "you" });
    expect(chip("someone")).toEqual({ text: "Ignored someone", tone: "someone" });
    expect(CHIP_MS).toBe(2000);
  });

  it("shows someone else at most once in five seconds, and the person always", () => {
    expect(shown("someone", 1000, null)).toBe(true);
    expect(shown("someone", 1000 + SOMEONE_EVERY_MS - 1, 1000)).toBe(false);
    expect(shown("someone", 1000 + SOMEONE_EVERY_MS, 1000)).toBe(true);
    expect(shown("you", 1001, 1000)).toBe(true);
  });
});
