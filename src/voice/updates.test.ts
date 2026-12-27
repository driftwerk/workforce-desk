import { describe, expect, it } from "vitest";
import type { HubMessage } from "../chat/history";
import type { Said } from "../hub/types";
import { atNight, heardBy, knownSpoken, levelOf, newsOf, saidAt, SPOKEN, type Spoken } from "./updates";

const message = (over: Partial<HubMessage> = {}): HubMessage => ({ id: "m1", from: "agent", text: "Hi.", ...over });
const line = (kind?: Said["kind"]): Said => ({ kind, headline: "A line." });
const saying = (...said: Spoken["said"]): Spoken => ({ ...SPOKEN, said });

describe("what news a delivery brings you", () => {
  it("takes what asks something of you as needing you", () => {
    for (const kind of ["question", "approval", "plan"] as const) expect(newsOf(kind, message())).toEqual(["needs_you"]);
    expect(newsOf("notice", message({ desk: { item: { itemId: "i1" } } }))).toEqual(["needs_you"]);
    expect(newsOf("update", message({ desk: { needsList: ["i1"] } }))).toEqual(["needs_you"]);
    expect(newsOf("notice", message({ desk: { directives: { bossScope: "main" } } }))).toEqual(["needs_you"]);
  });

  it("takes a boss's own words by the report they were weighed as, and as no news when they answer you", () => {
    for (const said of ["needs_you", "problem", "finished", "progress", "routine", "stopped", "roundup"] as const)
      expect(newsOf("update", message({ mark: { told: true, said } }))).toEqual([said]);
    expect(newsOf("update", message({ mark: { told: true, said: "decision" } }))).toEqual(["routine"]);
    expect(newsOf("update", message({ mark: { told: true, said: "something new" } }))).toEqual(["progress"]);
    expect(newsOf("update", message({ mark: { told: true } }))).toBeNull();
  });

  it("takes an update by its lines, what waits on you first, and a roundup as one", () => {
    const update = { said: [line("finished"), line()], waiting: [{}] as never };
    expect(newsOf("update", message({ desk: { update } }))).toEqual(["needs_you", "finished", "progress"]);
    const roundup = { since: "", sections: [{ key: "upToYou" as const, title: "", lines: [line("problem")] }] };
    expect(newsOf("update", message({ desk: { update: { ...update, roundup } } }))).toEqual(["roundup"]);
    expect(newsOf("away", message({ desk: { update: {} } }))).toEqual(["progress"]);
    expect(newsOf("update", message())).toEqual(["progress"]);
    expect(newsOf("away", message())).toEqual(["progress"]);
    expect(newsOf("notice", message({ desk: { decisions: [{} as never] } }))).toEqual(["routine"]);
  });

  it("takes rows beside what's said to you, and anything else, as no news", () => {
    for (const mark of [{ noticed: true }, { notice: "turn_end" }, { reacts_to: "m0" }])
      expect(newsOf("question", message({ mark: { ...mark, told: true, said: "problem" } }))).toBeNull();
    expect(newsOf("question", message({ mark: { note: true, said: "problem" } }))).toBeNull();
    expect(newsOf("update", message({ mark: { note: true, told: true, said: "problem" } }))).toEqual(["problem"]);
    for (const kind of ["notice", "reminder", "job", "monitor", "file"] as const) expect(newsOf(kind, message())).toBeNull();
  });
});

describe("which news an agent says", () => {
  it("says the kinds it chose, a boss stopping as a problem", () => {
    expect(heardBy(saying("problems"), ["stopped"])).toBe(true);
    expect(heardBy(saying("problems"), ["problem"])).toBe(true);
    expect(heardBy(saying("finished"), ["progress", "finished"])).toBe(true);
    expect(heardBy(saying("finished"), ["progress", "routine"])).toBe(false);
    expect(heardBy(null, ["needs_you"])).toBe(false);
    expect(heardBy(saying("needs_you"), null)).toBe(false);
  });

  it("says a roundup when it says more than what needs you", () => {
    expect(heardBy(saying("needs_you", "routine"), ["roundup"])).toBe(true);
    expect(heardBy(saying("needs_you"), ["roundup"])).toBe(false);
  });

  it("names a level by its kinds, and none for kinds of your own", () => {
    expect(levelOf(saidAt("needs"))).toBe("needs");
    expect(levelOf(["finished", "problems", "needs_you"])).toBe("important");
    expect(levelOf(saidAt("all"))).toBe("all");
    expect(levelOf(["finished"])).toBeNull();
  });

  it("is quiet at night from 22:00 to 07:00", () => {
    const at = (h: number, m = 0) => new Date(2026, 11, 16, h, m);
    expect([at(21, 59), at(22), at(3), at(6, 59), at(7)].map(atNight)).toEqual([false, true, true, true, false]);
  });
});

describe("each agent's choice as Desk keeps it", () => {
  it("keeps what it knows, the levels Desk first kept as their kinds, and drops the rest", () => {
    const ledger = { said: ["routine", "needs_you", "loud"], brief: false, voice: { provider: "kokoro", voice: "af_heart" }, waitTurn: "no" };
    expect(knownSpoken({ "h/a": "important", "h/b": "all", "h/c": "loud", "h/d": 3, "h/e": null, "h/f": ledger })).toEqual({
      "h/a": SPOKEN,
      "h/b": { ...SPOKEN, said: saidAt("all") },
      "h/f": { ...SPOKEN, said: ["needs_you", "routine"], brief: false, voice: { provider: "kokoro", voice: "af_heart" } },
    });
    expect(knownSpoken(undefined)).toEqual({});
  });

  it("says updates in the agent's own voice where a live engine's was chosen, which can't say them", () => {
    const puck = { said: ["needs_you"], voice: { provider: "gemini-live", voice: "Puck" } };
    expect(knownSpoken({ "h/a": puck })).toEqual({ "h/a": { ...SPOKEN, said: ["needs_you"], voice: null } });
  });
});
