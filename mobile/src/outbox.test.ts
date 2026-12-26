import { describe, expect, it } from "vitest";
import { aged, canTakeBack, changed, following, keptOf, leftIn, nextOf, outgoing, reopened, settled } from "./outbox";

const box = [outgoing("desk", "one", "a", "t"), outgoing("desk", "two", "b", "t")];

describe("messages still to go", () => {
  it("go one at a time, in the order they were written", () => {
    expect(nextOf(box)?.id).toBe("a");
    expect(nextOf(changed(box, "a", { state: "sending" }))).toBeNull();
    expect(nextOf(changed(box, "a", { state: "held" }))?.id).toBe("a");
    expect(nextOf(changed(box, "a", { state: "kept" }))?.id).toBe("b");
  });

  it("go past one that was stopped, which is let go of and counted no more", () => {
    const stopped = changed(box, "a", { state: "stopped", tried: true });
    expect(nextOf(stopped)?.id).toBe("b");
    expect(canTakeBack(stopped[0]!)).toBe(true);
    expect(leftIn(stopped)).toEqual({ unsent: 1, unsure: 0 });
  });

  it("wait behind one that was refused", () => expect(nextOf(changed(box, "a", { state: "refused" }))).toBeNull());

  it("wait behind one that may have been sent, until the person or the conversation settles it", () => {
    const unsure = changed(box, "a", { state: "unsure", tried: true });
    expect(nextOf(reopened(unsure))).toBeNull();
    expect(canTakeBack(unsure[0]!)).toBe(true);
    expect(nextOf(settled(unsure, ["theirs:phone:1:a"], keptOf(unsure)))?.id).toBe("b");
  });

  it("are given back once they waited for a day, or are dated ahead of the clock", () => {
    const now = Date.parse("2026-12-02T10:00:00Z");
    const old = "2026-12-01T10:00:00Z";
    const each = [outgoing("desk", "one", "a", old), outgoing("desk", "two", "b", "2026-12-01T10:00:01Z"), { ...outgoing("desk", "three", "c", old), tried: true }, outgoing("desk", "four", "d", old)];
    expect(aged(each, now, "Too late.").map((m) => [m.id, m.state, m.why])).toEqual([
      ["a", "refused", "Too late."],
      ["b", "waiting", undefined],
      ["c", "unsure", "Too late."],
      ["d", "refused", "Too late."],
    ]);
    const young = each.slice(1, 2);
    expect(aged(young, now, "Too late.")).toBe(young);
    const dated = (at: string) => aged([outgoing("desk", "one", "a", at)], now, "Too late.")[0]!.state;
    expect([dated("2026-12-02T10:04:00Z"), dated("2026-12-02T10:06:00Z"), dated("")]).toEqual(["waiting", "refused", "refused"]);
  });

  it("are counted by whether they ever left the phone", () => {
    expect(leftIn([])).toEqual({ unsent: 0, unsure: 0 });
    expect(leftIn(changed(box, "a", { tried: true }))).toEqual({ unsent: 1, unsure: 1 });
    expect(leftIn(changed(box, "a", { state: "kept", tried: true }))).toEqual({ unsent: 1, unsure: 0 });
  });

  it("can be taken back only while the computer can’t have them", () => {
    expect(canTakeBack(box[0]!)).toBe(true);
    expect(canTakeBack({ ...box[0]!, tried: true })).toBe(false);
    expect(canTakeBack({ ...box[0]!, tried: true, state: "refused" })).toBe(true);
  });

  it("go again when the app closed while one was on its way", () =>
    expect(nextOf(reopened(changed(box, "a", { state: "sending", tried: true })))).toMatchObject({ id: "a", tried: true }));

  it("leave once the conversation holds them, by their own id", () => {
    expect(settled(box, ["theirs:phone:1:a", undefined], new Set()).map((m) => m.id)).toEqual(["b"]);
    expect(settled(box, ["theirs:xa", "elsewhere"], new Set())).toBe(box);
  });

  it("leave when the computer had them before the conversation was read, shown there or not", () => {
    const sent = changed(box, "a", { state: "kept" });
    expect(settled(sent, [undefined], keptOf(sent)).map((m) => m.id)).toEqual(["b"]);
    expect(settled(sent, [undefined], keptOf(box))).toBe(sent);
  });

  it("come after what the conversation held as they were written, and after those written before them", () => {
    const rows = [{ id: "r1", clientId: "theirs:phone:1:a" }, { id: "r2" }];
    const afters = (of: typeof box, held = rows) => following(of, held).map((m) => m.after);
    const three = [...box, outgoing("desk", "three", "c", "t")].map((m) => ({ ...m, after: "r0" }));
    expect(afters(three)).toEqual(["r0", "r1", "r1"]);
    expect(afters(box.slice(1))).toEqual(["r2"]);
    expect(afters(box.slice(1), [])).toEqual([null]);
    expect(following(three.slice(1), rows)).toEqual(three.slice(1));
    const same = [{ ...box[1]!, after: null }];
    expect(following(same, rows)).toBe(same);
  });

  it("come before the next that the conversation holds, when it was read only after they were written", () => {
    const rows = [{ id: "r0" }, { id: "r1", clientId: "theirs:phone:1:c" }, { id: "r2" }];
    const three = [...box, outgoing("desk", "three", "c", "t")];
    expect(following(three, rows).map((m) => m.after)).toEqual(["r0", "r0", "r0"]);
    expect(following(three, rows.slice(1)).map((m) => m.after)).toEqual([null, null, null]);
  });
});
