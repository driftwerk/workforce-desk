import { describe, expect, it } from "vitest";
import { hasWords, matchName } from "./matchName";

describe("matching a name", () => {
  it.each([
    ["VEL-88", "vel-88", "exact"],
    ["acme web", "acme-web", "exact"],
    ["Café", "cafe", "exact"],
    ["web acme", "acme-web", "words"],
    ["inv imp", "Invoice import", "words"],
    ["vel-88", "VEL-88 sidebar filter", "words"],
    ["vel-88", "VEL-8", null],
    ["eb", "acme-web", null],
    ["acme api", "acme-web", null],
    ["", "acme-web", null],
    [" - ", "acme-web", null],
  ])("“%s” against “%s” is %s", (q, name, how) => {
    expect(matchName(q, name)).toBe(how);
  });

  it("wants every word typed, each at the start of a word", () => {
    expect(hasWords("north check", "The Northwind go-live checklist")).toBe(true);
    expect(hasWords("north chairs", "The Northwind go-live checklist")).toBe(false);
  });
});
