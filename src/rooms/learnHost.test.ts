import { describe, expect, it, vi } from "vitest";
import { speakWith } from "./learnHost";

/** A speech synthesizer that says everything at once, in the voices given. */
function fakeSynth(voices: Partial<SpeechSynthesisVoice>[], fail?: string) {
  const said: SpeechSynthesisUtterance[] = [];
  const synth = {
    getVoices: () => voices as SpeechSynthesisVoice[],
    cancel: vi.fn(),
    speak: (u: SpeechSynthesisUtterance) => {
      said.push(u);
      queueMicrotask(() => (fail ? u.onerror?.({ error: fail } as SpeechSynthesisErrorEvent) : u.onend?.({} as SpeechSynthesisEvent)));
    },
  } as unknown as SpeechSynthesis;
  return { synth, said };
}

class Utterance {
  lang = "";
  voice: unknown = null;
  rate = 1;
  onend: ((e: unknown) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  constructor(public text: string) {}
}

describe("speakWith", () => {
  vi.stubGlobal("SpeechSynthesisUtterance", Utterance);

  it("says a word in the system's voice for its language, and resolves once said", async () => {
    const pt = { lang: "pt-BR", name: "Luciana" };
    const { synth, said } = fakeSynth([{ lang: "en-GB", name: "Daniel" }, { lang: "pt-PT", name: "Joana" }, pt]);
    await speakWith(synth)("a geladeira", "pt-BR");
    expect(said[0]!.text).toBe("a geladeira");
    expect(said[0]!.voice).toBe(pt);
    expect(synth.cancel).toHaveBeenCalled();
  });

  it("falls back to another voice of the same language", async () => {
    const pt = { lang: "pt_PT", name: "Joana" };
    const { synth, said } = fakeSynth([{ lang: "en-US", name: "Samantha" }, pt]);
    await speakWith(synth)("pão", "pt-BR");
    expect(said[0]!.voice).toBe(pt);
  });

  it("takes being cut off by the next word as done, and a real failure as one", async () => {
    await expect(speakWith(fakeSynth([], "interrupted").synth)("oi", "pt-BR")).resolves.toBeUndefined();
    await expect(speakWith(fakeSynth([], "synthesis-failed").synth)("oi", "pt-BR")).rejects.toThrow("synthesis-failed");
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
