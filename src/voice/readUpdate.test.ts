import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { emptyConversation } from "../chat/conversation";
import type { HubMessage } from "../chat/history";
import { useChat } from "../chat/store";
import type { Agent, ChatMessage } from "../chat/types";
import { deskCall, HubError } from "../hub/client";
import type { VoiceSpec } from "../platform";
import { useSettings } from "../settings/store";
import { useVoiceChoices } from "./choices";
import { QUIET, useMic } from "./mic";
import { useVoiceStore } from "./store";
import { CALL_WAIT_MS, readUpdate, REPLY_SILENCE_MS, SAYING_MAX_MS, setSpoken, spokenOf, stopSaying, testUpdate, useVoice, type Heard } from "./useVoice";
import { SAMPLE_UPDATE, saidAt, SPEECH_FEATURE, SPOKEN, updateInChat, type Spoken } from "./updates";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn((command: string) => Promise.resolve(command === "voice_speak" || undefined)) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }));
vi.mock("@tauri-apps/plugin-global-shortcut", () => ({ register: vi.fn(), unregister: vi.fn() }));
vi.mock("../hub/client", async (actual) => ({ ...(await actual<typeof import("../hub/client")>()), deskCall: vi.fn() }));

const hub = { id: "hub-1", url: "http://hub" };
const allan: Agent = { hubId: "hub-1", id: "allan", name: "Allan", model: null, provider: null, isDefault: false };
const bea: Agent = { ...allan, id: "bea", name: "Bea" };
const fish = { provider: "fish_audio", voice: "802e3bc2b27e49c2995d23ef70e6ac89", model: "s2-pro" };
const heart = { provider: "kokoro", voice: "af_heart" };
const fishSpeech = { provider: "fish_audio", model: "s2-pro" };

let ids = 0;
const update = (said: string): HubMessage => ({ id: `m${++ids}`, from: "agent", text: "Merged **#631**.", mark: { delivery: "update", told: true, said } });

/** Has `agent` say its updates as `over` changes the defaults. */
const speaks = (agent: Agent, over: Partial<Spoken> = {}) => setSpoken(`hub-1/${agent.id}`, { ...SPOKEN, ...over });

const spoke = () => vi.mocked(invoke).mock.calls.filter(([c]) => c === "voice_speak").map(([, a]) => a as { text: string; voice?: VoiceSpec });
const said = () => spoke().map((s) => s.text);
const asides = () => vi.mocked(invoke).mock.calls.filter(([c]) => c === "voice_try").map(([, a]) => a as { text: string; voice: VoiceSpec });
const LISTENING = ["voice_enable", "voice_claim", "voice_push_to_talk", "voice_listen_start", "voice_audio_meter"];
const listened = () => vi.mocked(invoke).mock.calls.filter(([c]) => LISTENING.includes(c));
const asked = () => vi.mocked(deskCall).mock.calls.map(([, , path, body]) => [path, body]);
const settle = async () => {
  for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(0);
};
const at = (h: number) => vi.setSystemTime(new Date(2026, 11, 16, h, 30));

beforeEach(() => {
  vi.useFakeTimers();
  at(12);
  vi.mocked(invoke).mockClear();
  vi.mocked(deskCall).mockReset().mockResolvedValue({ speech: "Release four is merged." });
  useSettings.setState({ voice: true, spokenUpdates: {} });
  useVoiceChoices.setState({ agentVoices: {}, defaultVoice: fish, voiceSpeeds: {} });
  useVoiceStore.setState({ status: { state: "listening", conversation: null }, aside: null });
  useMic.setState(QUIET);
  useChat.setState({ hubFeatures: { [hub.id]: new Set([SPEECH_FEATURE]) }, conversations: {} });
});

afterEach(() => vi.useRealTimers());

describe("an agent's updates said aloud", () => {
  it("says each agent's updates by its own choice, starting with its name", async () => {
    speaks(allan);
    speaks(bea, { said: saidAt("all") });
    expect([spokenOf("hub-1/allan")?.said, spokenOf("hub-1/bea")?.said]).toEqual([saidAt("important"), saidAt("all")]);
    readUpdate(hub, allan, "update", update("progress"), "progress");
    readUpdate(hub, bea, "update", update("progress"), "progress");
    readUpdate(hub, allan, "update", update("finished"), "finished");
    await settle();
    expect(asked()).toEqual([
      ["/api/desk/agents/bea/speech", { text: "progress", voice: fishSpeech, brief: false }],
      ["/api/desk/agents/allan/speech", { text: "finished", voice: fishSpeech, brief: false }],
    ]);
    expect(said()).toEqual(["Bea here. Release four is merged.", "Allan here. Release four is merged."]);
  });

  it("says none of an agent's updates it hasn't chosen to say", async () => {
    readUpdate(hub, allan, "update", update("finished"), "finished");
    speaks(allan, { said: saidAt("needs") });
    readUpdate(hub, allan, "update", update("finished"), "finished");
    setSpoken("hub-1/allan", null);
    expect(useSettings.getState().spokenUpdates).toEqual({});
    await settle();
    expect(deskCall).not.toHaveBeenCalled();
    expect(said()).toEqual([]);
  });

  it("says a roundup in brief when the agent says roundups so, and not by one that says only what needs you", async () => {
    speaks(allan);
    speaks(bea, { brief: false });
    readUpdate(hub, allan, "update", update("roundup"), "since 09:00");
    readUpdate(hub, bea, "update", update("roundup"), "since 09:00");
    speaks(allan, { said: saidAt("needs") });
    readUpdate(hub, allan, "update", update("roundup"), "since 09:00");
    await settle();
    expect(asked().map(([, body]) => (body as { brief: boolean }).brief)).toEqual([true, false]);
  });

  it("says it in the voice chosen for updates, at the agent's own speed, and without its name when it says so", async () => {
    useVoiceChoices.setState({ voiceSpeeds: { "hub-1/allan": 0.75 } });
    speaks(allan, { voice: heart, name: false });
    readUpdate(hub, allan, "update", update("finished"), "finished");
    await settle();
    expect(asked()).toEqual([["/api/desk/agents/allan/speech", { text: "finished", voice: { provider: "kokoro" }, brief: false }]]);
    expect(spoke()).toEqual([{ text: "Release four is merged.", voice: { ...heart, speed: 0.75 } }]);
  });

  it("says only what needs you at night, when the agent stays quiet then", async () => {
    at(23);
    speaks(allan, { said: saidAt("all") });
    speaks(bea, { said: saidAt("all"), quietAtNight: false });
    readUpdate(hub, allan, "update", update("finished"), "allan finished");
    readUpdate(hub, allan, "update", update("needs_you"), "allan needs you");
    readUpdate(hub, bea, "update", update("finished"), "bea finished");
    await settle();
    expect(asked().map(([, body]) => (body as { text: string }).text)).toEqual(["allan needs you", "bea finished"]);
  });

  it("skips an update for good while another agent speaks, unless it waits its turn", async () => {
    useVoiceStore.setState({ status: { state: "speaking" }, speakingFor: "hub-1/sarah" });
    speaks(allan, { waitTurn: false });
    speaks(bea);
    const skipped = update("finished");
    readUpdate(hub, allan, "update", skipped, "allan");
    readUpdate(hub, bea, "update", update("finished"), "bea");
    useVoiceStore.setState({ status: { state: "listening", conversation: null }, speakingFor: null });
    readUpdate(hub, allan, "update", skipped, "allan");
    useVoiceStore.setState({ status: { state: "speaking" }, speakingFor: "hub-1/allan" });
    readUpdate(hub, allan, "update", update("finished"), "allan again");
    await settle();
    expect(asked().map(([, body]) => (body as { text: string }).text)).toEqual(["bea", "allan again"]);
  });

  it("waits out a call, and past ten minutes only says how many are in the chat once it's over, holding up no one else", async () => {
    speaks(allan, { said: saidAt("all") });
    speaks(bea, { said: saidAt("all"), quietInCall: false });
    useMic.setState({ talk: "hub-1/sarah" });
    readUpdate(hub, allan, "update", update("finished"), "first");
    readUpdate(hub, bea, "update", update("finished"), "bea");
    await settle();
    expect(said()).toEqual(["Bea here. Release four is merged."]);
    await vi.advanceTimersByTimeAsync(60_000);
    readUpdate(hub, allan, "update", update("finished"), "second");
    await vi.advanceTimersByTimeAsync(CALL_WAIT_MS);
    await settle();
    expect(said()).toHaveLength(1);
    useMic.setState({ talk: null });
    await settle();
    expect(said()).toEqual(["Bea here. Release four is merged.", updateInChat("Allan", 2)]);
    expect(asked().map(([, body]) => (body as { text: string }).text)).toEqual(["bea"]);
  });

  it("keeps waiting while an agent answers you in a conversation", async () => {
    speaks(allan);
    useVoiceStore.setState({ status: { state: "listening", conversation: "hub-1/sarah" } });
    readUpdate(hub, allan, "update", update("finished"), "finished");
    useVoiceStore.setState({ status: { state: "speaking" } });
    await settle();
    useVoiceStore.setState({ status: { state: "listening", conversation: "hub-1/sarah" } });
    await settle();
    expect(said()).toEqual([]);
    useVoiceStore.setState({ status: { state: "listening", conversation: null } });
    await settle();
    expect(said()).toEqual(["Allan here. Release four is merged."]);
  });

  it("says a waiting update as soon as the call is over", async () => {
    speaks(allan);
    useVoiceStore.setState({ status: { state: "listening", conversation: "hub-1/sarah" } });
    readUpdate(hub, allan, "update", update("finished"), "finished");
    await settle();
    expect(said()).toEqual([]);
    useVoiceStore.setState({ status: { state: "listening", conversation: null } });
    await settle();
    expect(said()).toEqual(["Allan here. Release four is merged."]);
  });

  it("says updates in the order they came, however long each takes to write", async () => {
    speaks(allan, { said: saidAt("all"), name: false });
    speaks(bea, { said: saidAt("all"), name: false });
    let first!: (v: { speech: string }) => void;
    vi.mocked(deskCall)
      .mockImplementationOnce(() => new Promise((resolve) => (first = resolve)))
      .mockResolvedValueOnce({ speech: "Bea's second." });
    readUpdate(hub, allan, "update", update("progress"), "first");
    readUpdate(hub, bea, "update", update("progress"), "second");
    await settle();
    expect(said()).toEqual([]);
    first({ speech: "Allan's first." });
    await settle();
    expect(said()).toEqual(["Allan's first.", "Bea's second."]);
  });

  it("says an update once, however often its delivery is signalled", async () => {
    speaks(allan, { said: saidAt("all") });
    const once = update("progress");
    readUpdate(hub, allan, "update", once, "progress");
    readUpdate(hub, allan, "update", once, "progress");
    await settle();
    expect(deskCall).toHaveBeenCalledTimes(1);
    expect(said()).toHaveLength(1);
  });

  it("says it's in the chat, never its text, where the hub can't write it to be heard", async () => {
    speaks(allan, { said: saidAt("all") });
    vi.mocked(deskCall).mockRejectedValue(new Error("unavailable"));
    readUpdate(hub, allan, "update", update("progress"), "progress");
    useChat.setState({ hubFeatures: {} });
    readUpdate(hub, allan, "update", update("progress"), "progress");
    await settle();
    expect(deskCall).toHaveBeenCalledTimes(1);
    expect(said()).toEqual([updateInChat("Allan"), updateInChat("Allan")]);
  });
});

describe("an agent's updates with Talk to agents by name off", () => {
  beforeEach(() => {
    useSettings.setState({ voice: false });
    useVoiceStore.setState({ status: { state: "off" }, error: null });
  });

  it("says them through the speakers alone, never opening the microphone", async () => {
    speaks(allan, { voice: heart });
    readUpdate(hub, allan, "update", update("finished"), "finished");
    await settle();
    expect(asides()).toEqual([{ text: "Allan here. Release four is merged.", voice: heart }]);
    expect(spoke()).toEqual([]);
    expect(listened()).toEqual([]);
  });

  it("says them in the order they came, each once the one before is handed over", async () => {
    speaks(allan, { said: saidAt("all"), name: false });
    speaks(bea, { said: saidAt("all"), name: false });
    let handed!: () => void;
    vi.mocked(invoke).mockImplementationOnce(() => new Promise<number>((resolve) => (handed = () => resolve(0))) as Promise<never>);
    vi.mocked(deskCall).mockResolvedValueOnce({ speech: "Allan's first." }).mockResolvedValueOnce({ speech: "Bea's second." });
    readUpdate(hub, allan, "update", update("progress"), "first");
    readUpdate(hub, bea, "update", update("progress"), "second");
    await settle();
    expect(asides().map((a) => a.text)).toEqual(["Allan's first."]);
    handed();
    await settle();
    expect(asides().map((a) => a.text)).toEqual(["Allan's first.", "Bea's second."]);
  });

  it("shows what kept one from being said, and goes on to the next", async () => {
    speaks(allan, { said: saidAt("all"), name: false });
    vi.mocked(invoke).mockRejectedValueOnce("The hub has no key for Fish Audio.");
    readUpdate(hub, allan, "update", update("progress"), "first");
    readUpdate(hub, allan, "update", update("progress"), "second");
    await settle();
    expect(useVoiceStore.getState().error).toBe("The hub has no key for Fish Audio.");
    expect(asides()).toHaveLength(2);
  });

  it("stays quiet at night and through a DM's talk, saying it through the speakers once the talk's engine has stopped", async () => {
    at(23);
    speaks(allan, { said: saidAt("all") });
    readUpdate(hub, allan, "update", update("finished"), "night");
    at(12);
    useMic.setState({ talk: "hub-1/sarah" });
    useVoiceStore.setState({ status: { state: "listening", conversation: "hub-1/sarah" } });
    readUpdate(hub, allan, "update", update("finished"), "day");
    await settle();
    expect([...said(), ...asides()]).toEqual([]);
    useMic.setState({ talk: null });
    useVoiceStore.setState({ status: { state: "off" } });
    await settle();
    expect(asked().map(([, body]) => (body as { text: string }).text)).toEqual(["day"]);
    expect(asides().map((a) => a.text)).toEqual(["Allan here. Release four is merged."]);
    expect(said()).toEqual([]);
  });

  it("says one through the engine a DM's talk is still running once the talk is over", async () => {
    speaks(allan);
    useMic.setState({ talk: "hub-1/sarah" });
    useVoiceStore.setState({ status: { state: "listening", conversation: "hub-1/sarah" } });
    readUpdate(hub, allan, "update", update("finished"), "finished");
    useMic.setState({ talk: null });
    useVoiceStore.setState({ status: { state: "listening", conversation: null } });
    await settle();
    expect(said()).toEqual(["Allan here. Release four is merged."]);
    expect(asides()).toEqual([]);
  });

  it("says them through the speakers while a voice is being fetched, as no engine is up to say them", async () => {
    speaks(allan);
    useVoiceStore.setState({ status: { state: "downloading", model: "kokoro", progress: 0.5 } });
    readUpdate(hub, allan, "update", update("finished"), "finished");
    await settle();
    expect(asides().map((a) => a.text)).toEqual(["Allan here. Release four is merged."]);
    expect(said()).toEqual([]);
  });

  it("skips an update while another agent's plays, unless it waits its turn", async () => {
    speaks(allan);
    speaks(bea, { waitTurn: false });
    vi.mocked(invoke).mockResolvedValueOnce(5_000);
    readUpdate(hub, allan, "update", update("finished"), "allan");
    await settle();
    readUpdate(hub, bea, "update", update("finished"), "skipped");
    await vi.advanceTimersByTimeAsync(5_000);
    readUpdate(hub, bea, "update", update("finished"), "bea");
    await settle();
    expect(asked().map(([, body]) => (body as { text: string }).text)).toEqual(["allan", "bea"]);
  });

  it("past ten minutes in a DM's talk, says through the speakers how many are in the chat, one agent after another", async () => {
    speaks(allan, { said: saidAt("all") });
    speaks(bea, { said: saidAt("all") });
    useMic.setState({ talk: "hub-1/sarah" });
    readUpdate(hub, allan, "update", update("finished"), "first");
    readUpdate(hub, allan, "update", update("finished"), "second");
    readUpdate(hub, bea, "update", update("finished"), "bea");
    await vi.advanceTimersByTimeAsync(CALL_WAIT_MS);
    let handed!: () => void;
    vi.mocked(invoke).mockImplementationOnce(() => new Promise<number>((resolve) => (handed = () => resolve(0))) as Promise<never>);
    useMic.setState({ talk: null });
    await settle();
    expect(asides().map((a) => a.text)).toEqual([updateInChat("Allan", 2)]);
    handed();
    await settle();
    expect(asides().map((a) => a.text)).toEqual([updateInChat("Allan", 2), updateInChat("Bea")]);
    expect(asked()).toEqual([]);
  });

  it("shows whose update the speakers are playing until it's over, stopped, or an engine takes over", async () => {
    speaks(allan);
    vi.mocked(invoke).mockResolvedValueOnce(5_000);
    readUpdate(hub, allan, "update", update("finished"), "one");
    await settle();
    expect(useVoiceStore.getState().aside).toBe("hub-1/allan");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(useVoiceStore.getState().aside).toBeNull();
    vi.mocked(invoke).mockResolvedValueOnce(5_000);
    readUpdate(hub, allan, "update", update("finished"), "two");
    await settle();
    stopSaying();
    expect(useVoiceStore.getState().aside).toBeNull();
    expect(vi.mocked(invoke).mock.calls.at(-1)?.[0]).toBe("voice_stop_speaking");
    vi.mocked(invoke).mockResolvedValueOnce(5_000);
    readUpdate(hub, allan, "update", update("finished"), "three");
    await settle();
    useVoiceStore.setState({ status: { state: "listening", conversation: null } });
    expect(useVoiceStore.getState().aside).toBeNull();
  });
});

describe("a test update", () => {
  const answer = (content: string): ChatMessage => ({ id: "a1", role: "assistant", content, status: "complete", at: "", tools: [] });
  const SAID = { state: "listening", conversation: null } as const;

  const played = async (agent: Agent, onWritten: (heard: Heard) => void = () => undefined): Promise<Heard> => {
    const heard = testUpdate(hub, agent, onWritten);
    await settle();
    useVoiceStore.setState({ status: { state: "speaking" } });
    useVoiceStore.setState({ status: SAID });
    return heard;
  };

  const refused = async (agent: Agent): Promise<string[]> => {
    const heard = testUpdate(hub, agent, () => undefined).then(
      () => [],
      (e: Error) => [e.message, ...(e.cause instanceof Error ? [e.cause.message] : [])],
    );
    await settle();
    return heard;
  };

  it("says the agent's last words to you as an update, or a sample, as it would say them", async () => {
    speaks(allan, { voice: heart });
    expect(await played(allan)).toEqual({ update: SAMPLE_UPDATE, said: "Allan here. Release four is merged." });
    useChat.setState({ conversations: { "hub-1/allan": { ...emptyConversation(), messages: [answer("Merged #631 → main")] } } });
    expect((await played(allan)).update).toBe("Merged #631 → main");
    expect(spoke().map((s) => s.voice)).toEqual([heart, heart]);
  });

  it("never takes a boss's working note for its last words to you", async () => {
    speaks(allan, { voice: heart });
    const note = { ...answer("Watching CI."), id: "n1", note: true };
    useChat.setState({ conversations: { "hub-1/allan": { ...emptyConversation(), messages: [{ ...answer("Merged #631 → main"), told: true }, note] } } });
    expect((await played(allan)).update).toBe("Merged #631 → main");
    useChat.setState({ conversations: { "hub-1/allan": { ...emptyConversation(), messages: [note] } } });
    expect((await played(allan)).update).toBe(SAMPLE_UPDATE);
  });

  it("sounds as a new choice would for an agent that says none yet", async () => {
    expect(await played(bea)).toEqual({ update: SAMPLE_UPDATE, said: "Bea here. Release four is merged." });
  });

  it("shows what it says once written, and is over only once it has been said", async () => {
    const written = vi.fn();
    let over = false;
    void testUpdate(hub, allan, written).then(() => (over = true));
    await settle();
    expect(written).toHaveBeenCalledWith({ update: SAMPLE_UPDATE, said: "Allan here. Release four is merged." });
    expect(said()).toEqual(["Allan here. Release four is merged."]);
    useVoiceStore.setState({ status: { state: "speaking" } });
    await settle();
    expect(over).toBe(false);
    useVoiceStore.setState({ status: SAID });
    await settle();
    expect(over).toBe(true);
  });

  it("says why, never that it's in the chat, when the hub doesn't write it", async () => {
    vi.mocked(deskCall).mockRejectedValueOnce(new HubError(503, "unavailable"));
    expect(await refused(allan)).toEqual(["Allan couldn’t write it to be heard.", "unavailable"]);
    vi.mocked(deskCall).mockResolvedValueOnce({ speech: "  " });
    expect(await refused(allan)).toEqual(["Allan couldn’t write it to be heard.", "Allan found nothing to say."]);
    speaks(allan, { name: false });
    vi.mocked(deskCall).mockResolvedValueOnce({ speech: "***" });
    expect(await refused(allan)).toEqual(["Allan couldn’t write it to be heard.", "Allan found nothing to say."]);
    expect(said()).toEqual([]);
  });

  it("plays through the speakers alone with Talk to agents by name off, over once they have played it", async () => {
    useSettings.setState({ voice: false });
    useVoiceStore.setState({ status: { state: "off" } });
    speaks(allan, { voice: heart });
    vi.mocked(invoke).mockResolvedValueOnce(3_000);
    let over = false;
    void testUpdate(hub, allan, () => undefined).then(() => (over = true));
    await settle();
    expect(asides()).toEqual([{ text: "Allan here. Release four is merged.", voice: heart }]);
    expect(spoke()).toEqual([]);
    expect(listened()).toEqual([]);
    expect(over).toBe(false);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(over).toBe(true);
    vi.mocked(invoke).mockResolvedValueOnce(60_000);
    over = false;
    void testUpdate(hub, allan, () => undefined).then(() => (over = true));
    await settle();
    stopSaying();
    await settle();
    expect(over).toBe(true);
  });

  it("is over at once when an engine came up as the speakers alone were given it, which then stopped them", async () => {
    useVoiceStore.setState({ status: { state: "off" } });
    let handed!: () => void;
    vi.mocked(invoke).mockImplementationOnce(() => new Promise<number>((resolve) => (handed = () => resolve(5_000))) as Promise<never>);
    let over = false;
    void testUpdate(hub, allan, () => undefined).then(() => (over = true));
    await settle();
    useVoiceStore.setState({ status: { state: "listening", conversation: null } });
    handed();
    await settle();
    expect(useVoiceStore.getState().aside).toBeNull();
    expect(over).toBe(true);
  });

  it("says why the speakers alone couldn't play it", async () => {
    useVoiceStore.setState({ status: { state: "off" } });
    vi.mocked(invoke).mockRejectedValueOnce("Kokoro couldn't say that");
    const wont = testUpdate(hub, allan, () => undefined).catch((e: unknown) => e);
    await settle();
    expect(await wont).toBe("Kokoro couldn't say that");
  });

  it("has a sample with no code names in it", () => {
    expect(SAMPLE_UPDATE).not.toMatch(/\b[A-Z]{2,}-\d+\b|\b[a-z]+-\d+-/);
  });

  it("says why when the engine won't say it, or never starts to", async () => {
    vi.mocked(invoke).mockRejectedValueOnce("Voice isn't running, so that wasn't read out.");
    const wont = testUpdate(hub, allan, () => undefined).catch((e: unknown) => e);
    await settle();
    expect(await wont).toBe("Voice isn't running, so that wasn't read out.");
    const silent = testUpdate(hub, allan, () => undefined).catch((e: Error) => e.message);
    await vi.advanceTimersByTimeAsync(REPLY_SILENCE_MS);
    expect(await silent).toBe("Voice didn’t say it. Try again, or check Settings → Voice.");
  });

  it("says it was stopped, not that voice failed, when a stop came while it was made", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(false);
    const stopped = testUpdate(hub, allan, () => undefined).catch((e: Error) => e.message);
    await settle();
    expect(await stopped).toBe("Stopped before it was said.");
    useVoiceStore.setState({ status: { state: "off" } });
    vi.mocked(invoke).mockResolvedValueOnce(null);
    const aside = testUpdate(hub, allan, () => undefined).catch((e: Error) => e.message);
    await settle();
    expect(await aside).toBe("Stopped before it was said.");
    expect(useVoiceStore.getState().aside).toBeNull();
  });

  it("plays one at a time for an agent, and waits for no engine that never stops", async () => {
    const first = testUpdate(hub, allan, () => undefined).catch((e: Error) => e.message);
    expect(await refused(allan)).toEqual(["Allan’s test update is already playing."]);
    useVoiceStore.setState({ status: { state: "speaking" } });
    await vi.advanceTimersByTimeAsync(SAYING_MAX_MS);
    expect(await first).toBe("Voice was still speaking after two minutes, so Desk stopped waiting. Try again.");
    useVoiceStore.setState({ status: SAID });
    expect((await played(allan)).said).toBe("Allan here. Release four is merged.");
  });

  it("is said, behind another agent already speaking, once all of it has been", async () => {
    useVoiceStore.setState({ status: { state: "speaking" }, speakingFor: "hub-1/sarah" });
    let over = false;
    void testUpdate(hub, allan, () => undefined).then(() => (over = true));
    await settle();
    useVoiceStore.setState({ speakingFor: null });
    await vi.advanceTimersByTimeAsync(REPLY_SILENCE_MS);
    expect(over).toBe(false);
    useVoiceStore.setState({ status: SAID });
    await settle();
    expect(over).toBe(true);
  });

  it("says so when another voice said it in place of the one chosen", async () => {
    const handlers = new Map<string, (e: { payload: unknown }) => void>();
    vi.mocked(listen).mockImplementation((event, handler) => {
      handlers.set(event, handler as (e: { payload: unknown }) => void);
      return Promise.resolve(() => {});
    });
    const { unmount } = renderHook(() => useVoice(false));
    await settle();
    useVoiceStore.setState({ status: SAID });
    const failed = (voice: string) => handlers.get("voice-cloud-failed")?.({ payload: { provider: "fish_audio", voice, reason: "unavailable", detail: "503" } });
    const playedThrough = async (voice: string) => {
      const heard = testUpdate(hub, allan, () => undefined).then(
        (h) => h.said,
        (e: Error) => e.message,
      );
      await settle();
      useVoiceStore.setState({ status: { state: "speaking" } });
      failed(voice);
      useVoiceStore.setState({ status: SAID });
      return heard;
    };
    expect(await playedThrough("another-agents-voice")).toBe("Allan here. Release four is merged.");
    expect(await playedThrough(fish.voice)).toBe("Allan’s chosen voice couldn’t say it, so Desk’s own voice did. Try again, or pick another voice.");
    unmount();
  });
});
