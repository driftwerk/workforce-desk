import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChat } from "../chat/store";
import type { HubAccount } from "../chat/types";
import { parse } from "smol-toml";
import { HubError, type DeskHub } from "../hub/client";
import { useDesk } from "../hub/store";
import type { VoiceSpec } from "../platform";
import { fakeFile, fakeHub } from "../restore/testing";
import { DeskStateStore, type HubState } from "../restore/store";
import { useSettings } from "../settings/store";
import { VOICE_PROVIDERS } from "../settings/voiceCatalog";
import catalogue from "./cases/catalogue.json";
import placeCases from "./cases/place_cases.json";
import voiceForCases from "./cases/voice_for_cases.json";
import {
  addCustomVoice,
  chooseDefaultVoice,
  chooseVoice,
  choicesOf,
  followAgentConfigs,
  followVoiceChoices,
  forgetVoiceOf,
  moveVoicesToHub,
  placeOf,
  removeCustomVoice,
  setSpeed,
  spokenVoiceOf,
  useVoiceChoices,
  VOICE_PREFIX,
  type VoiceChoices,
} from "./choices";

vi.mock("../platform", async (original) => ({
  ...(await original<typeof import("../platform")>()),
  invoke: vi.fn(() => Promise.resolve()),
}));

const fish = (voice: string): VoiceSpec => ({ provider: "fish_audio", model: "s2.1-pro", voice });
const kokoro: VoiceSpec = { provider: "kokoro", voice: "af_heart" };
const acme = { id: "hub-example-com", url: "https://Hub.Example.com/", revision: "1" } as HubAccount;
const other = { id: "other-example-com", url: "https://other.example.com:8443", revision: "1" } as HubAccount;
const ACME = "voice.agent.https://hub.example.com/";
const LOCAL = "voice.agent.computer/";

const CHOSEN: VoiceChoices = {
  defaultVoice: fish("default"),
  agentVoices: { "local/nova": fish("nova"), "hub-example-com/nova": kokoro, "other-example-com/kit": fish("kit") },
  voiceSpeeds: { "local/nova": 1.25, "local/sam": 0.8 },
  customVoices: { fish_audio: [{ id: "zz", name: "First" }, { id: "aa", name: "Second", description: "Deep" }] },
};

const clear = <T extends object>(o: T): T => JSON.parse(JSON.stringify(o)) as T;
const shown = (): VoiceChoices => {
  const { defaultVoice, agentVoices, voiceSpeeds, customVoices } = useVoiceChoices.getState();
  return clear({ defaultVoice, agentVoices, voiceSpeeds, customVoices });
};
const kept = (hub: { kept: Map<string, { value: unknown }> }) => Object.fromEntries([...hub.kept].map(([k, e]) => [k, e.value]));
const puts = (hub: HubState) => vi.mocked(hub.put).mock.calls.map(([k]) => k);
const settle = () => vi.advanceTimersByTimeAsync(1000);

const stops: (() => void)[] = [];
/** Desk's main window started on `file`, before its hub answers. */
const open = async (file = fakeFile()) => {
  const store = new DeskStateStore(file);
  void store.register(VOICE_PREFIX);
  await store.load();
  stops.push(followVoiceChoices(store), moveVoicesToHub(store), followAgentConfigs(store));
  return store;
};
const quit = () => stops.splice(0).forEach((stop) => stop());

const settings = (more: Partial<ReturnType<typeof useSettings.getState>> = {}) =>
  useSettings.setState({ ...clear(CHOSEN), voicesOnHub: [], loaded: true, ...more });

/** An agent's config, as the hub has it. */
const configs = (toml: Record<string, string>) => {
  const hub = {
    agentConfig: vi.fn((id: string) => Promise.resolve(toml[id]!)),
    saveAgentConfig: vi.fn((id: string, now: string) => {
      toml[id] = now;
      return Promise.resolve();
    }),
  };
  useDesk.setState({ hub: hub as unknown as DeskHub });
  return { ...hub, speech: (id: string) => (parse(toml[id]!) as { llm?: { speech?: unknown } }).llm?.speech };
};

beforeEach(() => {
  vi.useFakeTimers();
  settings();
  useChat.setState({ hubs: [acme] });
  useDesk.setState({ hub: null });
});
afterEach(() => {
  quit();
  vi.useRealTimers();
});

describe("what Desk, the hub and a phone share", () => {
  it.each(placeCases)("keeps $address under $place", ({ address, place }) => expect(placeOf(address)).toBe(place));

  it.each(voiceForCases)("$name", ({ own, default: fallback, speaks }) => {
    const entries = [{ key: "voice.default", value: fallback }, ...(own ? [{ key: `${LOCAL}nova`, value: own }] : [])];
    useVoiceChoices.setState(choicesOf(entries, [], kokoro));
    expect(clear(spokenVoiceOf({ hubId: "local", id: "nova" }))).toEqual(speaks);
  });

  it("has the providers, models and voices Desk recommends", () => {
    const ours = VOICE_PROVIDERS.filter((p) => catalogue.some((c) => c.id === p.id));
    expect(ours.map(({ id, name, customIds, models, voices }) => ({ id, name, takesIds: !!customIds, models, voices }))).toEqual(
      catalogue.map((p) => ({ ...p, models: p.models.map(({ ownSpeedOnly: _, ...m }) => m) })),
    );
  });

  it("counts what can't be read as unset", () => {
    const entries = [
      { key: "voice.default", value: "fish" },
      { key: `${LOCAL}a`, value: { voice: { voice: "x" }, speed: "fast" } },
      { key: `${LOCAL}b`, value: 3 },
      { key: `${LOCAL}c`, value: { voice: { provider: "fish_audio", model: null, voice: null } } },
      { key: "voice.custom.fish_audio.x", value: { name: 4 } },
    ];
    expect(clear(choicesOf(entries, [], kokoro))).toEqual({ defaultVoice: kokoro, agentVoices: { "local/c": { provider: "fish_audio" } }, voiceSpeeds: {}, customVoices: {} });
  });
});

describe("moving the voices to the hub", () => {
  it("moves every choice, says so last, and leaves the settings as they were", async () => {
    const seen: VoiceChoices[] = [];
    const store = await open();
    const before = shown();
    stops.push(useVoiceChoices.subscribe(() => seen.push(shown())));
    const hub = fakeHub();
    await store.connect(hub);
    await settle();
    expect(kept(hub)).toEqual({
      "voice.default": fish("default"),
      [`${LOCAL}nova`]: { voice: fish("nova"), speed: 1.25 },
      [`${LOCAL}sam`]: { voice: null, speed: 0.8 },
      [`${ACME}nova`]: { voice: kokoro, speed: 1 },
      "voice.custom.fish_audio.zz": { name: "First" },
      "voice.custom.fish_audio.aa": { name: "Second", description: "Deep" },
      "voice.moved": true,
    });
    expect(puts(hub).at(-1)).toBe("voice.moved");
    expect(useSettings.getState()).toMatchObject({ ...CHOSEN, voicesOnHub: ["local", "hub-example-com"] });
    expect(shown()).toEqual(before);
    for (const s of seen) expect({ ...s, customVoices: null }).toEqual({ ...before, customVoices: null });
    await store.connect(hub);
    await settle();
    expect(puts(hub)).toHaveLength(7);
  });

  it("goes on after stopping half way, with what was chosen meanwhile, on the hub or here", async () => {
    const file = fakeFile();
    const hub = fakeHub();
    const put = vi.mocked(hub.put).getMockImplementation()!;
    let left = 2;
    vi.mocked(hub.put).mockImplementation((k, v) => (left-- > 0 ? put(k, v) : Promise.reject(new TypeError("Load failed"))));
    const first = await open(file);
    const before = shown();
    await first.connect(hub);
    await settle();
    expect(hub.kept.size).toBe(2);
    expect(kept(hub)).toHaveProperty([`${LOCAL}nova`]);
    expect(useSettings.getState().voicesOnHub).toEqual([]);
    expect(shown()).toEqual(before);

    chooseVoice("local/nova", fish("newer"), first);
    addCustomVoice("fish_audio", { id: "mm", name: "Third" }, first);
    await settle();
    quit();
    await put(`${ACME}nova`, { voice: fish("phone"), speed: 1 });

    left = Infinity;
    vi.mocked(hub.put).mockClear();
    const again = await open(file);
    expect(shown().agentVoices["local/nova"]).toEqual(fish("newer"));
    await again.connect(hub);
    await settle();
    expect(kept(hub)).toMatchObject({
      [`${LOCAL}nova`]: { voice: fish("newer"), speed: 1.25 },
      [`${LOCAL}sam`]: { voice: null, speed: 0.8 },
      [`${ACME}nova`]: { voice: fish("phone"), speed: 1 },
      "voice.custom.fish_audio.mm": { name: "Third" },
      "voice.moved": true,
    });
    expect(puts(hub).at(-1)).toBe("voice.moved");
    expect(shown().customVoices.fish_audio?.map((v) => v.name).sort()).toEqual(["First", "Second", "Third"]);
  });

  it("keeps a choice made while it is under way, and says it's done after it", async () => {
    const store = await open();
    const hub = fakeHub();
    const put = vi.mocked(hub.put).getMockImplementation()!;
    vi.mocked(hub.put).mockImplementationOnce(async (k, v) => {
      chooseVoice("local/sam", fish("sam"), store);
      return put(k, v);
    });
    await store.connect(hub);
    await settle();
    expect(kept(hub)).toMatchObject({ [`${LOCAL}sam`]: { voice: fish("sam"), speed: 0.8 }, "voice.moved": true });
    expect(puts(hub).at(-1)).toBe("voice.moved");
  });

  it("speaks in the voices the settings have while the hub is away, and keeps a change for it", async () => {
    const hub = fakeHub();
    hub.setDown(true);
    const file = fakeFile();
    const store = await open(file);
    await store.connect(hub);
    expect(shown()).toEqual({ ...CHOSEN, agentVoices: { "local/nova": fish("nova"), "hub-example-com/nova": kokoro } });
    setSpeed("hub-example-com/nova", 0.5, store);
    expect(shown().agentVoices["hub-example-com/nova"]).toEqual(kokoro);
    expect(file.entries[`${ACME}nova`]).toMatchObject({ value: { voice: kokoro, speed: 0.5 }, dirty: true });
    hub.setDown(false);
    await store.connect(hub);
    await settle();
    expect(kept(hub)).toMatchObject({ [`${ACME}nova`]: { voice: kokoro, speed: 0.5 }, "voice.moved": true });
  });

  it("isn't held up by something else the hub won't take", async () => {
    const store = await open(fakeFile({ "draft.big": { value: "too big", dirty: true } }));
    const hub = fakeHub();
    const put = vi.mocked(hub.put).getMockImplementation()!;
    vi.mocked(hub.put).mockImplementation((k, v) => (k === "draft.big" ? Promise.reject(new HubError(413, "too large")) : put(k, v)));
    await store.connect(hub);
    await settle();
    expect(puts(hub).at(-1)).toBe("voice.moved");
    expect(useSettings.getState().voicesOnHub).toEqual(["local", "hub-example-com"]);
  });

  it("keeps an agent's voice when its speed is set before the settings are read", async () => {
    settings({ loaded: false, agentVoices: {}, voiceSpeeds: {} });
    const load = useSettings.getState().load;
    useSettings.setState({ load: async () => settings() });
    const store = await open();
    setSpeed("local/nova", 0.5, store);
    await settle();
    useSettings.setState({ load });
    expect(store.get(`${LOCAL}nova`)).toEqual({ voice: fish("nova"), speed: 0.5 });
  });

  it("waits for the settings to be read", async () => {
    settings({ loaded: false });
    const store = await open();
    const hub = fakeHub();
    await store.connect(hub);
    await settle();
    expect(hub.put).not.toHaveBeenCalled();
    settings();
    await settle();
    expect(kept(hub)).toHaveProperty(["voice.moved"]);
  });

  it("keeps the hub's own values, and adds what it hasn't: a second Desk, or one put back to an older version and updated again", async () => {
    const store = await open();
    const hub = fakeHub({
      "voice.default": kokoro,
      [`${LOCAL}nova`]: { voice: null, speed: 1 },
      "voice.custom.fish_audio.zz": { removed: true },
      "voice.moved": true,
    });
    await store.connect(hub);
    await settle();
    expect(shown()).toEqual({
      defaultVoice: kokoro,
      agentVoices: { "hub-example-com/nova": kokoro },
      voiceSpeeds: { "local/sam": 0.8 },
      customVoices: { fish_audio: [{ id: "aa", name: "Second", description: "Deep" }] },
    });
    expect(kept(hub)).toMatchObject({ [`${LOCAL}sam`]: { voice: null, speed: 0.8 } });
    expect(useSettings.getState().voicesOnHub).toEqual(["local", "hub-example-com"]);
  });

  it("moves a workspace's agents once it is connected, though the rest moved long before", async () => {
    const store = await open();
    const hub = fakeHub();
    await store.connect(hub);
    await settle();
    forgetVoiceOf("nova", store);
    await settle();
    useChat.setState({ hubs: [acme, other] });
    expect(shown().agentVoices["other-example-com/kit"]).toEqual(fish("kit"));
    await settle();
    expect(kept(hub)).toMatchObject({ "voice.agent.https://other.example.com:8443/kit": { voice: fish("kit"), speed: 1 } });
    expect(kept(hub)).not.toHaveProperty([`${LOCAL}nova`]);
    expect(shown().agentVoices).not.toHaveProperty(["local/nova"]);
  });

  it("offers a workspace's agents once: at another address they don't get the settings' voices back", async () => {
    const store = await open();
    const hub = fakeHub();
    await store.connect(hub);
    await settle();
    chooseVoice("hub-example-com/nova", fish("newer"), store);
    useChat.setState({ hubs: [] });
    useChat.setState({ hubs: [{ ...acme, url: "https://hub.example.com:8443" }] });
    await settle();
    await store.connect(hub);
    await settle();
    expect(Object.keys(kept(hub)).filter((k) => k.includes(":8443"))).toEqual([]);
    expect(shown().agentVoices).toEqual({ "local/nova": fish("nova") });
    useChat.setState({ hubs: [acme] });
    expect(shown().agentVoices["hub-example-com/nova"]).toEqual(fish("newer"));
  });

  it("goes on to a workspace connected while it is under way", async () => {
    const store = await open();
    const hub = fakeHub();
    const put = vi.mocked(hub.put).getMockImplementation()!;
    vi.mocked(hub.put).mockImplementationOnce(async (k, v) => {
      useChat.setState({ hubs: [acme, other] });
      return put(k, v);
    });
    await store.connect(hub);
    await settle();
    expect(kept(hub)).toHaveProperty(["voice.agent.https://other.example.com:8443/kit"]);
    expect(useSettings.getState().voicesOnHub).toEqual(["local", "hub-example-com", "other-example-com"]);
  });

  it("goes on past a value the hub refuses, which stays on this computer", async () => {
    const file = fakeFile();
    const store = await open(file);
    const before = shown();
    const hub = fakeHub();
    const put = vi.mocked(hub.put).getMockImplementation()!;
    vi.mocked(hub.put).mockImplementation((k, v) => (k === `${LOCAL}nova` ? Promise.reject(new HubError(400, "no")) : put(k, v)));
    await store.connect(hub);
    await settle();
    expect(puts(hub).at(-1)).toBe("voice.moved");
    expect(kept(hub)).toHaveProperty(["voice.custom.fish_audio.aa"]);
    expect(shown()).toEqual(before);
    expect(file.entries[`${LOCAL}nova`]).toMatchObject({ value: { voice: fish("nova"), speed: 1.25 }, dirty: true });
  });

  it("keeps a voice chosen while the hub refuses the settings' one", async () => {
    const store = await open();
    const hub = fakeHub();
    const put = vi.mocked(hub.put).getMockImplementation()!;
    let refusals = 0;
    vi.mocked(hub.put).mockImplementation(async (k, v) => {
      if (k !== `${LOCAL}nova` || refusals++) return put(k, v);
      chooseVoice("local/nova", fish("newer"), store);
      throw new HubError(400, "no");
    });
    await store.connect(hub);
    await settle();
    expect(shown().agentVoices["local/nova"]).toEqual(fish("newer"));
    expect(kept(hub)).toMatchObject({ [`${LOCAL}nova`]: { voice: fish("newer"), speed: 1.25 }, "voice.moved": true });
  });

  it("stays in Desk's file with a hub that has no state store", async () => {
    const store = await open();
    await store.connect(fakeHub({}, true));
    chooseDefaultVoice(kokoro, store);
    await settle();
    expect(shown().defaultVoice).toEqual(kokoro);
    expect(useSettings.getState().voicesOnHub).toEqual([]);
  });
});

describe("the voices, once moved", () => {
  const moved = async () => {
    const file = fakeFile();
    const hub = fakeHub();
    const store = await open(file);
    await store.connect(hub);
    await settle();
    return { file, hub, store };
  };

  it("come from Desk's file before the hub answers, and once it is read, if that's late", async () => {
    const { file, hub, store } = await moved();
    chooseVoice("local/nova", fish("newer"), store);
    chooseDefaultVoice(kokoro, store);
    addCustomVoice("fish_audio", { id: "mm", name: "Third" }, store);
    await settle();
    const before = shown();
    expect(before.customVoices.fish_audio?.map((v) => v.name)).toEqual(["First", "Second", "Third"]);
    quit();
    const late = new DeskStateStore(file);
    stops.push(followVoiceChoices(late));
    await late.load();
    await settle();
    expect(shown()).toEqual(before);
    hub.setDown(true);
    await late.connect(hub);
    expect(shown()).toEqual(before);
  });

  it("keep an agent's newer voice when its speed is changed before Desk's file is read", async () => {
    const { file, store } = await moved();
    chooseVoice("local/nova", fish("newer"), store);
    await settle();
    quit();
    const slow = new DeskStateStore(file);
    stops.push(followVoiceChoices(slow), moveVoicesToHub(slow));
    setSpeed("local/nova", 0.5, slow);
    chooseDefaultVoice(kokoro, slow);
    await slow.load();
    await settle();
    expect(slow.get(`${LOCAL}nova`)).toEqual({ voice: fish("newer"), speed: 0.5 });
    expect(shown().defaultVoice).toEqual(kokoro);
  });

  it("keep their order when a phone's come without a date and Desk starts again", async () => {
    const { file, hub, store } = await moved();
    for (const id of ["yy", "bb"]) {
      await hub.put(`voice.custom.fish_audio.${id}`, { name: id });
      await store.heard(`voice.custom.fish_audio.${id}`, { name: id });
    }
    await store.connect(hub);
    const order = () => shown().customVoices.fish_audio?.map((v) => v.id);
    expect(order()).toEqual(["zz", "aa", "yy", "bb"]);
    quit();
    await open(file);
    expect(order()).toEqual(["zz", "aa", "yy", "bb"]);
  });

  it("keep each of an agent's voice and speed when the other changes, and clear without deleting", async () => {
    const { hub, store } = await moved();
    chooseVoice("local/nova", null, store);
    setSpeed("hub-example-com/nova", 1.5, store);
    removeCustomVoice("fish_audio", "zz", store);
    await settle();
    expect(kept(hub)).toMatchObject({
      [`${LOCAL}nova`]: { voice: null, speed: 1.25 },
      [`${ACME}nova`]: { voice: kokoro, speed: 1.5 },
      "voice.custom.fish_audio.zz": { removed: true },
    });
    expect(shown().customVoices.fish_audio?.map((v) => v.id)).toEqual(["aa"]);
  });

  it("change in every window, whichever one they're changed in", async () => {
    const { file, hub, store } = await moved();
    const grid = new DeskStateStore(file);
    await grid.load();
    await grid.connect(hub);
    chooseVoice("local/sam", kokoro, grid);
    await settle();
    await store.heard(`${LOCAL}sam`, kept(hub)[`${LOCAL}sam`]);
    expect(shown().agentVoices["local/sam"]).toEqual(kokoro);
    chooseVoice("local/sam", null, store);
    await grid.heard(`${LOCAL}sam`, { voice: null, speed: 0.8 });
    expect(grid.get(`${LOCAL}sam`)).toEqual({ voice: null, speed: 0.8 });
  });

  it("reach this computer's agents' voice notes when a phone changes them, and only then", async () => {
    const has = '# mine\n[llm.speech]\nprovider = "fish_audio"\nmodel = "s2.1-pro"\nvoice = "sam"\n';
    const agents = configs({ nova: '[llm]\nprovider = "claude-code"\n', sam: has });
    const { store } = await moved();
    expect(agents.saveAgentConfig).not.toHaveBeenCalled();
    await store.heard(`${LOCAL}nova`, { voice: fish("phone"), speed: 1.25 });
    await settle();
    expect(agents.speech("nova")).toEqual(fish("phone"));
    await store.heard(`${LOCAL}nova`, { voice: null, speed: 1.25 });
    await settle();
    expect(agents.speech("nova")).toEqual(fish("default"));
    expect(agents.saveAgentConfig).toHaveBeenCalledTimes(2);

    agents.saveAgentConfig.mockClear();
    await store.heard(`${LOCAL}nova`, { voice: null, speed: 0.5 });
    await store.heard(`${ACME}nova`, { voice: fish("phone"), speed: 1 });
    await store.heard(`${LOCAL}nova`, null);
    await store.heard(`${LOCAL}sam`, { voice: fish("sam"), speed: 0.8 });
    await settle();
    expect(agents.agentConfig).toHaveBeenLastCalledWith("sam");
    expect(agents.saveAgentConfig).not.toHaveBeenCalled();
    agents.agentConfig.mockClear();
    chooseVoice("local/sam", fish("chosen here"), store);
    await settle();
    expect(agents.agentConfig).not.toHaveBeenCalled();
  });

  it("reach voice notes at the next connection when they couldn't before", async () => {
    const agents = configs({ nova: "" });
    const { hub, store } = await moved();
    agents.agentConfig.mockRejectedValueOnce(new TypeError("Load failed"));
    await hub.put(`${LOCAL}nova`, { voice: fish("phone"), speed: 1.25 });
    await store.heard(`${LOCAL}nova`, { voice: fish("phone"), speed: 1.25 });
    await settle();
    expect(agents.saveAgentConfig).not.toHaveBeenCalled();
    await store.connect(hub);
    await settle();
    expect(agents.speech("nova")).toEqual(fish("phone"));
    await store.connect(hub);
    await settle();
    expect(agents.saveAgentConfig).toHaveBeenCalledTimes(1);
  });
});
