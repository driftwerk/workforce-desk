import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import type { HubMessage } from "../chat/history";
import { useChat } from "../chat/store";
import type { Agent } from "../chat/types";
import { deskCall } from "../hub/client";
import { useSettings } from "../settings/store";
import { useVoiceStore } from "./store";
import { readUpdate, setSpokenUpdates, spokenUpdatesOf } from "./useVoice";
import { SPEECH_FEATURE, updateInChat } from "./updates";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve()) }));
vi.mock("@tauri-apps/plugin-global-shortcut", () => ({ register: vi.fn(), unregister: vi.fn() }));
vi.mock("../hub/client", async (actual) => ({ ...(await actual<typeof import("../hub/client")>()), deskCall: vi.fn() }));

const hub = { id: "hub-1", url: "http://hub" };
const allan: Agent = { hubId: "hub-1", id: "allan", name: "Allan", model: null, provider: null, isDefault: false };
const bea: Agent = { ...allan, id: "bea", name: "Bea" };
const fish = { provider: "fish_audio", voice: "802e3bc2b27e49c2995d23ef70e6ac89", model: "s2-pro" };

let ids = 0;
const update = (kind: "finished" | "progress"): HubMessage => ({
  id: `m${++ids}`,
  from: "agent",
  text: "Merged **#631** (`release/4`).",
  mark: { delivery: "update", told: true, said: kind },
});

const said = () => vi.mocked(invoke).mock.calls.filter(([c]) => c === "voice_speak").map(([, a]) => (a as { text: string }).text);
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  vi.mocked(invoke).mockClear();
  vi.mocked(deskCall).mockReset().mockResolvedValue({ speech: "Release four is merged." });
  useSettings.setState({ voice: true, spokenUpdates: {}, agentVoices: {}, defaultVoice: fish, voiceSpeeds: {} });
  useVoiceStore.setState({ status: { state: "listening", conversation: null } });
  useChat.setState({ hubFeatures: { [hub.id]: new Set([SPEECH_FEATURE]) } });
});

describe("an agent's updates read aloud", () => {
  it("hears each agent's updates by its own choice", async () => {
    setSpokenUpdates("hub-1/allan", "important");
    setSpokenUpdates("hub-1/bea", "all");
    expect([spokenUpdatesOf("hub-1/allan"), spokenUpdatesOf("hub-1/bea")]).toEqual(["important", "all"]);
    readUpdate(hub, allan, "update", update("progress"), "progress");
    readUpdate(hub, bea, "update", update("progress"), "progress");
    readUpdate(hub, allan, "update", update("finished"), "finished");
    await settle();
    expect(vi.mocked(deskCall).mock.calls.map(([, , path, body]) => [path, body])).toEqual([
      ["/api/desk/agents/bea/speech", { text: "progress", voice: { provider: "fish_audio", model: "s2-pro" } }],
      ["/api/desk/agents/allan/speech", { text: "finished", voice: { provider: "fish_audio", model: "s2-pro" } }],
    ]);
    expect(said()).toEqual(["Release four is merged.", "Release four is merged."]);
  });

  it("reads none of an agent's updates it hasn't chosen to hear, and none at all with voice off", async () => {
    readUpdate(hub, allan, "update", update("finished"), "finished");
    setSpokenUpdates("hub-1/allan", "all");
    useSettings.setState({ voice: false });
    readUpdate(hub, allan, "update", update("finished"), "finished");
    useSettings.setState({ voice: true });
    useVoiceStore.setState({ status: { state: "off" } });
    readUpdate(hub, allan, "update", update("finished"), "finished");
    setSpokenUpdates("hub-1/allan", null);
    expect(useSettings.getState().spokenUpdates).toEqual({});
    await settle();
    expect(deskCall).not.toHaveBeenCalled();
    expect(said()).toEqual([]);
  });

  it("reads updates in the order they came, however long each takes to write", async () => {
    setSpokenUpdates("hub-1/allan", "all");
    setSpokenUpdates("hub-1/bea", "all");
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

  it("reads an update once, however often its delivery is signalled", async () => {
    setSpokenUpdates("hub-1/allan", "all");
    const once = update("progress");
    readUpdate(hub, allan, "update", once, "progress");
    readUpdate(hub, allan, "update", once, "progress");
    await settle();
    expect(deskCall).toHaveBeenCalledTimes(1);
    expect(said()).toHaveLength(1);
  });

  it("says it's in the chat, never its text, where the hub can't write it to be heard", async () => {
    setSpokenUpdates("hub-1/allan", "all");
    vi.mocked(deskCall).mockRejectedValue(new Error("unavailable"));
    readUpdate(hub, allan, "update", update("progress"), "progress");
    useChat.setState({ hubFeatures: {} });
    readUpdate(hub, allan, "update", update("progress"), "progress");
    await settle();
    expect(deskCall).toHaveBeenCalledTimes(1);
    expect(said()).toEqual([updateInChat("Allan"), updateInChat("Allan")]);
  });
});
