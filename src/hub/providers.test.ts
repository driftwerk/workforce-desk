import { describe, expect, it } from "vitest";
import { servingWords } from "./providers";

const when = (iso: string) => iso;

describe("servingWords", () => {
  it("says nothing while the plan's own sign-in serves", () => {
    expect(servingWords(undefined, when)).toBeNull();
    expect(servingWords({}, when)).toBeNull();
  });

  it("names the account serving and why, when the plan's own sign-in is full", () => {
    expect(servingWords({ on: "Work", ownFullUntil: "Thu 16:00" }, when)).toBe("its sign-in is at its limit until Thu 16:00, so running on Work");
    expect(servingWords({ on: "Work" }, when)).toBe("running on Work");
  });

  it("says when no login can serve", () => {
    expect(servingWords({ ownFullUntil: "Thu 16:00", noneUntil: "Wed 07:00" }, when)).toBe("no login of it can take calls until Wed 07:00");
  });
});
