import { describe, expect, it } from "vitest";
import { canTakeBack, changed, nextOf, outgoing, reopened, settled } from "./outbox";

const box = [outgoing("one", "a", "t"), outgoing("two", "b", "t")];

describe("messages still to go", () => {
  it("go one at a time, in the order they were written", () => {
    expect(nextOf(box)?.id).toBe("a");
    expect(nextOf(changed(box, "a", { state: "sending" }))).toBeNull();
    expect(nextOf(changed(box, "a", { state: "held" }))?.id).toBe("a");
    expect(nextOf(changed(box, "a", { state: "kept" }))?.id).toBe("b");
  });

  it("wait behind one that was refused", () => expect(nextOf(changed(box, "a", { state: "refused" }))).toBeNull());

  it("can be taken back only while the computer can’t have them", () => {
    expect(canTakeBack(box[0]!)).toBe(true);
    expect(canTakeBack({ ...box[0]!, tried: true })).toBe(false);
    expect(canTakeBack({ ...box[0]!, tried: true, state: "refused" })).toBe(true);
  });

  it("go again when the app closed while one was on its way", () =>
    expect(nextOf(reopened(changed(box, "a", { state: "sending", tried: true })))).toMatchObject({ id: "a", tried: true }));

  it("leave once the conversation holds them, by their own id", () => {
    expect(settled(box, ["theirs:phone:1:a", undefined]).map((m) => m.id)).toEqual(["b"]);
    expect(settled(box, ["theirs:xa", "elsewhere"])).toBe(box);
  });
});
