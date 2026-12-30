import { describe, expect, it } from "vitest";
import { clip, CUT, firstGrapheme, graphemes, longerThan, takeGraphemes } from "./graphemes";
import { initialsFor } from "./Mark";

describe("text with emoji in it", () => {
  it("is cut between the characters a reader sees, never inside an emoji", () => {
    expect(graphemes("a👩🏽‍💻🇬🇧❤️")).toEqual(["a", "👩🏽‍💻", "🇬🇧", "❤️"]);
    expect(clip("ok 👨‍👩‍👧‍👦 then", 4)).toBe("ok 👨‍👩‍👧‍👦…");
    expect(clip("short", 80)).toBe("short");
    expect(clip("ab👍🏿", 2, { more: "" })).toBe("ab");
  });

  it("reads only as many characters as are asked for", () => {
    expect(takeGraphemes("a👩🏽‍💻🇬🇧❤️", 2)).toEqual(["a", "👩🏽‍💻"]);
    expect(takeGraphemes("ab", 0)).toEqual([]);
    expect(longerThan("👩🏽‍💻👩🏽‍💻", 2)).toBe(false);
    expect(longerThan("👩🏽‍💻👩🏽‍💻a", 2)).toBe(true);
  });

  it("fits its mark within the most, trimmed before it", () => {
    expect(clip("abcde", 5, { fit: true })).toBe("abcde");
    expect(clip("abc def", 5, { fit: true })).toBe(`abc${CUT}`);
    expect(clip("abcdef", 5, { fit: true })).toBe(`abcd${CUT}`);
    expect(clip("abcdef", 1, { fit: true })).toBe(CUT);
    expect(clip("abcdef", 0, { fit: true })).toBe("");
    expect(clip("abcdef", 0)).toBe(CUT);
    expect(clip("      words after spaces", 6, { fit: true })).toBe(`words${CUT}`);
    expect(clip("      ", 3, { fit: true })).toBe("");
  });

  it("an agent named with an emoji has that emoji, whole, as its mark", () => {
    expect(firstGrapheme("👩🏽‍💻 Dev")).toBe("👩🏽‍💻");
    expect(initialsFor("👩🏽‍💻 Dev")).toBe("👩🏽‍💻");
    expect(initialsFor("🇬🇧 Desk")).toBe("🇬🇧");
    expect(initialsFor("scout")).toBe("S");
    expect(initialsFor("  ")).toBe("?");
  });
});
