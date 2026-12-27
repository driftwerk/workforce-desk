import { describe, expect, it } from "vitest";
import { emptyConversation, type ConversationState, type Turn } from "../chat/conversation";
import { agentKey, type Agent, type ChatMessage } from "../chat/types";
import { added, asked, failureIn, forModel, hearingIn, missingAgent, newAnswers, resolveAgent, turnsOver, voiceFor, voiceRoster, wakeNames } from "./route";

const roster: Agent[] = [
  { hubId: "acme", id: "atlas", name: "Atlas", model: null, provider: null, isDefault: false },
  { hubId: "local", id: "atlas-l", name: "Atlas", model: null, provider: null, isDefault: false },
  { hubId: "dw", id: "allan", name: "allan", model: null, provider: null, isDefault: false },
];

const msg = (id: string, role: ChatMessage["role"], content: string, status: ChatMessage["status"] = "complete"): ChatMessage => ({
  id,
  role,
  content,
  status,
  at: "",
  tools: [],
});

const conv = (...messages: ChatMessage[]): ConversationState => ({ ...emptyConversation(), messages });

describe("voice routing", () => {
  it("wakes on each name once", () => {
    expect(wakeNames(roster)).toEqual(["Atlas", "allan"]);
  });

  it("sends a named request to that agent, local first", () => {
    expect(resolveAgent("Atlas", roster, null, null)?.id).toBe("atlas-l");
    expect(resolveAgent("allan", roster, roster[0]!, null)?.id).toBe("allan");
    expect(resolveAgent("nobody", roster, roster[0]!, null)).toBeNull();
  });

  describe("after a rename", () => {
    const robin: Agent = { hubId: "local", id: "desk", name: "Robin", model: null, provider: null, isDefault: true };
    const renamed = [...roster, robin];
    const former = (a: Agent) => (agentKey(a) === agentKey(robin) ? ["Desk", "Atlas"] : []);

    it("wakes on the new name and on an old one no one has now, and the old one reaches them", () => {
      expect(wakeNames(renamed, former)).toEqual(["Atlas", "allan", "Robin", "Desk"]);
      expect(resolveAgent("Robin", renamed, null, null, former)?.id).toBe("desk");
      expect(resolveAgent("Desk", renamed, null, null, former)?.id).toBe("desk");
      expect(resolveAgent("desk", renamed, null, null, former)?.id).toBe("desk");
      expect(resolveAgent("Atlas", renamed, null, null, former)?.id).toBe("atlas-l");
      expect(resolveAgent("Des", renamed, null, null, former)).toBeNull();
      expect(voiceRoster(renamed, {}, former).map((m) => m.name)).toEqual(["Atlas", "allan", "Robin", "Desk"]);
    });

    it("hears an old name in the voice its agent has now", () => {
      const live = { provider: "gpt-live", voice: "marin" };
      expect(voiceRoster(renamed, { "local/desk": live }, former).find((m) => m.name === "Desk")).toEqual({ name: "Desk", voice: live });
    });
  });

  it("sends a follow-up to whoever is being talked to, else the open DM", () => {
    expect(resolveAgent(null, roster, roster[2]!, "acme/atlas")?.id).toBe("allan");
    expect(resolveAgent(null, roster, null, "acme/atlas")?.id).toBe("atlas");
    expect(resolveAgent(null, roster, null, null)).toBeNull();
  });

  it("notices a finished answer or an error, and nothing else", () => {
    const asked = conv(msg("u", "user", "what failed?"));
    const streaming = conv(msg("u", "user", "what failed?"), msg("a", "assistant", "Two", "streaming"));
    const done = conv(msg("u", "user", "what failed?"), msg("a", "assistant", "Two tests."));
    expect(newAnswers(asked, streaming, 0)).toEqual([]);
    expect(newAnswers(streaming, done, 0).map((m) => m.content)).toEqual(["Two tests."]);
    expect(newAnswers(done, done, 0)).toEqual([]);
    const failed = conv(msg("u", "user", "what failed?"), msg("e", "system", "agent unavailable", "error"));
    expect(failureIn(asked, failed)).toBe("agent unavailable");
    expect(failureIn(asked, streaming)).toBeNull();
  });

  it("never says a boss's working note as it finishes, and always its words to you", () => {
    const asked = conv(msg("u", "user", "how is the export?"));
    const note = { ...msg("n", "assistant", "Watching CI."), note: true };
    const told = { ...msg("t", "assistant", "It's merged."), told: true };
    expect(newAnswers(asked, conv(msg("u", "user", "how is the export?"), note, told), 0).map((m) => m.id)).toEqual(["t"]);
  });

  it("doesn't take history coming in for an answer finishing", () => {
    const now = Date.parse("2026-11-01T12:00:00Z");
    const old = { ...msg("h", "assistant", "From last week."), at: "2026-10-25T12:00:00Z" };
    const fresh = { ...msg("n", "assistant", "Just now."), at: "2026-11-01T12:00:01Z" };
    const under = { ...msg("s", "assistant", "Started before.", "streaming"), at: "2026-11-01T11:59:00Z" };
    const before = conv(under);
    const after = conv(old, { ...under, status: "complete" }, fresh);
    expect(newAnswers(before, after, now).map((m) => m.id)).toEqual(["s", "n"]);
  });

  const turn = (ref: string, state: Turn["state"], acked = true): Turn => ({
    ref,
    replyId: null,
    text: "",
    working: null,
    tools: [],
    attachments: [],
    state,
    acked,
  });
  const withTurns = (turns: Turn[], absorbed = 0): ConversationState => ({
    ...emptyConversation(),
    absorbed,
    turns: Object.fromEntries(turns.map((t) => [t.ref, t])),
  });

  it("knows what was said is over when its turn ends", () => {
    const since = asked(withTurns([]));
    const live = withTurns([turn("a", "live")]);
    expect(turnsOver(withTurns([]), live, since)).toBe(false);
    expect(turnsOver(live, withTurns([turn("a", "ended")]), since)).toBe(true);
    expect(turnsOver(live, withTurns([turn("a", "failed")]), since)).toBe(true);
    expect(turnsOver(withTurns([turn("a", "ended")]), withTurns([turn("a", "ended")]), since)).toBe(false);
  });

  it("waits on after a turn ends while what was said next hasn't started", () => {
    const first = withTurns([turn("a", "live")]);
    const since = asked(first);
    const queued = withTurns([turn("a", "live"), turn("b", "live", false)]);
    expect(turnsOver(queued, withTurns([turn("a", "ended"), turn("b", "live", false)]), since)).toBe(false);
    const started = withTurns([turn("a", "ended"), turn("b", "live")]);
    expect(turnsOver(started, withTurns([turn("a", "ended"), turn("b", "ended")]), since)).toBe(true);
  });

  it("ends with the live turn what was absorbed into it", () => {
    const first = withTurns([turn("a", "live")]);
    const since = asked(first);
    const absorbed = withTurns([turn("a", "live"), turn("b", "live", false)], 1);
    expect(turnsOver(absorbed, withTurns([turn("a", "ended"), turn("b", "live", false)], 1), since)).toBe(true);
  });

  it("tells a voice model when the agent it named doesn't exist", () => {
    expect(missingAgent("Scout", ["Atlas", "allan"])).toBe("There's no agent called Scout. The agents are Atlas, allan.");
    expect(missingAgent(null, ["Atlas"])).toBe("I'm not sure who that's for.");
  });

  it("gives a voice model the answer without the markdown", () => {
    expect(forModel("**Two** tests failed:\n\n```\nlog\n```")).toBe("Two tests failed: The code is in the chat.");
    const long = "A word. ".repeat(400).trim();
    expect(forModel(long)).toBe(long);
  });

  it("reads answers in the agent's own voice, else the default", () => {
    const fish = { provider: "fish_audio", voice: "802e" };
    const heart = { provider: "kokoro", voice: "af_heart" };
    const cedar = { provider: "gpt-live", voice: "cedar" };
    expect(voiceFor(roster[0]!, { "acme/atlas": heart }, fish)).toEqual(heart);
    expect(voiceFor(roster[2]!, { "acme/atlas": heart }, fish)).toEqual(fish);
    expect(voiceFor(roster[0]!, { "acme/atlas": cedar }, fish)).toEqual(fish);
  });

  it("reads answers at the agent's own speed, whichever voice reads them", () => {
    const fish = { provider: "fish_audio", voice: "802e" };
    const heart = { provider: "kokoro", voice: "af_heart" };
    const speeds = { "acme/atlas": 0.75 };
    expect(voiceFor(roster[0]!, { "acme/atlas": heart }, fish, speeds)).toEqual({ ...heart, speed: 0.75 });
    expect(voiceFor(roster[0]!, {}, fish, speeds)).toEqual({ ...fish, speed: 0.75 });
    expect(voiceFor(roster[2]!, {}, fish, speeds)).toEqual(fish);
  });

  it("gives the live engines each agent's live voice", () => {
    const cedar = { provider: "gpt-live", voice: "cedar" };
    const heart = { provider: "kokoro", voice: "af_heart" };
    expect(voiceRoster(roster, { "local/atlas-l": cedar, "dw/allan": heart })).toEqual([
      { name: "Atlas", voice: cedar },
      { name: "allan" },
    ]);
  });

  it("marks a name heard in more than English when any agent it wakes is", () => {
    expect(voiceRoster(roster, {}, () => [], (k) => (k === "local/atlas-l" ? "multilingual" : "english"))).toEqual([{ name: "Atlas", hears: "multilingual" }, { name: "allan" }]);
  });

  it("marks a name a learner talks to with the language they're learning", () => {
    const hearing = (k: string) => hearingIn(k, ["local/atlas-l"], { "local/atlas-l": "pt-BR" });
    expect(voiceRoster(roster, {}, () => [], hearing)).toEqual([{ name: "Atlas", hears: { learning: "pt-BR" } }, { name: "allan" }]);
  });
});

describe("hearingIn", () => {
  it("hears a learner only when more than English is", () => {
    expect(hearingIn("a", ["a"], { a: "es" })).toEqual({ learning: "es" });
    expect(hearingIn("a", ["a"], {})).toBe("multilingual");
    expect(hearingIn("a", [], { a: "es" })).toBe("english");
  });
});

describe("what an answer adds to a quick reply already said", () => {
  it("is the rest of an answer that opens with its words, whatever their spacing or case", () => {
    expect(added("Prod is checked;  staging is next.", "prod is checked; staging\nis next. Both are green.")).toBe("Both are green.");
  });

  it("is nothing of an answer that only repeats it", () => {
    expect(added("Prod is checked.", "Prod is checked.")).toBe("");
  });

  it("is all of an answer that doesn't open with it, or is shorter", () => {
    expect(added("Prod is checked.", "Staging is next. Prod is checked.")).toBe("Staging is next. Prod is checked.");
    expect(added("Prod is checked and green.", "Prod is checked.")).toBe("Prod is checked.");
    expect(added("", "Prod is checked.")).toBe("Prod is checked.");
  });
});
