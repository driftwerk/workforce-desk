import { describe, expect, it } from "vitest";
import { acknowledgement } from "./ack";

const names = ["Desk", "Kat", "Lattice"];

describe("the line said at once to a spoken request", () => {
  it.each([
    "There's already been some more emails from Eden, so check those out.",
    "Can you summarize the emails?",
    "Okay, there was some email from Foxton's as well. Can you check what that was about today?",
    "Did we get the invite yet from the meeting?",
    "Can you check my email for anything new from Eden?",
    "What failed overnight?",
    "Thanks. And can you look at the logs?",
  ])("acknowledges a request that takes work: %s", (text) => {
    expect(acknowledgement(text, names)).toMatch(/look|check/i);
  });

  it.each([
    "Send Eden a reply saying yes.",
    "Book a table for two tonight.",
    "Can you draft the release notes?",
  ])("says it's on it when asked to do something: %s", (text) => {
    expect(acknowledgement(text, names)).toMatch(/on it|get that done/i);
  });

  it.each([
    "Hey, everything okay?",
    "That's great. How are you?",
    "What did you say?",
    "Hey, are you okay?",
    "Hello Desk.",
    "Thanks Kat, that's all.",
    "Okay, sounds good.",
    "Yes please.",
    "No, stop.",
    "Hang on.",
    "Stop that.",
    "See you later!",
    "Thank you so much",
    "I’m good, thanks.",
    "",
    "   ",
  ])("says nothing to small talk: %j", (text) => {
    expect(acknowledgement(text, names)).toBeNull();
  });

  it("says the same line to the same request, and varies across requests", () => {
    const asks = ["check my email", "check the calendar", "check the build", "check the logs", "check the news", "check the weather"];
    expect(acknowledgement("check my email", names)).toBe(acknowledgement("check my email", names));
    expect(new Set(asks.map((a) => acknowledgement(a, names))).size).toBeGreaterThan(1);
  });
});
