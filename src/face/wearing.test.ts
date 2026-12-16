import { describe, expect, it } from "vitest";
import { USUAL } from "./store";
import { faceFor, facing } from "./wearing";

const quiet = { speakingFor: null, called: null, talkingWith: null };
const free = { talk: null, hold: null };

describe("who the person is talking with", () => {
  it("is whoever is speaking, else holds the microphone, else was just called, else was last spoken to", () => {
    expect(facing(quiet, free)).toBeNull();
    expect(facing({ ...quiet, talkingWith: "hub/kai" }, free)).toBe("hub/kai");
    expect(facing({ ...quiet, called: "hub/ada", talkingWith: "hub/kai" }, free)).toBe("hub/ada");
    expect(facing({ ...quiet, talkingWith: "hub/kai" }, { talk: "hub/ada", hold: null })).toBe("hub/ada");
    expect(facing({ ...quiet, talkingWith: "hub/kai" }, { talk: "hub/ada", hold: "hub/max" })).toBe("hub/max");
    expect(facing({ speakingFor: "hub/sam", called: null, talkingWith: "hub/kai" }, { talk: "hub/ada", hold: "hub/max" })).toBe("hub/sam");
  });
});

describe("the face worn", () => {
  const own = { "hub/kai": "Kai.vrm" };

  it("is the agent's own, else the usual model, else Desk's drawing", () => {
    expect(faceFor("hub/kai", own, "Usual.vrm", {})).toBe("hub/kai");
    expect(faceFor("hub/ada", own, "Usual.vrm", {})).toBe(USUAL);
    expect(faceFor(null, own, "Usual.vrm", {})).toBe(USUAL);
    expect(faceFor("hub/ada", own, null, {})).toBeNull();
    expect(faceFor("hub/kai", own, null, {})).toBe("hub/kai");
  });

  it("passes over a model that couldn't be shown", () => {
    const broken = { chosen: 1, terms: null, failure: "That file isn't a VRM model." };
    expect(faceFor("hub/kai", own, "Usual.vrm", { "hub/kai": broken })).toBe(USUAL);
    expect(faceFor("hub/kai", own, "Usual.vrm", { "hub/kai": broken, [USUAL]: broken })).toBeNull();
    expect(faceFor("hub/kai", own, "Usual.vrm", { [USUAL]: broken })).toBe("hub/kai");
  });
});
