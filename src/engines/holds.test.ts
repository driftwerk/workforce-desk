import { describe, expect, it } from "vitest";
import { dayClock } from "../floor/time";
import type { AccountStanding, ModelHold } from "../hub/types";
import { familyName, forModel, holdsText, runningHolds } from "./holds";

const NOW = Date.parse("2026-11-05T12:00:00Z");
const UNTIL = "2026-11-06T16:00:00Z";
const ENDING = "If that's wrong, sign in again. Messages that waited then go in, and may be charged if it was right.";

const hold = (more: Partial<ModelHold> = {}): ModelHold => ({ model: "fable", window: "weekly", until: UNTIL, said: true, at: "2026-11-05T10:00:00Z", ...more });
const standing = (holds: ModelHold[] | undefined, more: Partial<AccountStanding> = {}) => ({ modelHolds: holds, ...more }) as AccountStanding;
const runs = (h: Partial<ModelHold>, more: Partial<AccountStanding> = {}, now = NOW) => runningHolds(standing([hold(h)], more), now).length === 1;

describe("the models an account is held for", () => {
  it("runs until its end and a minute, and not once there is room again", () => {
    expect(runs({})).toBe(true);
    expect(runs({ overAt: "2026-11-05T11:00:00Z" })).toBe(false);
    expect(runs({}, {}, Date.parse(UNTIL) + 59_000)).toBe(true);
    expect(runs({}, {}, Date.parse(UNTIL) + 60_000)).toBe(false);
  });

  it("doesn't count from before the later of its last sign-in and what the hub counts from", () => {
    expect(runs({}, { signedInAt: "2026-11-05T11:00:00Z" })).toBe(false);
    expect(runs({}, { signedInAt: "2026-11-05T09:00:00Z", modelHoldsFrom: "2026-11-05T11:00:00Z" })).toBe(false);
    expect(runs({}, { signedInAt: "2026-11-05T09:00:00Z", modelHoldsFrom: null })).toBe(true);
    // Times are compared, not their spelling.
    expect(runs({}, { signedInAt: "2026-11-05T10:00:00.000Z" })).toBe(true);
  });

  it("lasts a week from when it was heard, or longer, where no end was given", () => {
    const past = { said: false, until: "2026-11-05T11:00:00Z" };
    expect(runs(past)).toBe(true);
    expect(runs(past, {}, Date.parse("2026-11-12T10:02:00Z"))).toBe(false);
    expect(runs({ said: false, until: "2026-11-20T10:00:00Z" }, {}, Date.parse("2026-11-19T10:00:00Z"))).toBe(true);
  });

  it("is said with its end, or that none was given, naming each model", () => {
    expect(holdsText(standing([hold()]), NOW)).toBe(`Held for Fable until ${dayClock(UNTIL, NOW)}. ${ENDING}`);
    expect(holdsText(standing([hold({ said: false })]), NOW)).toBe(`Held for Fable. No end was given. ${ENDING}`);
    expect(holdsText(standing([hold(), hold({ model: "opus", said: false })]), NOW)).toBe(
      `Held for Fable until ${dayClock(UNTIL, NOW)}. Held for Opus. No end was given. ${ENDING}`,
    );
  });

  it("is nothing without one, or from an older hub", () => {
    for (const s of [null, undefined, standing(undefined), standing([]), standing([hold({ overAt: UNTIL })])]) expect(holdsText(s, NOW)).toBeNull();
  });

  it("names the model as the hub sent it", () => {
    expect(familyName("opus")).toBe("Opus");
    expect(forModel("opus", null, NOW)).toBe("for Opus. No end was given.");
  });
});
