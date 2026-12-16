import { describe, expect, it } from "vitest";
import { inConversation, NOTHING_HEARD, told } from "./senses";

describe("what the face is told", () => {
  it("keeps speech to come, drops it all when hushed, and follows the person", () => {
    const spoken = told(NOTHING_HEARD, { kind: "speak", at: 100, step: 20, mouths: [[1, 0, 0]] }, 50);
    expect(spoken.runs).toHaveLength(1);
    const hushed = told(spoken, { kind: "hush" }, 110);
    expect(hushed).toMatchObject({ runs: [], hushedAt: 110 });
    const loud = told(told(hushed, { kind: "hearing", speaking: true }, 120), { kind: "level", level: 0.2 }, 130);
    expect(loud).toMatchObject({ hearing: true, level: 0.2 });
    expect(told(loud, { kind: "hearing", speaking: false }, 140)).toMatchObject({ hearing: false, level: 0 });
  });

  it("counts a conversation from a session opening to its answer", () => {
    expect(inConversation({ state: "listening", conversation: null }, false)).toBe(false);
    expect(inConversation({ state: "listening", conversation: null }, true)).toBe(true);
    expect(inConversation({ state: "live", agent: null }, false)).toBe(true);
    expect(inConversation({ state: "speaking" }, false)).toBe(true);
    expect(inConversation({ state: "listening", conversation: "hub/atlas" }, false)).toBe(true);
    expect(inConversation({ state: "off" }, false)).toBe(false);
  });
});
