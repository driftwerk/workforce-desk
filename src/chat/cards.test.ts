import { describe, expect, it } from "vitest";
import { carriesCard, leavesCards, proposalsMade, ranBy, setupsStarted } from "./cards";
import type { ChatMessage } from "./types";

const said = (over: Partial<ChatMessage> = {}): ChatMessage => ({
  id: "a1",
  role: "assistant",
  content: "",
  at: "2026-12-17T09:50:00Z",
  status: "complete",
  tools: [],
  ...over,
});

describe("the cards a message carries", () => {
  it("counts the setups and proposals a turn's tools made, live or kept", () => {
    expect(setupsStarted([{ tool: "connections.setup" }, { tool: "browser.navigate" }, { name: "connections.setup" }])).toBe(2);
    expect(setupsStarted(undefined)).toBe(0);
    expect(proposalsMade([{ name: "theme.propose: Moss" }, { name: "theme.current" }, { tool: "theme.revise" }])).toBe(2);
    expect(proposalsMade(undefined)).toBe(0);
  });

  it("leaves the cards of a setup or proposal its turn ran, live or kept, never on your words", () => {
    expect(leavesCards(said({ tools: [{ name: "theme.propose: Moss", done: true }] }))).toBe(true);
    expect(leavesCards(said({ steps: [{ tool: "connections.setup", ok: true, ms: 4 }] }))).toBe(true);
    expect(leavesCards(said({ steps: [{ tool: "crew.read", ok: true, ms: 4 }] }))).toBe(false);
    expect(leavesCards(said({ role: "user", steps: [{ tool: "theme.propose", ok: true, ms: 4 }] }))).toBe(false);
  });

  it("carries each kind of card: one its tools left, one it mentions, an approval it routes, a form or exercise", () => {
    expect(carriesCard(said({ steps: [{ tool: "theme.revise", ok: true, ms: 1 }] }))).toBe(true);
    expect(carriesCard(said({ desk: { plan: { id: "p1", revision: 2 } } }))).toBe(true);
    expect(carriesCard(said({ desk: { approvals: [{ sessionId: "s1", approvalId: "ap1", summary: "Push" }] } }))).toBe(true);
    expect(carriesCard(said({ desk: { suggestions: [{ id: "c1", text: "Watch the deploy", state: "open" }] } }))).toBe(true);
    expect(carriesCard(said({ requestId: "r1", delivery: "approval" }))).toBe(true);
    expect(carriesCard(said({ content: "Which one?\n\n```wf-form\n{}\n```" }))).toBe(true);
    expect(carriesCard(said({ content: "```wf-learn\n{}\n```" }))).toBe(true);
  });

  it("carries none for words alone, a chart, mentions with nothing in them, or your own message", () => {
    expect(carriesCard(said({ content: "Looking at the export." }))).toBe(false);
    expect(carriesCard(said({ content: "```wf-chart\n{}\n```" }))).toBe(false);
    expect(carriesCard(said({ desk: { approvals: [], suggestions: [], questions: [] } }))).toBe(false);
    expect(carriesCard(said({ role: "user", content: "```wf-form\n{}\n```", requestId: "r1" }))).toBe(false);
  });

  it("names the tools a message ran, kept first and then live", () => {
    expect(ranBy(said({ steps: [{ tool: "crew.read", ok: true, ms: 1 }], tools: [{ name: "theme.propose: Moss", done: true }] }))).toEqual([
      "crew.read",
      "theme.propose",
    ]);
  });
});
