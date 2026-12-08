import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Agent } from "../chat/types";
import { saveSettings } from "../platform";
import { useSettings } from "../settings/store";
import { voiceFor } from "./route";
import { answerVoiceJob, type VoiceJob } from "./speedJobs";

vi.mock("../platform", async (original) => ({
  ...(await original<typeof import("../platform")>()),
  saveSettings: vi.fn(() => Promise.resolve()),
}));

const sarah: Agent = { hubId: "local", id: "sarah", name: "Sarah", model: null, provider: null, isDefault: false };
const fish = { provider: "fish_audio", voice: "pt-br-1" };

const job = (input: unknown, kind = "speed"): VoiceJob => ({ id: "j1", kind: kind as "speed", agent: "sarah", session: "dm", input, at: "2026-12-08T09:00:00Z" });

const spokenIn = () => {
  const { agentVoices, defaultVoice, voiceSpeeds } = useSettings.getState();
  return voiceFor(sarah, agentVoices, defaultVoice, voiceSpeeds);
};

beforeEach(() => {
  vi.mocked(saveSettings).mockClear();
  useSettings.setState({ loaded: true, agentVoices: { "local/sarah": fish }, voiceSpeeds: {}, voiceEngine: "cascade" });
});

describe("an agent asked to speak slower or faster", () => {
  it("steps its speed, keeps it in Desk's settings, and is heard at it", async () => {
    expect(await answerVoiceJob("local", job({ change: "slower" }))).toEqual({ ok: true, body: { speed: 0.85, was: 1 } });
    expect(await answerVoiceJob("local", job({ change: "slower" }))).toEqual({ ok: true, body: { speed: 0.7, was: 0.85 } });
    expect(useSettings.getState().voiceSpeeds).toEqual({ "local/sarah": 0.7 });
    expect(vi.mocked(saveSettings).mock.lastCall?.[0]).toMatchObject({ voiceSpeeds: { "local/sarah": 0.7 } });
    expect(spokenIn()).toEqual({ ...fish, speed: 0.7 });
  });

  it("sets the speed asked for, and back to normal keeps none", async () => {
    expect(await answerVoiceJob("local", job({ speed: 0.6 }))).toEqual({ ok: true, body: { speed: 0.6, was: 1 } });
    expect(await answerVoiceJob("local", job({ speed: 1 }))).toEqual({ ok: true, body: { speed: 1, was: 0.6 } });
    expect(useSettings.getState().voiceSpeeds).toEqual({});
    expect(spokenIn()).toEqual(fish);
  });

  it("is its own on each workspace", async () => {
    await answerVoiceJob("dw", job({ change: "faster" }));
    expect(useSettings.getState().voiceSpeeds).toEqual({ "dw/sarah": 1.15 });
    expect(spokenIn()).toEqual(fish);
  });

  it("tells the agent a live engine relays its answers at its own pace", async () => {
    useSettings.setState({ voiceEngine: "gpt-live" });
    const answer = await answerVoiceJob("local", job({ change: "slower" }));
    expect(answer).toEqual({ ok: true, body: { speed: 0.85, was: 1, heard: expect.stringContaining("OpenAI GPT-Live relays your answers") } });
    expect(useSettings.getState().voiceSpeeds).toEqual({ "local/sarah": 0.85 });
  });

  it("refuses what it can't do, and changes nothing", async () => {
    for (const input of [{}, { speed: 0.2 }, { speed: 2 }, { change: "normal" }, { speed: 1, change: "slower" }, null]) {
      const answer = await answerVoiceJob("local", job(input));
      expect(answer.ok).toBe(false);
      expect((answer.body as { error: string }).error).toContain("slower or faster");
    }
    expect((await answerVoiceJob("local", job({ speed: 1 }, "pitch"))).ok).toBe(false);
    expect(useSettings.getState().voiceSpeeds).toEqual({});
    expect(saveSettings).not.toHaveBeenCalled();
  });
});
