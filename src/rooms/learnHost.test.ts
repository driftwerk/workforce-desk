import { describe, expect, it, vi } from "vitest";
import { useSettings } from "../settings/store";
import { speakAs } from "./learnHost";

describe("speakAs", () => {
  const fish = { provider: "fish_audio", voice: "pt-br-1" };
  const fallback = { provider: "elevenlabs", voice: "d" };

  it("says a word in the agent's own voice, through Desk's voice output", async () => {
    useSettings.setState({ agentVoices: { "local/sarah": fish }, defaultVoice: fallback });
    const play = vi.fn().mockResolvedValue(null);
    await speakAs("local/sarah", play)("a geladeira");
    expect(play).toHaveBeenCalledWith(fish, "a geladeira");
  });

  it("falls back to Desk's default voice, and says what went wrong", async () => {
    useSettings.setState({ agentVoices: {}, defaultVoice: fallback });
    const play = vi.fn().mockResolvedValue("The workspace has no ElevenLabs key.");
    await expect(speakAs("local/sarah", play)("pão")).rejects.toThrow("no ElevenLabs key");
    expect(play).toHaveBeenCalledWith(fallback, "pão");
  });

  it("won't speak Portuguese in Kokoro, which speaks English only", async () => {
    useSettings.setState({ agentVoices: { "local/sarah": { provider: "kokoro", voice: "af_heart" } }, defaultVoice: { provider: "kokoro", voice: "af_heart" } });
    const play = vi.fn();
    await expect(speakAs("local/sarah", play)("pão")).rejects.toThrow("English only");
    expect(play).not.toHaveBeenCalled();
  });
});

describe("exerciseAnswered", async () => {
  const { exerciseAnswered } = await import("./Rooms");
  const said = (role: "user" | "assistant", content: string) => ({ id: content, role, content, status: "complete" }) as never;
  const quiz = said("assistant", 'Vamos lá!\n\n```wf-learn\n{"kind":"quiz"}\n```');

  it("locks an exercise once you've written after it, and nothing else", () => {
    expect(exerciseAnswered(quiz, 0, 1)).toBe(true);
    expect(exerciseAnswered(quiz, 1, 0)).toBe(false);
    expect(exerciseAnswered(said("assistant", '```wf-form\n{"fields":[]}\n```'), 0, 1)).toBe(false);
    expect(exerciseAnswered(said("user", "```wf-learn"), 0, 1)).toBe(false);
  });
});
