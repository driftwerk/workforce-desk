import { describe, expect, it } from "vitest";
import { computer } from "../dev/data";
import type { LinkState } from "./native";
import { linkWords, seenWords, troubleWith } from "./words";

const NOW = Date.parse("2026-12-24T12:00:00Z");
const at = (link: LinkState, seenAt: string | null = "2026-12-24T11:34:00Z") => computer("mac", { link, seenAt });

describe("where a computer stands", () => {
  it("says nothing is wrong while it’s online or being reached", () => {
    expect(troubleWith(at("online"), NOW)).toBeNull();
    expect(troubleWith(at("connecting"), NOW)).toBeNull();
  });

  it("says what is wrong, and offers to try again where that may help", () => {
    const retries = (["offline", "asleep", "unreachable", "refused", "updatePhone", "updateDesk"] as const).map((l) => troubleWith(at(l), NOW)?.retry);
    expect(retries).toEqual([false, true, true, true, false, true]);
    expect(troubleWith(at("asleep"), NOW)).toMatchObject({ title: "Sam’s MacBook is asleep or off", text: "Nothing is lost. Anything you send waits on this phone until it’s back. Last seen 26 min ago." });
    expect(linkWords(at("asleep"), NOW)).toBe("Last seen 26 min ago");
  });

  it("makes no claim from a clock that jumped", () => {
    expect(seenWords({ seenAt: "2036-01-01T00:00:00Z" }, NOW)).toBe("Last seen just now");
    expect(seenWords({ seenAt: null }, NOW)).toBe("Not seen yet");
  });
});
