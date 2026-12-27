import { describe, expect, it } from "vitest";
import { offersMove, pointerOf } from "./oldRows";

// What main still shows of a boss's old work channels: its pointer lines
// and the card that offered to move your words to one.

describe("main's old channel rows", () => {
  it("reads main's pointer line: the channel's name, what it said, and whether it asks you", () => {
    expect(pointerOf("#Billing export · PR #612 merged", "Billing export")).toEqual({ name: "Billing export", what: "PR #612 merged", needs: false });
    expect(pointerOf("#Billing export · 3 updates · last: tests green", "Billing export").what).toBe("3 updates · last: tests green");
    expect(pointerOf("#A · b · needs you: deploy?", "A · b")).toEqual({ name: "A · b", what: "deploy?", needs: true });
    expect(pointerOf("#Old name · needs you: deploy?", undefined)).toEqual({ name: "Old name", what: "deploy?", needs: true });
    expect(pointerOf("#A · 2 updates · last: needs you: deploy?", "A")).toEqual({ name: "A", what: "2 updates · last: deploy?", needs: true });
    expect(pointerOf("Something else", "Billing export")).toEqual({ name: "Billing export", what: "Something else", needs: false });
  });

  it("knows a card offering to move your words, by its kind, else by its two answers", () => {
    expect(offersMove({ kind: "move", options: [] })).toBe(true);
    expect(offersMove({ kind: "ask", options: ["Move it there", "Keep here"] })).toBe(false);
    expect(offersMove({ options: ["Move it there", "Keep here"] })).toBe(true);
    expect(offersMove({ options: [{ label: "Move it there" }, { label: "Keep here" }] })).toBe(true);
    expect(offersMove({ options: ["Keep here", "Move it there"] })).toBe(false);
    expect(offersMove({ options: ["Yes", "No"] })).toBe(false);
    expect(offersMove({})).toBe(false);
  });
});
