import { describe, expect, it, vi } from "vitest";
import { endOf, joined, refreshed, withEarlier } from "./pages";
import { takingTurns } from "./turns";

const read = (ids: string, before: string | null = null) => ({ messages: [...ids].map((id) => ({ id, text: id })), before });
const ids = ({ messages }: { messages: { id: string }[] }) => messages.map((m) => m.id).join("");

describe("the newest page", () => {
  it("joins what was read before it, whose start it keeps", () => {
    const now = joined(read("abcd", "a"), read("cdef", "c"));
    expect([ids(now), now.before]).toEqual(["abcdef", "a"]);
  });

  it("takes the place of what it no longer meets", () => {
    const now = joined(read("ab"), read("xy", "x"));
    expect([ids(now), now.before]).toEqual(["xy", "x"]);
  });

  it("replaces a message that changed, and keeps the others as they were", () => {
    const was = read("ab");
    const now = joined(was, { messages: [was.messages[0]!, { id: "b", text: "b, and more" }].map((m) => ({ ...m })), before: null });
    expect(now.messages[0]).toBe(was.messages[0]);
    expect(now.messages[1]!.text).toBe("b, and more");
  });

  it("without a message, though there is more, leaves what was read", () => {
    const was = read("ab");
    expect(joined(was, read("", "q"))).toBe(was);
    expect(joined(read(""), read("", "q")).before).toBe("q");
    expect(ids(joined(was, read("")))).toBe("");
  });
});

it("puts an earlier page before what was read, each message once", () => {
  const now = withEarlier(read("cd", "c"), read("abc", "a"));
  expect([ids(now), now.before]).toEqual(["abcd", "a"]);
});

it("holds the end of a long one, and where the rest is asked for from", () => {
  const long = read("abcd", "a");
  expect(endOf(long, 4)).toBe(long);
  const end = endOf(long, 2);
  expect([ids(end), end.before]).toEqual(["cd", "c"]);
});

it("holds a thousand as more is said, or all the person went back for", () => {
  const long = (from: number, to: number) => ({ messages: Array.from({ length: to - from }, (_, i) => ({ id: `${from + i}`, text: "" })), before: null });
  const held = refreshed(long(0, 1_000), long(950, 1_001));
  expect([held.messages.length, held.messages[0]!.id, held.before]).toEqual([1_000, "1", "1"]);
  expect(refreshed(long(0, 1_200), long(1_150, 1_200)).messages).toHaveLength(1_200);
});

it("reads one at a time, and once more for all that was asked meanwhile", async () => {
  const waiting: (() => void)[] = [];
  const read = vi.fn(() => new Promise<void>((done) => void waiting.push(done)));
  const turn = takingTurns(read);
  const asked = [turn("a"), turn("a"), turn("a")];
  expect(read).toHaveBeenCalledTimes(1);
  waiting.shift()!();
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  waiting.shift()!();
  await Promise.all(asked);
  expect(read).toHaveBeenCalledTimes(2);
});
