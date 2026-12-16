import { describe, expect, it } from "vitest";
import { acknowledgement } from "./ack";

describe("the line said at once to a spoken request", () => {
  it.each([
    "There's already been some more emails from Eden, so check those out.",
    "Can you summarize the emails?",
    "Okay, there was some email from Foxton's as well. Can you check what that was about today?",
    "Did we get the invite yet from the meeting?",
    "Can you check my email for anything new from Eden?",
    "Did the build pass?",
    "Did the deploy go out?",
    "Any new post from Eden?",
    "Has Eden replied?",
    "Thanks. And can you look at the logs?",
    "Find out when the train leaves.",
  ])("says it's looking when asked to find something out: %s", (text) => {
    expect(acknowledgement(text)).toMatch(/look|check/i);
  });

  it.each([
    "Send Eden a reply saying yes.",
    "Book a table for two tonight.",
    "Can you draft the release notes?",
    "Okay, so cancel my three o'clock.",
    "Go ahead.",
    "Yes, do it.",
    "Sounds good, go for it.",
    "Please update the ticket.",
  ])("says it's on it when asked to do something: %s", (text) => {
    expect(acknowledgement(text)).toMatch(/on it|get that done/i);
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
    "Stop that.",
    "Cancel that.",
    "Never mind.",
    "See you later!",
    "Mm-hmm.",
    "Uh-huh.",
    "Cheers mate.",
    "Okay. Thank you very much.",
    "What?",
    "Sorry, what?",
    "Really?",
    "Can you repeat that?",
    "How are you today?",
    "Good. You?",
    "Are you still there?",
    "Did you get that?",
    "What's your name?",
    "Tell me a joke.",
    "What time is it?",
    "Does that make sense?",
    "I’m good, thanks.",
    "",
    "   ",
  ])("says nothing to what takes no work: %j", (text) => {
    expect(acknowledgement(text)).toBeNull();
  });

  it("says the same line to the same request, and varies across requests", () => {
    const asks = ["check my email", "check the calendar", "check the build", "check the logs", "check the news", "check the weather"];
    expect(acknowledgement("check my email")).toBe(acknowledgement("check my email"));
    expect(new Set(asks.map(acknowledgement)).size).toBeGreaterThan(1);
  });
});
