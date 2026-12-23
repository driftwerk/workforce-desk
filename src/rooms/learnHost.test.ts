import { describe, expect, it, vi } from "vitest";
import { useSettings } from "../settings/store";
import { exerciseHearing, listen, speakAs, stopListening } from "./learnHost";

describe("speakAs", () => {
  const fish = { provider: "fish_audio", voice: "pt-br-1" };
  const fallback = { provider: "elevenlabs", voice: "d" };

  it("says a word in the agent's own voice, through Desk's voice output", async () => {
    useSettings.setState({ agentVoices: { "local/sarah": fish }, defaultVoice: fallback });
    const play = vi.fn().mockResolvedValue(null);
    await speakAs("local/sarah", play)("a geladeira");
    expect(play).toHaveBeenCalledWith(fish, "a geladeira");
  });

  it("says a word at the agent's speed, for someone learning", async () => {
    useSettings.setState({ agentVoices: { "local/sarah": fish }, defaultVoice: fallback, voiceSpeeds: { "local/sarah": 0.75 } });
    const play = vi.fn().mockResolvedValue(null);
    await speakAs("local/sarah", play)("a geladeira");
    expect(play).toHaveBeenCalledWith({ ...fish, speed: 0.75 }, "a geladeira");
  });

  it("falls back to Desk's default voice, and says what went wrong", async () => {
    useSettings.setState({ agentVoices: {}, defaultVoice: fallback, voiceSpeeds: {} });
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

describe("listen", () => {
  it("records until stopped, and gives back what was said", async () => {
    const call = vi.fn(async (cmd: string) => (cmd === "voice_listen_stop" ? "Não tenho pão" : undefined)) as never;
    const heard = listen(call);
    await vi.waitFor(() => expect(call).toHaveBeenCalledWith("voice_listen_start", { hears: "multilingual" }));
    stopListening();
    await expect(heard).resolves.toEqual({ text: "Não tenho pão" });
  });

  it("drops a recording left running when another starts", async () => {
    const call = vi.fn(async (cmd: string) => (cmd === "voice_listen_stop" ? "oi" : undefined)) as never;
    const left = listen(call);
    await vi.waitFor(() => expect(call).toHaveBeenCalledTimes(1));
    const next = listen(call);
    await expect(left).resolves.toBeNull();
    await vi.waitFor(() => expect(call).toHaveBeenCalledWith("voice_listen_cancel"));
    await vi.waitFor(() => expect(call).toHaveBeenCalledTimes(3));
    stopListening();
    await expect(next).resolves.toEqual({ text: "oi" });
  });

  it("hears an exercise as the language being learnt with its agent, else in more than English", async () => {
    useSettings.setState({ multilingual: ["dw/sarah"], learning: { "dw/sarah": "pt-BR" } });
    expect(exerciseHearing("dw/sarah")).toEqual({ learning: "pt-BR" });
    expect(exerciseHearing("dw/robin")).toBe("multilingual");
    const call = vi.fn(async () => undefined) as never;
    void listen(call, { learning: "pt-BR" });
    await vi.waitFor(() => expect(call).toHaveBeenCalledWith("voice_listen_start", { hears: { learning: "pt-BR" } }));
    stopListening();
  });

  it("takes a blank recording as nothing said", async () => {
    const call = vi.fn(async (cmd: string) => (cmd === "voice_listen_stop" ? null : undefined)) as never;
    const heard = listen(call);
    await vi.waitFor(() => expect(call).toHaveBeenCalledTimes(1));
    stopListening();
    await expect(heard).resolves.toBeNull();
  });
});
