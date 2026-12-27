import { describe, expect, it } from "vitest";
import { isWorkingNote } from "./notes";
import type { ChatMessage } from "./types";

const msg = (m: Partial<ChatMessage>): ChatMessage => ({ id: "m", role: "assistant", content: "Reading the config loader", at: "", status: "complete", tools: [], ...m });

describe("isWorkingNote", () => {
  it("is a boss's note", () => {
    expect(isWorkingNote(msg({ note: true }))).toBe(true);
  });

  it("is never an ordinary answer, its words to you, a card, a question, or your own words", () => {
    expect(isWorkingNote(msg({}))).toBe(false);
    expect(isWorkingNote(msg({ note: true, told: true }))).toBe(false);
    expect(isWorkingNote(msg({ note: true, requestId: "r1" }))).toBe(false);
    expect(isWorkingNote(msg({ note: true, content: "Which branch?\n```wf-form\n{}\n```" }))).toBe(false);
    expect(isWorkingNote(msg({ note: true, role: "user" }))).toBe(false);
  });
});
