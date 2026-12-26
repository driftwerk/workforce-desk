import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChat } from "../chat/store";
import type { Agent, HubAccount } from "../chat/types";
import { useSettings } from "../settings/store";
import { deskState } from "../restore/boot";
import { chooseVoice, followVoiceChoices, forgetVoiceOf, spokenVoiceOf, useVoiceChoices } from "./choices";
import { answerVoiceJob, type VoiceJob } from "./speedJobs";

vi.mock("../platform", async (original) => ({
  ...(await original<typeof import("../platform")>()),
  invoke: vi.fn(() => Promise.resolve()),
}));

const sarah: Agent = { hubId: "local", id: "sarah", name: "Sarah", model: null, provider: null, isDefault: false };
const fish = { provider: "fish_audio", voice: "pt-br-1" };

const job = (input: unknown, kind = "speed"): VoiceJob => ({ id: "j1", kind: kind as "speed", agent: "sarah", session: "dm", input, at: "2026-12-08T09:00:00Z" });

const spokenIn = () => spokenVoiceOf(sarah);

let stop = () => {};
beforeEach(async () => {
  useSettings.setState({ loaded: true, voiceEngine: "cascade" });
  useChat.setState({ hubs: [{ id: "dw", url: "https://dw.example.com" } as HubAccount] });
  await deskState.load().catch(() => undefined);
  stop = followVoiceChoices();
  chooseVoice("local/sarah", fish);
});
afterEach(() => {
  forgetVoiceOf("sarah");
  deskState.remove("voice.agent.https://dw.example.com/sarah");
  stop();
});

describe("an agent asked to speak slower or faster", () => {
  it("steps its speed, keeps it with Desk's state, and is heard at it", async () => {
    expect(await answerVoiceJob("local", job({ change: "slower" }))).toEqual({ ok: true, body: { speed: 0.85, was: 1 } });
    expect(await answerVoiceJob("local", job({ change: "slower" }))).toEqual({ ok: true, body: { speed: 0.7, was: 0.85 } });
    expect(useVoiceChoices.getState().voiceSpeeds).toEqual({ "local/sarah": 0.7 });
    expect(deskState.get("voice.agent.computer/sarah")).toEqual({ voice: fish, speed: 0.7 });
    expect(spokenIn()).toEqual({ ...fish, speed: 0.7 });
  });

  it("sets the speed asked for, and back to normal keeps none", async () => {
    expect(await answerVoiceJob("local", job({ speed: 0.6 }))).toEqual({ ok: true, body: { speed: 0.6, was: 1 } });
    expect(await answerVoiceJob("local", job({ speed: 1 }))).toEqual({ ok: true, body: { speed: 1, was: 0.6 } });
    expect(useVoiceChoices.getState().voiceSpeeds).toEqual({});
    expect(spokenIn()).toEqual(fish);
  });

  it("is its own on each workspace", async () => {
    await answerVoiceJob("dw", job({ change: "faster" }));
    expect(useVoiceChoices.getState().voiceSpeeds).toEqual({ "dw/sarah": 1.15 });
    expect(spokenIn()).toEqual(fish);
  });

  it("tells the agent a live engine relays its answers at its own pace", async () => {
    useSettings.setState({ voiceEngine: "gpt-live" });
    const answer = await answerVoiceJob("local", job({ change: "slower" }));
    expect(answer).toEqual({ ok: true, body: { speed: 0.85, was: 1, heard: expect.stringContaining("OpenAI GPT-Live relays your answers") } });
    expect(useVoiceChoices.getState().voiceSpeeds).toEqual({ "local/sarah": 0.85 });
  });

  it("refuses what it can't do, and changes nothing", async () => {
    for (const input of [{}, { speed: 0.2 }, { speed: 2 }, { change: "normal" }, { speed: 1, change: "slower" }, null]) {
      const answer = await answerVoiceJob("local", job(input));
      expect(answer.ok).toBe(false);
      expect((answer.body as { error: string }).error).toContain("slower or faster");
    }
    expect((await answerVoiceJob("local", job({ speed: 1 }, "pitch"))).ok).toBe(false);
    expect(useVoiceChoices.getState().voiceSpeeds).toEqual({});
    expect(deskState.get("voice.agent.computer/sarah")).toEqual({ voice: fish, speed: 1 });
  });
});
