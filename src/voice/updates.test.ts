import { describe, expect, it } from "vitest";
import type { HubMessage } from "../chat/history";
import type { Said } from "../hub/types";
import { heardAt, knownLevels, newsOf } from "./updates";

const message = (over: Partial<HubMessage> = {}): HubMessage => ({ id: "m1", from: "agent", text: "Hi.", ...over });
const line = (kind?: Said["kind"]): Said => ({ kind, headline: "A line." });

describe("what news a delivery brings you", () => {
  it("takes what asks something of you as needing you", () => {
    for (const kind of ["question", "approval", "plan"] as const) expect(newsOf(kind, message())).toEqual(["needs_you"]);
    expect(newsOf("notice", message({ desk: { item: { itemId: "i1" } } }))).toEqual(["needs_you"]);
    expect(newsOf("notice", message({ desk: { directives: { bossScope: "main" } } }))).toEqual(["needs_you"]);
  });

  it("takes a boss's own words by the report they were weighed as, and as no news when they answer you", () => {
    for (const said of ["needs_you", "problem", "finished", "progress", "routine", "stopped"] as const)
      expect(newsOf("update", message({ mark: { told: true, said } }))).toEqual([said]);
    expect(newsOf("update", message({ mark: { told: true, said: "decision" } }))).toEqual(["routine"]);
    expect(newsOf("update", message({ mark: { told: true, said: "roundup" } }))).toEqual(["progress"]);
    expect(newsOf("update", message({ mark: { told: true } }))).toBeNull();
  });

  it("takes an update by its lines, a roundup's too, what waits on you first", () => {
    const update = { said: [line("finished"), line()], roundup: { since: "", sections: [{ key: "upToYou" as const, title: "", lines: [line("problem")] }] }, waiting: [{}] as never };
    expect(newsOf("update", message({ desk: { update } }))).toEqual(["needs_you", "finished", "progress", "problem"]);
    expect(newsOf("away", message({ desk: { update: {} } }))).toEqual(["progress"]);
    expect(newsOf("update", message())).toEqual(["progress"]);
    expect(newsOf("away", message())).toEqual(["progress"]);
    expect(newsOf("notice", message({ desk: { decisions: [{} as never] } }))).toEqual(["routine"]);
  });

  it("takes rows beside what's said to you, and anything else, as no news", () => {
    for (const mark of [{ note: true }, { noticed: true }, { notice: "turn_end" }, { reacts_to: "m0" }])
      expect(newsOf("question", message({ mark: { ...mark, told: true, said: "problem" } }))).toBeNull();
    for (const kind of ["notice", "reminder", "job", "monitor", "file"] as const) expect(newsOf(kind, message())).toBeNull();
  });
});

describe("which news is heard", () => {
  it("hears what needs you, went wrong, finished or a boss stopping at important, and everything at all", () => {
    for (const kind of ["needs_you", "problem", "finished", "stopped"] as const) expect(heardAt("important", ["progress", kind])).toBe(true);
    expect(heardAt("important", ["progress", "routine"])).toBe(false);
    expect(heardAt("all", ["routine"])).toBe(true);
    expect(heardAt(null, ["needs_you"])).toBe(false);
    expect(heardAt("all", null)).toBe(false);
  });

  it("keeps only the levels it knows", () => {
    expect(knownLevels({ "h/a": "important", "h/b": "all", "h/c": "loud", "h/d": 3 })).toEqual({ "h/a": "important", "h/b": "all" });
    expect(knownLevels(undefined)).toEqual({});
  });
});
