import { describe, expect, it } from "vitest";
import { conversationOf, keyOf, threadKeyOf } from "./keys";
import type { Carried } from "./outbox";
import { atHand, seen } from "./pictures";

const PARENT = "6f1c2a4e-0b7d-4c55-9a51-3d2e8f9b1c07";

describe("whose conversation a key is", () => {
  it.each(["scout", "ops#2", "a#b#c", "ends#", "with/slash"])("is that of agent “%s”, in its chat and in a thread", (agent) => {
    const chat = keyOf("w", agent);
    expect(conversationOf(chat)).toEqual({ place: "w", agent, thread: null });
    expect(conversationOf(threadKeyOf(chat, PARENT))).toEqual({ place: "w", agent, thread: PARENT });
  });

  it.each([PARENT.toUpperCase(), PARENT.replaceAll("-", ""), `${PARENT}0`, `x${PARENT}`, `${PARENT}\n`])("takes only a message’s id for a thread’s: %j", (not) => {
    expect(conversationOf(`w/scout#${not}`)).toEqual({ place: "w", agent: `scout#${not}`, thread: null });
  });
});

describe("a picture that was shown", () => {
  const file: Carried = { artifact_id: "f1", media_type: "image/png", filename: "Chart.png", size: 1 };

  it("is at hand in its agent’s chat and threads, and in no other’s", () => {
    seen(threadKeyOf("w/ops#2", PARENT), file, "data:one");
    expect(atHand("w/ops#2", file)).toBe("data:one");
    expect(atHand(threadKeyOf("w/ops#2", crypto.randomUUID()), file)).toBe("data:one");
    expect(atHand("w/ops", file)).toBeNull();
    expect(atHand("v/ops#2", file)).toBeNull();
    expect(atHand("w/ops#2", { ...file, artifact_id: "f2" })).toBeNull();
  });
});
