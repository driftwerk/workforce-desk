import { describe, expect, it } from "vitest";
import { MOOD_HOLD_MS, moodNow, moodOf } from "./mood";

describe("a reply's mood", () => {
  it("is sorry for bad news, pleased for good, and neutral otherwise", () => {
    expect(moodOf("Sorry, I couldn’t reach the build server.")).toBe("sorry");
    expect(moodOf("The deploy failed at step three.")).toBe("sorry");
    expect(moodOf("Done — all tests passed.")).toBe("pleased");
    expect(moodOf("It's merged and shipped.")).toBe("pleased");
    expect(moodOf("There are four open tickets.")).toBe("neutral");
  });

  it("reads what's denied the other way round", () => {
    expect(moodOf("All tests passed with no errors.")).toBe("pleased");
    expect(moodOf("Nothing is broken: it's not failing any more.")).toBe("neutral");
    expect(moodOf("It's not ready yet.")).toBe("sorry");
    expect(moodOf("No, it failed again.")).toBe("sorry");
  });

  it("takes bad news over good when a reply has both", () => {
    expect(moodOf("Most passed, but two failed.")).toBe("sorry");
  });

  it("doesn't read words that merely contain good or bad ones", () => {
    expect(moodOf("The terrorized users")).toBe("neutral");
    expect(moodOf("Abandoned branches")).toBe("neutral");
  });
});

describe("the face's mood", () => {
  const at = { thinking: false, reply: "pleased" as const, speaking: false, lastSpoke: 0, now: 0 };

  it("is the reply's while it's heard and for a while after", () => {
    expect(moodNow({ ...at, speaking: true, now: 100 })).toBe("pleased");
    expect(moodNow({ ...at, lastSpoke: 100, now: 100 + MOOD_HOLD_MS - 1 })).toBe("pleased");
    expect(moodNow({ ...at, lastSpoke: 100, now: 100 + MOOD_HOLD_MS })).toBe("neutral");
  });

  it("is thinking while an agent works and nothing is being said", () => {
    expect(moodNow({ ...at, thinking: true, lastSpoke: -Infinity, now: 1 })).toBe("thinking");
    expect(moodNow({ ...at, thinking: true, speaking: true, now: 1 })).toBe("pleased");
  });
});
