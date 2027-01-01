import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChat } from "../chat/store";
import type { HubAccount } from "../chat/types";
import { fakeFile, fakeHub } from "../restore/testing";
import { DeskStateStore } from "../restore/store";
import { useSettings } from "../settings/store";
import { followVoiceChoices, moveVoicesToHub, VOICE_PREFIX } from "./choices";
import { forgetHearingOf, shareHearing } from "./hearing";

vi.mock("../platform", async (original) => ({
  ...(await original<typeof import("../platform")>()),
  invoke: vi.fn(() => Promise.resolve()),
}));

const acme = { id: "hub-example-com", url: "https://Hub.Example.com/", revision: "1" } as HubAccount;
const other = { id: "other-example-com", url: "https://other.example.com:8443", revision: "1" } as HubAccount;
const NOVA = "voice.hearing.computer/nova";
const SAM = "voice.hearing.computer/sam";
const THEIRS = "voice.hearing.https://hub.example.com/nova";
const KIT = "voice.hearing.https://other.example.com:8443/kit";
const ON = { more: true, learning: null };
const PT = { more: true, learning: "pt-BR" };
const OFF = { more: false, learning: null };

const hearing = (hub: { kept: Map<string, { value: unknown }> }) =>
  Object.fromEntries([...hub.kept].flatMap(([k, e]) => (k.startsWith("voice.hearing.") ? [[k, e.value]] : [])));
const puts = (hub: ReturnType<typeof fakeHub>) => vi.mocked(hub.put).mock.calls.map(([k]) => k).filter((k) => k.startsWith("voice.hearing."));
const settle = () => vi.advanceTimersByTimeAsync(1000);

const stops: (() => void)[] = [];
/** Desk's main window started on `file`, before its hub answers. */
const open = async (file = fakeFile()) => {
  const store = new DeskStateStore(file);
  void store.register(VOICE_PREFIX);
  await store.load();
  stops.push(shareHearing(store));
  return store;
};
const quit = () => stops.splice(0).forEach((stop) => stop());
/** `open`, and its hub answering. */
const connected = async (file = fakeFile(), hub = fakeHub()) => {
  const store = await open(file);
  await store.connect(hub);
  await settle();
  return { file, hub, store };
};

const settings = (more: Partial<ReturnType<typeof useSettings.getState>> = {}) =>
  useSettings.setState({
    multilingual: ["local/nova", "hub-example-com/nova", "other-example-com/kit"],
    learning: { "hub-example-com/nova": "pt-BR", "local/sam": "fr" },
    agentVoices: {},
    voiceSpeeds: {},
    customVoices: {},
    voicesOnHub: [],
    loaded: true,
    ...more,
  });
const choose = (more: Partial<ReturnType<typeof useSettings.getState>>) => useSettings.setState(more);

beforeEach(() => {
  vi.useFakeTimers();
  settings();
  useChat.setState({ hubs: [acme], hubsRead: true });
});
afterEach(() => {
  quit();
  vi.useRealTimers();
});

describe("sharing what agents are heard in", () => {
  it("gives the hub what the settings hold, which it leaves as they were", async () => {
    const { multilingual, learning } = useSettings.getState();
    const { hub } = await connected();
    expect(hearing(hub)).toEqual({ [NOVA]: ON, [THEIRS]: PT });
    expect(useSettings.getState().multilingual).toBe(multilingual);
    expect(useSettings.getState().learning).toBe(learning);
    expect(useSettings.getState().voicesOnHub).toEqual([]);
  });

  it("waits for the settings to be read", async () => {
    const hub = fakeHub({ [NOVA]: ON });
    settings({ loaded: false, multilingual: [], learning: {} });
    await connected(fakeFile(), hub);
    expect(hub.put).not.toHaveBeenCalled();
    settings();
    await settle();
    expect(hearing(hub)).toEqual({ [NOVA]: ON, [THEIRS]: PT });
    expect(puts(hub)).toEqual([THEIRS]);
  });

  it("gives each later change, and writes off as off", async () => {
    const { hub } = await connected();
    choose({ multilingual: ["local/nova", "local/sam", "hub-example-com/nova"] });
    await settle();
    expect(hearing(hub)).toEqual({ [NOVA]: ON, [SAM]: { more: true, learning: "fr" }, [THEIRS]: PT });
    choose({ learning: {} });
    await settle();
    expect(hearing(hub)).toMatchObject({ [SAM]: ON, [THEIRS]: ON });
    choose({ multilingual: [] });
    await settle();
    expect(hearing(hub)).toEqual({ [NOVA]: OFF, [SAM]: OFF, [THEIRS]: OFF });
  });

  it("shares no language for an agent heard in English alone", async () => {
    const { hub } = await connected();
    choose({ multilingual: ["local/nova"] });
    await settle();
    expect(useSettings.getState().learning["hub-example-com/nova"]).toBe("pt-BR");
    expect(hearing(hub)).toEqual({ [NOVA]: ON, [THEIRS]: OFF });
  });

  it("gives one turned off while the hub was away once it is back", async () => {
    const { hub, store } = await connected();
    hub.setDown(true);
    choose({ multilingual: [], learning: {} });
    await settle();
    expect(hearing(hub)).toMatchObject({ [THEIRS]: PT });
    hub.setDown(false);
    await store.connect(hub);
    await settle();
    expect(hearing(hub)).toEqual({ [NOVA]: OFF, [THEIRS]: OFF });
  });

  it("gives one turned off while the hub was away, though Desk was quit since", async () => {
    const { file, hub } = await connected();
    quit();
    choose({ multilingual: [], learning: {} });
    await connected(file, hub);
    expect(hearing(hub)).toEqual({ [NOVA]: OFF, [THEIRS]: OFF });
  });

  it("turns off what the hub has on and Desk's file knows nothing of", async () => {
    choose({ multilingual: [], learning: {} });
    const { hub } = await connected(fakeFile(), fakeHub({ [NOVA]: PT, [KIT]: PT }));
    expect(hearing(hub)).toEqual({ [NOVA]: OFF, [KIT]: OFF });
  });

  it("keeps an off chosen while the hub is away from Desk's start, over what the hub says then", async () => {
    const { file, hub } = await connected();
    quit();
    choose({ multilingual: ["local/nova"] });
    hub.setDown(true);
    const store = await open(file);
    await store.connect(hub);
    await settle();
    expect(file.entries[THEIRS]).toMatchObject({ value: OFF, dirty: true });
    quit();
    hub.setDown(false);
    hub.kept.set(THEIRS, { value: ON, updatedAt: "t99" });
    await connected(file, hub);
    expect(hearing(hub)).toEqual({ [NOVA]: ON, [THEIRS]: OFF });
  });

  it("keeps a language taken away before the hub is read, and leaves a new one until then", async () => {
    const { file, hub } = await connected();
    quit();
    choose({ learning: { "local/nova": "es" } });
    const store = await open(file);
    await settle();
    expect(file.entries[THEIRS]).toMatchObject({ value: ON, dirty: true });
    expect(file.entries[NOVA]).toMatchObject({ value: ON, dirty: false });
    await store.connect(hub);
    await settle();
    expect(hearing(hub)).toEqual({ [NOVA]: { more: true, learning: "es" }, [THEIRS]: ON });
  });

  it("takes away a language put back on at the hub", async () => {
    const { hub, store } = await connected();
    choose({ learning: {} });
    await settle();
    await hub.put(THEIRS, PT);
    await store.heard(THEIRS, PT);
    await settle();
    expect(hearing(hub)).toMatchObject({ [THEIRS]: ON });
  });

  it("gives a workspace's agents once it is connected", async () => {
    const { hub } = await connected();
    expect(hearing(hub)).not.toHaveProperty([KIT]);
    useChat.setState({ hubs: [acme, other] });
    await settle();
    expect(hearing(hub)).toMatchObject({ [KIT]: ON });
  });

  it("turns off a workspace that is disconnected, and shares it again once it is back", async () => {
    const { hub } = await connected();
    useChat.getState().setHubs([]);
    await settle();
    expect(hearing(hub)).toEqual({ [NOVA]: ON, [THEIRS]: OFF });
    useChat.setState({ hubs: [acme] });
    await settle();
    expect(hearing(hub)).toEqual({ [NOVA]: ON, [THEIRS]: PT });
  });

  it("turns off a workspace's former address", async () => {
    const { hub } = await connected();
    useChat.setState({ hubs: [{ ...acme, url: "https://new.example.com" }] });
    await settle();
    expect(hearing(hub)).toEqual({ [NOVA]: ON, [THEIRS]: OFF, "voice.hearing.https://new.example.com/nova": PT });
  });

  it("turns no workspace off before the list of hubs has been read", async () => {
    useChat.setState({ hubs: [], hubsRead: false });
    const { hub, store } = await connected(fakeFile(), fakeHub({ [THEIRS]: PT }));
    expect(hearing(hub)).toEqual({ [NOVA]: ON, [THEIRS]: PT });
    useChat.getState().setHubs([]);
    await store.connect(hub);
    await settle();
    expect(hearing(hub)).toEqual({ [NOVA]: ON, [THEIRS]: OFF });
  });

  it("forgets a removed agent's, which doesn't come back", async () => {
    const { file, hub, store } = await connected();
    forgetHearingOf("nova", store);
    await settle();
    expect(useSettings.getState().multilingual).toEqual(["hub-example-com/nova", "other-example-com/kit"]);
    expect(useSettings.getState().learning).toEqual({ "hub-example-com/nova": "pt-BR", "local/sam": "fr" });
    expect(hearing(hub)).toEqual({ [THEIRS]: PT });
    await store.connect(hub);
    quit();
    await connected(file, hub);
    expect(hearing(hub)).toEqual({ [THEIRS]: PT });
  });

  it("writes nothing when nothing differs", async () => {
    const { file, hub, store } = await connected();
    await store.connect(hub);
    choose({ multilingual: [...useSettings.getState().multilingual].reverse() });
    await settle();
    quit();
    await connected(file, hub);
    expect(puts(hub)).toEqual([NOVA, THEIRS]);
  });

  it("gives a hub that couldn't take it at the next connection", async () => {
    const hub = fakeHub();
    vi.mocked(hub.put).mockRejectedValueOnce(new TypeError("Load failed"));
    const { store } = await connected(fakeFile(), hub);
    await store.connect(hub);
    await settle();
    expect(hearing(hub)).toEqual({ [NOVA]: ON, [THEIRS]: PT });
  });

  it("gives a hub with no state store everything once it has one", async () => {
    const old = fakeHub({}, true);
    const { store } = await connected(fakeFile(), old);
    expect(old.put).not.toHaveBeenCalled();
    const hub = fakeHub();
    await store.connect(hub);
    await settle();
    expect(hearing(hub)).toEqual({ [NOVA]: ON, [THEIRS]: PT });
  });

  it("turns off again what is put back on at the hub, and answers nothing else there", async () => {
    const { hub, store } = await connected();
    choose({ multilingual: ["local/nova"] });
    await settle();
    await hub.put(THEIRS, PT);
    await store.heard(THEIRS, PT);
    await settle();
    expect(hearing(hub)).toMatchObject({ [THEIRS]: OFF });
    vi.mocked(hub.put).mockClear();
    await store.heard(NOVA, OFF);
    await settle();
    expect(hub.put).not.toHaveBeenCalled();
  });

  it("changes nothing of how voices are moved", async () => {
    settings({ agentVoices: { "local/nova": { provider: "kokoro", voice: "af_heart" } } });
    const store = await open();
    stops.push(followVoiceChoices(store), moveVoicesToHub(store));
    const hub = fakeHub();
    await store.connect(hub);
    await settle();
    expect(hub.kept.get("voice.moved")?.value).toBe(true);
    expect(hub.kept.get("voice.agent.computer/nova")?.value).toEqual({ voice: { provider: "kokoro", voice: "af_heart" }, speed: 1 });
    expect(useSettings.getState().voicesOnHub).toEqual(["local"]);
    expect(hearing(hub)).toEqual({ [NOVA]: ON, [THEIRS]: PT });
  });
});
