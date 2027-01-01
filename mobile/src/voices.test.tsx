import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import places from "../../src/voice/cases/place_cases.json";
import speaks from "../../src/voice/cases/voice_for_cases.json";
import { boss, computer, nobody, speech, withLanguages, workspace } from "../dev/data";
import { SharedHub } from "../dev/hub";
import { StubNative } from "../dev/native";
import { RemoteHub } from "../dev/remote";
import { FISH, HubVoices, LIGHTHOUSE } from "../dev/voices";
import { heardIn } from "./hearing";
import type { Page } from "./nav";
import { ownOf, placeAt, spokenIn, type AgentVoice, type Voice, type Voices } from "./voices";

// Each loads the whole app anew.
vi.setConfig({ testTimeout: 20_000 });

const SARAH = "933563129e564b19a115bedd57b7406a";
const MINE = { provider: FISH, id: "f".repeat(32), name: "My own voice" };
const DESK = { place: "computer", agent: "desk" };
const mine = (speed = 1): AgentVoice => ({ ...DESK, voice: { provider: FISH, model: "s2.1-pro", voice: MINE.id }, speed });

let native: StubNative;
let hub: SharedHub;
let stop: () => void = () => undefined;
let playing: () => Promise<void>;
let sounds: { url: string; ends: () => void; paused: boolean }[];

const open = async (page: Page = { page: "sounds", at: "mac/desk" }): Promise<void> => {
  vi.resetModules();
  const [{ App }, { listenToComputers, useComputers }, { followDesks }, { listenToWorkspaces }, { listenToModels }, { push }] = await Promise.all([
    import("./App"),
    import("./computers"),
    import("./live"),
    import("./workspaces"),
    import("./speech"),
    import("./nav"),
  ]);
  stop = followDesks();
  await Promise.all([listenToComputers(), listenToWorkspaces(), listenToModels()]);
  await vi.waitFor(() => expect(useComputers.getState().list).toBeTruthy());
  await act(async () => void render(<App />));
  await act(async () => push(page));
};
const close = (): void => {
  cleanup();
  stop();
  stop = () => undefined;
};
const later = () => act(() => new Promise((resolve) => setTimeout(resolve, 30)));
const press = async (name: string | RegExp): Promise<void> => {
  fireEvent.click(await screen.findByRole("button", { name }));
  await later();
};
const now = async () => within(await screen.findByRole("region", { name: "The voice now" }));
const asked = (route: string) => native.asked.filter((a) => `${a.method} ${a.path}` === route).map((a) => a.body);
const chosen = () => asked("PUT /api/desk/voices/agent");
const adding = async (pasted: string): Promise<void> => {
  fireEvent.change(await screen.findByLabelText("The voice’s link, or its ID"), { target: { value: pasted } });
  await press("Look it up");
};

beforeEach(() => {
  localStorage.clear();
  sounds = [];
  playing = () => Promise.resolve();
  vi.stubGlobal("ResizeObserver", class {
    observe(): void {}
    disconnect(): void {}
  });
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }));
  vi.stubGlobal("Audio", class {
    onended = () => undefined;
    private readonly sound;
    constructor(url: string) {
      this.sound = { url, ends: () => this.onended(), paused: false };
      sounds.push(this.sound);
    }
    play = () => playing();
    pause = () => void (this.sound.paused = true);
  });
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  URL.createObjectURL = () => `blob:${sounds.length}`;
  URL.revokeObjectURL = () => undefined;
  native = new StubNative().install();
  native.speech = { sets: [{ name: "talk", bytes: 1, here: 1, parts: [], step: { type: "ready" }, over: "free" }], network: "free", onDisk: 1, inUse: false, cantLoad: false };
  hub = new SharedHub({ sam: { ...nobody(), bosses: [boss()] } });
  hub.voices.custom = [MINE];
  native.add(computer("mac"), hub.as("sam"));
});
afterEach(() => {
  close();
  vi.unstubAllGlobals();
});

describe("what is shared with Desk and the hub", () => {
  it.each(places)("keeps the voices of $address under $place", ({ address, place }) => expect(placeAt(address)).toBe(place));

  it.each(speaks)("speaks in $name", ({ own, default: standard, speaks }) => {
    const voices = Object.assign(new HubVoices(), { default: standard as Voice, agents: own ? [{ ...DESK, ...(own as { voice: Voice | null; speed: number }) }] : [] }).shown();
    const { voice, speed } = ownOf(voices, DESK.place, DESK.agent);
    expect({ ...spokenIn(voices, voice), ...(speed === 1 ? {} : { speed }) }).toEqual(speaks);
  });

  it("speaks in the phone’s own voice where the default is one it can’t have", () => {
    const voices = Object.assign(new HubVoices(), { default: { provider: "gpt-live", voice: "marin" } }).shown();
    expect(spokenIn(voices, null)).toEqual({ provider: "kokoro" });
  });
});

describe("how an agent sounds", () => {
  it("shows its voice, who makes it and where its words go", async () => {
    hub.voices.agents = [mine(1.25)];
    await open();
    const card = await now();
    expect(card.getByText("My own voice")).toBeDefined();
    expect(card.getByText("Fish Audio · S2.1 Pro · paid")).toBeDefined();
    expect(card.queryByText("Default")).toBeNull();
    expect(card.getByText(/^Fish Audio makes this voice, so the words of .*’s replies go to it, straight from this iPhone or through your computer\.$/)).toBeDefined();
    expect(screen.getByRole("button", { name: "1.25×" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("shows the id of a voice nobody named", async () => {
    hub.voices.agents = [{ ...mine(), voice: { provider: FISH, voice: LIGHTHOUSE } }];
    await open();
    expect((await now()).getByText(LIGHTHOUSE)).toBeDefined();
  });

  it("gives it the voice that is pressed, at its own speed", async () => {
    hub.voices.agents = [{ ...DESK, voice: null, speed: 1.25 }];
    await open();
    expect((await now()).getByText("Default")).toBeDefined();
    await press(/^My own voice/);
    expect(chosen()).toEqual([mine(1.25)]);
    expect(hub.voices.agents).toEqual([mine(1.25)]);
    expect((await now()).getByText("My own voice")).toBeDefined();
    await press("Use the default voice");
    expect(hub.voices.agents).toEqual([{ ...DESK, voice: null, speed: 1.25 }]);
  });

  it("keeps the default for one that presses the default’s own voice", async () => {
    await open();
    await now();
    await press(/^Energetic Male/);
    expect(chosen()).toEqual([{ ...DESK, voice: null, speed: 1 }]);
  });

  it("keeps a speed once the slider is let go", async () => {
    hub.voices.agents = [mine()];
    await open();
    const slider = await screen.findByRole("slider");
    fireEvent.change(slider, { target: { value: "0.8" } });
    fireEvent.change(slider, { target: { value: "0.7" } });
    expect(chosen()).toEqual([]);
    fireEvent.pointerUp(slider);
    fireEvent.blur(slider);
    await later();
    expect(chosen()).toEqual([mine(0.7)]);
  });

  it("keeps a speed that nothing says was let go, as with VoiceOver", async () => {
    hub.voices.agents = [mine()];
    await open();
    fireEvent.change(await screen.findByRole("slider"), { target: { value: "0.8" } });
    await waitFor(() => expect(chosen()).toEqual([mine(0.8)]), { timeout: 3_000 });
  });

  it("keeps a speed that was slid to as the screen is left", async () => {
    hub.voices.agents = [mine()];
    await open();
    fireEvent.change(await screen.findByRole("slider"), { target: { value: "0.8" } });
    await press("Back");
    expect(chosen()).toEqual([mine(0.8)]);
  });

  it("offers no speed for a model that has only its own", async () => {
    await open();
    await press(/^S2\.1 Pro · free/);
    expect(await screen.findByText("This model speaks at normal speed only.")).toBeDefined();
    expect(screen.queryByRole("slider")).toBeNull();
  });

  it("follows what is chosen in Desk", async () => {
    await open();
    await now();
    hub.voices.agents = [mine()];
    act(() => hub.tellAll("voices_changed"));
    await waitFor(async () => expect((await now()).getByText("My own voice")).toBeDefined());
  });

  it("keeps the voices of a workspace’s agents under its address, on the computer that speaks for them", async () => {
    const works = new RemoteHub("works", [{ id: "scout", name: "Scout", default: true }], () => native.cut("works"));
    native.hubs.set("works", works.as());
    native.setWorkspaces({ hubs: [workspace("works", { address: "https://Works.example/desk/" })] });
    await open({ page: "sounds", at: "works/scout" });
    await now();
    await press(/^My own voice/);
    expect(chosen()).toEqual([{ ...mine(), place: "https://works.example", agent: "scout" }]);
  });

  it("tells agents of one name apart by where they are", async () => {
    const works = new RemoteHub("works", [{ id: "desk", name: "Desk", default: true }], () => native.cut("works"));
    native.hubs.set("works", works.as());
    native.setWorkspaces({ hubs: [workspace("works", { address: "https://works.example" })] });
    hub.voices.agents = [mine(1.25)];
    await open({ page: "sounds", at: "works/desk" });
    expect((await now()).getByText("Energetic Male")).toBeDefined();
    await press(/^Sarah/);
    expect(hub.voices.agents).toEqual([mine(1.25), { place: "https://works.example", agent: "desk", voice: { provider: FISH, model: "s2.1-pro", voice: SARAH }, speed: 1 }]);
  });
});

describe("what an agent is heard in", () => {
  const hears = async () => within(await screen.findByRole("region", { name: "What it understands" }));
  const isHeard = (learning: string | null, more = true) => {
    hub.voices.hearing = [{ ...DESK, more, learning }];
    hub.voices.hears = true;
  };
  beforeEach(() => void (native.speech = withLanguages(speech(3, { type: "ready" }), { type: "missing" })));

  it("is what was chosen for it, and what isn’t known counts as not set", () => {
    const voices = (hearing: unknown, hears: unknown = true) => ({ ...new HubVoices().shown(), hearing, hears }) as Voices;
    const english = { more: false, learning: null, isOnlyThere: false, isSent: false };
    const more = { ...english, more: true };
    const cases: [unknown, unknown][] = [
      [undefined, english],
      ["all", english],
      [[null, { ...DESK, agent: "juno", more: true }], english],
      [[{ ...DESK, more: false, learning: "es" }], english],
      [[{ ...DESK, more: "yes" }], english],
      [[{ ...DESK, more: true, learning: null }], more],
      [[{ ...DESK, more: true, learning: "tlh" }], more],
      [[{ ...DESK, more: true, learning: "es" }], { ...more, learning: "Spanish", isSent: true }],
      [[{ ...DESK, more: true, learning: "ja" }], { ...more, learning: "Japanese", isOnlyThere: true, isSent: true }],
    ];
    for (const [hearing, is] of cases) expect(heardIn(voices(hearing), DESK)).toEqual(is);
    expect(heardIn(voices([{ ...DESK, more: true, learning: "es" }], false), DESK)).toEqual({ ...more, learning: "Spanish" });
  });

  it("is English unless something else was chosen, which is done on the computer", async () => {
    await open();
    expect((await hears()).getByText("English")).toBeDefined();
    expect((await hears()).getByText(/^You can choose more languages in Desk on your computer/)).toBeDefined();
    expect((await hears()).queryByRole("button")).toBeNull();
  });

  it("says that only English is understood until the model for more is fetched, by a button with its size", async () => {
    isHeard(null);
    await open();
    expect((await hears()).getByText("More than English")).toBeDefined();
    expect((await hears()).getByText(/You chose this in Desk on your computer\.$/)).toBeDefined();
    expect((await hears()).getByText("Only English is understood until you fetch the model for more languages.")).toBeDefined();
    expect(native.fetched).toEqual([]);
    await press(/^Fetch it: 671\sMB$/);
    expect(native.fetched).toEqual([["languages", "free"]]);
    await act(async () => native.setSpeech({}, { here: 104_900_000 }, "languages"));
    expect((await hears()).getByRole("button", { name: /^Fetching, 104 of 671\sMB$/ })).toBeDefined();
    await act(async () => native.setSpeech({}, { step: { type: "ready" } }, "languages"));
    expect((await hears()).queryByText(/Only English/)).toBeNull();
    expect((await hears()).queryByRole("button")).toBeNull();
  });

  it("says before the tap that fetching it stops the fetching of Desk’s voice", async () => {
    isHeard(null);
    native.speech = withLanguages(speech(1, { type: "fetching" }), { type: "missing" });
    await open();
    const stops = /^Desk’s voice is still being fetched\. If you fetch the model for more languages now, that stops\./;
    expect((await hears()).getByText(stops)).toBeDefined();
    await press(/^Fetch it: 671\sMB$/);
    expect((await hears()).queryByText(stops)).toBeNull();
    const { push } = await import("./nav");
    act(() => push({ page: "voice" }));
    expect(await screen.findByText(/^The model for more languages is still being fetched\. If you fetch Desk’s voice now, that stops\./)).toBeDefined();
  });

  it("says that the model couldn’t be loaded, and has it tried again", async () => {
    isHeard(null);
    native.speech = { ...withLanguages(speech(3, { type: "ready" }), { type: "ready" }), cantLoad: true };
    await open();
    expect((await hears()).getByText("This iPhone couldn’t load the model for more languages, so only English is understood.")).toBeDefined();
    await press("Try again");
    expect(native.fetched).toEqual([["languages", "free"]]);
    expect((await hears()).getByText("It’s tried again as your next conversation starts.")).toBeDefined();
    expect((await hears()).queryByRole("button")).toBeNull();
  });

  it("says where a learner’s words go", async () => {
    isHeard("es");
    await open();
    expect((await hears()).getByText("You’re learning Spanish")).toBeDefined();
    expect((await hears()).getByText(/goes through your computer to OpenAI, which turns it into words\./)).toBeDefined();
    expect((await hears()).getByText(/^This iPhone itself understands only English until/)).toBeDefined();
    hub.voices.hears = false;
    act(() => hub.tellAll("voices_changed"));
    expect(await screen.findByText(/^Add your OpenAI key in Desk on your computer/)).toBeDefined();
    expect((await hears()).getByText(/^Only English is understood until/)).toBeDefined();
  });

  it("offers no model for a language that none of them knows", async () => {
    isHeard("ja");
    await open();
    expect((await hears()).getByText(/This iPhone doesn’t understand Japanese by itself\./)).toBeDefined();
    expect((await hears()).queryByRole("button")).toBeNull();
  });

  it("is told though Desk hasn’t handed its voices over", async () => {
    isHeard(null);
    hub.voices.movedOver = false;
    await open();
    expect((await hears()).getByText("More than English")).toBeDefined();
  });

  it("asks for a newer Desk where that doesn’t share it", async () => {
    hub.voices.hearing = undefined;
    await open();
    expect((await hears()).getByText(/^Update Desk on your computer to talk with .* in more languages here\.$/)).toBeDefined();
  });
});

describe("while the computer can’t be asked", () => {
  it("keeps the last choice, says so, and gives it once", async () => {
    hub.voices.agents = [mine()];
    await open();
    await now();
    act(() => native.set("mac", { link: "asleep" }));
    await press("0.75×");
    await press("1.5×");
    expect((await now()).getByText("Saved on your computer when it’s connected.")).toBeDefined();
    expect(chosen()).toEqual([]);
    act(() => native.set("mac", { link: "online" }));
    await waitFor(() => expect(chosen()).toEqual([mine(1.5)]));
    await waitFor(async () => expect((await now()).queryByText(/^Saved on/)).toBeNull());
    act(() => native.set("mac", { link: "offline" }));
    act(() => native.set("mac", { link: "online" }));
    await later();
    expect(chosen()).toHaveLength(1);
  });

  it("says when a voice that the computer makes is used, and that one of the phone is kept", async () => {
    await open();
    await now();
    act(() => native.set("mac", { link: "asleep" }));
    await press(/^My own voice/);
    expect((await now()).getByText("Used once your computer is connected.")).toBeDefined();
    await press(/^Kokoro/);
    await press(/^Emma/);
    expect((await now()).getByText("Saved on your computer when it’s connected.")).toBeDefined();
  });

  it("says of an agent on the default that a new one waits", async () => {
    await open({ page: "defaultVoice", computer: "mac" });
    await now();
    act(() => native.set("mac", { link: "asleep" }));
    await press(/^Sarah/);
    const { push } = await import("./nav");
    act(() => push({ page: "sounds", at: "mac/desk" }));
    expect((await now()).getByText("Used once your computer is connected.")).toBeDefined();
    await press(/^My own voice/);
    await press(/^Kokoro/);
    await press(/^Emma/);
    expect((await now()).getByText("Saved on your computer when it’s connected.")).toBeDefined();
  });

  it("changes only what the person changed", async () => {
    hub.voices.agents = [mine()];
    await open();
    await now();
    act(() => native.set("mac", { link: "asleep" }));
    await press("1.25×");
    const sarah = { provider: FISH, voice: SARAH };
    hub.voices.agents = [{ ...DESK, voice: sarah, speed: 0.75 }];
    act(() => native.set("mac", { link: "online" }));
    await waitFor(() => expect(chosen()).toEqual([{ ...DESK, voice: sarah, speed: 1.25 }]));
  });

  it("gives a choice made while the one before is on its way", async () => {
    await open();
    await now();
    let takes = (): void => undefined;
    hub.holds.set("PUT /api/desk/voices/agent", new Promise((resolve) => (takes = resolve)));
    await press(/^My own voice/);
    await press(/^Sarah/);
    expect(chosen()).toHaveLength(1);
    takes();
    await waitFor(() => expect(hub.voices.agents[0]?.voice?.voice).toBe(SARAH));
    expect((await now()).getByText("Sarah")).toBeDefined();
    expect((await now()).getByRole("status").textContent).toBe("");
  });

  it("keeps what was chosen since over what was kept", async () => {
    await open();
    await now();
    act(() => native.set("mac", { link: "asleep" }));
    await press(/^My own voice/);
    const { restoreVoices, useVoices } = await import("./voices");
    const scout = { place: "computer", agent: "scout", speed: 0.75 };
    native.saved.set("mac/voiceChoices", JSON.stringify({ agents: { "computer/desk": { ...DESK, voice: { provider: FISH, voice: SARAH }, speed: 1.5 }, "computer/scout": scout } }));
    await act(() => restoreVoices("mac"));
    expect(useVoices.getState().choices.mac).toEqual({ agents: { "computer/desk": mine(1.5), "computer/scout": scout }, refused: {} });
  });

  it("isn’t held up by another that can’t be taken yet", async () => {
    await open({ page: "defaultVoice", computer: "mac" });
    await now();
    hub.fails.set("PUT /api/desk/voices/default", { status: 503, body: { error: "It’s restarting." } });
    await press(/^Sarah/);
    expect((await now()).getByText("Your computer hasn’t taken this yet. Desk keeps trying.")).toBeDefined();
    const { push } = await import("./nav");
    act(() => push({ page: "sounds", at: "mac/desk" }));
    await press(/^My own voice/);
    expect(hub.voices.agents).toEqual([mine()]);
    expect((await now()).getByRole("status").textContent).toBe("");
  });

  it("says anywhere that one wasn’t taken, and still why after a start of the app", async () => {
    await open();
    await now();
    act(() => native.set("mac", { link: "asleep" }));
    await press(/^My own voice/);
    await press("Back");
    hub.fails.set("PUT /api/desk/voices/agent", { status: 409, body: { error: "It is gone.", code: "voice_unknown" } });
    act(() => native.set("mac", { link: "online" }));
    expect(await screen.findByText(/^How .+ sounds wasn’t changed\. Your computer no longer has that voice\. Choose another\.$/)).toBeDefined();
    close();
    await open();
    expect((await now()).getByText("Your computer no longer has that voice. Choose another.")).toBeDefined();
    hub.fails.clear();
    await press(/^Sarah/);
    expect((await now()).queryByText(/no longer has that voice/)).toBeNull();
  });

  it("keeps it across a start of the app, over the voices it last knew", async () => {
    await open();
    await now();
    act(() => native.set("mac", { link: "asleep" }));
    await press(/^My own voice/);
    await waitFor(() => expect(native.saved.get("mac/voices")).toBeDefined());
    close();
    await open();
    expect((await now()).getByText("My own voice")).toBeDefined();
    act(() => native.set("mac", { link: "online" }));
    await waitFor(() => expect(hub.voices.agents).toEqual([mine()]));
    await waitFor(() => expect(JSON.parse(native.saved.get("mac/voiceChoices")!)).toEqual({ agents: {}, refused: {} }));
  });

  it("tries again after an answer that may pass, and gives up on a no", async () => {
    await open();
    await now();
    hub.fails.set("PUT /api/desk/voices/agent", { status: 503, body: { error: "It’s restarting." } });
    await press(/^My own voice/);
    expect((await now()).getByText("Your computer hasn’t taken this yet. Desk keeps trying.")).toBeDefined();
    hub.fails.set("PUT /api/desk/voices/agent", { status: 409, body: { error: "Too many agents have a voice of their own.", code: "too_many" } });
    act(() => native.set("mac", { link: "offline" }));
    act(() => native.set("mac", { link: "online" }));
    expect(await screen.findByText("Too many agents have a voice of their own.")).toBeDefined();
    expect((await now()).getByText("Energetic Male")).toBeDefined();
    expect((await now()).queryByText(/Desk keeps trying/)).toBeNull();
    expect(screen.queryByText(/sounds wasn’t changed/)).toBeNull();
  });

  it("says nothing of a choice on its way", async () => {
    await open();
    await now();
    let takes = (): void => undefined;
    hub.holds.set("PUT /api/desk/voices/agent", new Promise((resolve) => (takes = resolve)));
    await press(/^My own voice/);
    expect((await now()).getByText("My own voice")).toBeDefined();
    expect((await now()).getByRole("status").textContent).toBe("");
    takes();
    await later();
  });
});

describe("why there is nothing to choose", () => {
  it("asks for a computer where there is none", async () => {
    native.computers = [];
    const works = new RemoteHub("works", [{ id: "scout", name: "Scout", default: true }], () => native.cut("works"));
    native.hubs.set("works", works.as());
    native.setWorkspaces({ hubs: [workspace("works")] });
    await open({ page: "sounds", at: "works/scout" });
    expect(await screen.findByText("Connect your computer to use Fish Audio voices.")).toBeDefined();
  });

  it("asks for a newer Desk, and asks an older one nothing", async () => {
    hub.features.delete("desk.phone_voices");
    await open();
    expect(await screen.findByText("Update Desk on your computer to use its voices here.")).toBeDefined();
    expect(native.asked.filter((a) => a.path.startsWith("/api/desk/voices"))).toEqual([]);
  });

  it("gives an older Desk nothing that was chosen before", async () => {
    await open();
    await now();
    act(() => native.set("mac", { link: "asleep" }));
    await press(/^My own voice/);
    hub.features.delete("desk.phone_voices");
    act(() => native.set("mac", { link: "online" }));
    expect(await screen.findByText("Update Desk on your computer to use its voices here.")).toBeDefined();
    act(() => hub.tellAll("sessions_changed"));
    await later();
    expect(chosen()).toEqual([]);
  });

  it("asks for Desk to be opened until it handed its voices over", async () => {
    hub.voices.movedOver = false;
    await open();
    expect(await screen.findByText("Open Desk on your computer once to use its voices here.")).toBeDefined();
  });

  it("reads them again where they couldn’t be read", async () => {
    hub.fails.set("GET /api/desk/voices", { status: 500, body: { error: "It’s restarting." } });
    await open();
    expect(await screen.findByText("Your voices couldn’t be read")).toBeDefined();
    hub.fails.clear();
    await press("Try again");
    expect((await now()).getByText("Energetic Male")).toBeDefined();
  });

  it("says how to add a key", async () => {
    hub.voices.keys.clear();
    await open();
    expect((await now()).getByText(/Until then Desk’s own voice speaks\.$/)).toBeDefined();
    await press(/^Fish Audio/);
    expect(await screen.findByText("Add your Fish Audio key in Desk on your computer: Settings, Voice, Fish Audio.")).toBeDefined();
  });
});

describe("samples", () => {
  it("has a voice made by the computer, and never asks for it as the page", async () => {
    hub.voices.agents = [mine(1.25)];
    await open();
    fireEvent.click((await now()).getByRole("button", { name: "Hear My own voice" }));
    await waitFor(() => expect(sounds).toHaveLength(1));
    expect(JSON.parse(native.sampled[0]!)).toEqual({ ...mine().voice, speed: 1.25 });
    expect(asked("POST /api/desk/voices/sample")).toEqual([]);
    act(() => sounds[0]!.ends());
    await waitFor(async () => expect((await now()).getByRole("button", { name: "Hear My own voice" })).toBeDefined());
  });

  it("plays one at a time, and none once the screen is left", async () => {
    await open();
    await press(/^Kokoro/);
    await press("Hear Emma");
    expect(native.sampled).toEqual(["bf_emma"]);
    await press("Hear Michael");
    expect(sounds.map((s) => s.paused)).toEqual([true, false]);
    await press("Back");
    expect(sounds.map((s) => s.paused)).toEqual([true, true]);
  });

  it("doesn’t play one that comes after it was stopped", async () => {
    let comes = (): void => undefined;
    native.opensSample = new Promise((resolve) => (comes = resolve));
    await open();
    fireEvent.click((await now()).getByRole("button", { name: "Hear Energetic Male" }));
    fireEvent.click(await (await now()).findByRole("button", { name: /^Getting a sample/ }));
    comes();
    await later();
    expect(sounds).toEqual([]);
  });

  it("says why one doesn’t come", async () => {
    hub.voices.refusals.push({ status: 409, body: { error: "It can’t.", code: "no_credit" } });
    await open();
    fireEvent.click((await now()).getByRole("button", { name: "Hear Energetic Male" }));
    expect(await screen.findByText("Fish Audio has no credit left.")).toBeDefined();
  });

  it("says it in the row that was pressed", async () => {
    hub.voices.refusals.push({ status: 429, body: { error: "It can’t.", code: "busy" } });
    await open();
    fireEvent.click(await screen.findByRole("button", { name: "Hear Sarah" }));
    const why = await screen.findByText("Fish Audio is busy right now. Try again in a moment.");
    expect(within(why.closest("li")!).getByRole("button", { name: "Hear Sarah" })).toBeDefined();
    await press("Hear Sarah");
    expect(screen.queryByText(/is busy right now/)).toBeNull();
  });

  it("says so where the phone can’t play one", async () => {
    playing = () => Promise.reject(new Error("not allowed"));
    await open();
    fireEvent.click((await now()).getByRole("button", { name: "Hear Energetic Male" }));
    expect(await screen.findByText("This iPhone couldn’t play it. Try again.")).toBeDefined();
    expect((await now()).getByRole("button", { name: "Hear Energetic Male" })).toBeDefined();
  });

  it("stops as a conversation begins", async () => {
    await open();
    fireEvent.click((await now()).getByRole("button", { name: "Hear Energetic Male" }));
    await waitFor(() => expect(sounds).toHaveLength(1));
    const { startTalking } = await import("./chat");
    await act(async () => void (await startTalking("mac/desk")));
    act(() => native.talks({ phase: "listening" }));
    await waitFor(() => expect(sounds[0]!.paused).toBe(true));
  });

  it("has none during a conversation, nor from a computer that’s away", async () => {
    await open();
    await now();
    const { startTalking } = await import("./chat");
    await act(async () => void (await startTalking("mac/desk")));
    act(() => native.talks({ phase: "listening" }));
    expect(await screen.findByText("You can hear samples once your conversation has ended.")).toBeDefined();
    const hears = async () => ((await now()).getByRole("button", { name: "Hear Energetic Male" }) as HTMLButtonElement).disabled;
    expect(await hears()).toBe(true);
    act(() => native.talks({ phase: "ended", why: "asked" }));
    await waitFor(async () => expect(await hears()).toBe(false));
    act(() => native.set("mac", { link: "asleep" }));
    expect(await hears()).toBe(true);
  });
});

describe("a voice by its id", () => {
  const add = { page: "addVoice", computer: "mac", for: "mac/desk" } as const;
  /** Leaves for `page` while a voice is added; what lets the add end. */
  const leftWhileAdding = async (page?: Page, whose: string = add.for, name?: string): Promise<() => void> => {
    await open(page);
    const { push } = await import("./nav");
    await act(async () => push({ ...add, for: whose }));
    await adding(LIGHTHOUSE);
    if (name !== undefined) fireEvent.change(screen.getByLabelText("What to call it"), { target: { value: name } });
    let takes = (): void => undefined;
    hub.holds.set("POST /api/desk/voices/custom", new Promise((resolve) => (takes = resolve)));
    await press("Add voice");
    await press("Back");
    return () => takes();
  };

  it("is looked up, heard, added under a name and given to the agent", async () => {
    await open(add);
    await adding(`https://fish.audio/m/${LIGHTHOUSE}/`);
    expect(await screen.findByText("Low and unhurried")).toBeDefined();
    expect(sounds).toHaveLength(1);
    fireEvent.change(screen.getByLabelText("What to call it"), { target: { value: "Harbour" } });
    await press("Add voice");
    expect(asked("POST /api/desk/voices/custom")).toEqual([{ provider: FISH, id: LIGHTHOUSE, name: "Harbour" }]);
    await waitFor(() => expect(hub.voices.agents).toEqual([{ ...DESK, voice: { provider: FISH, model: "s2.1-pro", voice: LIGHTHOUSE }, speed: 1 }]));
    expect(screen.queryByLabelText("The voice’s link, or its ID")).toBeNull();
  });

  it("has the name of the voice that was looked up last, unless one was typed", async () => {
    hub.voices.known.set(SARAH, { state: "found", name: "Second voice" });
    const name = async () => ((await screen.findByLabelText("What to call it")) as HTMLInputElement).value;
    await open(add);
    await adding(LIGHTHOUSE);
    expect(await name()).toBe("Lighthouse keeper");
    await adding(SARAH);
    expect(await name()).toBe("Second voice");
    fireEvent.change(screen.getByLabelText("What to call it"), { target: { value: "Harbour" } });
    await adding(LIGHTHOUSE);
    expect(await name()).toBe("Harbour");
  });

  it("keeps its name where they already have it", async () => {
    hub.voices.known.set(MINE.id, { state: "found", name: "Its name there" });
    await open(add);
    await adding(MINE.id);
    expect(await screen.findByText("You already have this voice.")).toBeDefined();
    await press("Use it");
    await waitFor(() => expect(hub.voices.agents).toEqual([mine()]));
    expect(hub.voices.custom.map((c) => c.name)).toEqual([MINE.name]);
  });

  it("is given to the agent though the screen is left while it is added", async () => {
    const takes = await leftWhileAdding();
    takes();
    await waitFor(() => expect(hub.voices.agents[0]?.voice?.voice).toBe(LIGHTHOUSE));
    await later();
    expect(screen.getByRole("heading", { name: /^How .+ sounds$/ })).toBeDefined();
  });

  it("isn’t given to the agent if another was chosen while it was added", async () => {
    const takes = await leftWhileAdding();
    await press(/^Sarah/);
    await press("1.25×");
    takes();
    await waitFor(() => expect(hub.voices.custom.map((c) => c.id)).toContain(LIGHTHOUSE));
    await later();
    expect(hub.voices.agents).toEqual([{ ...DESK, voice: { provider: FISH, model: "s2.1-pro", voice: SARAH }, speed: 1.25 }]);
  });

  it("isn’t given to the agent if the default voice was chosen while it was added", async () => {
    hub.voices.agents = [mine()];
    const takes = await leftWhileAdding();
    await press("Use the default voice");
    takes();
    await waitFor(() => expect(hub.voices.custom.map((c) => c.id)).toContain(LIGHTHOUSE));
    await later();
    expect(hub.voices.agents).toEqual([{ ...DESK, voice: null, speed: 1 }]);
  });

  it("knows of each computer apart whether another was chosen since", async () => {
    await open();
    const { chooseVoice, noVoiceSince } = await import("./voices");
    const [isLatest, isLatestThere] = [noVoiceSince("mac", DESK), noVoiceSince("server", DESK)];
    act(() => chooseVoice("mac", { ...DESK, voice: null }));
    expect([isLatest(), isLatestThere()]).toEqual([false, true]);
    await later();
  });

  it("is called by its provider’s name where it wasn’t added and has no other", async () => {
    hub.fails.set("POST /api/desk/voices/custom", { status: 200, body: { state: "not-found" } });
    const takes = await leftWhileAdding(undefined, add.for, " ");
    takes();
    expect(await screen.findByText(/^“Lighthouse keeper” wasn’t added\./)).toBeDefined();
  });

  it("is given to the agent if only its speed was chosen meanwhile", async () => {
    const takes = await leftWhileAdding();
    await press("1.25×");
    takes();
    await waitFor(() => expect(hub.voices.agents).toEqual([{ ...DESK, voice: { provider: FISH, model: "s2.1-pro", voice: LIGHTHOUSE }, speed: 1.25 }]));
  });

  it("doesn’t become the default if another did while it was added", async () => {
    const takes = await leftWhileAdding({ page: "defaultVoice", computer: "mac" }, "default");
    await press(/^Sarah/);
    takes();
    await waitFor(() => expect(hub.voices.custom.map((c) => c.id)).toContain(LIGHTHOUSE));
    await later();
    expect(hub.voices.default?.voice).toBe(SARAH);
  });

  it.each([
    [{ status: 429, body: { error: "It can’t.", code: "daily_limit" } }, /^“Lighthouse keeper” wasn’t added\. This phone has reached today’s limit/],
    [{ status: 200, body: { state: "not-found" } }, /^“Lighthouse keeper” wasn’t added\. Fish Audio has no voice with that id\./],
  ])("says that it wasn’t added though the screen was left", async (answer, words) => {
    hub.fails.set("POST /api/desk/voices/custom", answer);
    const takes = await leftWhileAdding();
    takes();
    expect(await screen.findByText(words)).toBeDefined();
    expect(hub.voices.agents).toEqual([]);
  });

  it("isn’t heard once the screen is left while it is looked up", async () => {
    let answers = (): void => undefined;
    hub.holds.set("POST /api/desk/voices/lookup", new Promise((resolve) => (answers = resolve)));
    await open(add);
    await adding(LIGHTHOUSE);
    await press("Back");
    answers();
    await later();
    expect(native.sampled).toEqual([]);
  });

  it("becomes the default where that was chosen", async () => {
    await open({ ...add, for: "default" });
    await adding(LIGHTHOUSE);
    await press("Add voice");
    await waitFor(() => expect(hub.voices.default?.voice).toBe(LIGHTHOUSE));
    expect(chosen()).toEqual([]);
  });

  it("can’t be added unless it speaks", async () => {
    hub.voices.refusals.push({ status: 409, body: { error: "It can’t.", code: "no_access" } });
    await open(add);
    await adding(LIGHTHOUSE);
    expect(await screen.findByText("Fish Audio found that voice but couldn’t speak with it. Your Fish Audio key can’t use that voice.")).toBeDefined();
    expect((screen.getByRole("button", { name: "Add voice" }) as HTMLButtonElement).disabled).toBe(true);
    await press("Hear it again");
    expect((screen.getByRole("button", { name: "Add voice" }) as HTMLButtonElement).disabled).toBe(false);
    expect(asked("POST /api/desk/voices/lookup")).toHaveLength(1);
  });

  it.each([
    [{ state: "not-found" } as const, "Fish Audio has no voice with that id. Check it, and that it’s shared with your account if it’s private."],
    [{ state: "key-refused", message: "It is private." } as const, "Your Fish Audio key can’t read that voice: It is private."],
    [{ state: "failed", message: "Fish Audio didn’t answer." } as const, "Fish Audio didn’t answer."],
  ])("says why it isn’t found: $state", async (lookup, words) => {
    hub.voices.known.set(LIGHTHOUSE, lookup);
    await open(add);
    await adding(LIGHTHOUSE);
    expect(await screen.findByText(words)).toBeDefined();
    expect(native.sampled).toEqual([]);
  });

  it("can’t be added where its sample was stopped before it came", async () => {
    let comes = (): void => undefined;
    native.opensSample = new Promise((resolve) => (comes = resolve));
    await open(add);
    await adding(LIGHTHOUSE);
    const { stopSample } = await import("./sample");
    act(stopSample);
    comes();
    await later();
    expect((screen.getByRole("button", { name: "Add voice" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("is asked for again when what was pasted changes", async () => {
    await open(add);
    await adding(LIGHTHOUSE);
    fireEvent.change(screen.getByLabelText("The voice’s link, or its ID"), { target: { value: SARAH } });
    expect(screen.queryByRole("button", { name: "Add voice" })).toBeNull();
    expect(sounds[0]!.paused).toBe(true);
  });

  it("needs the computer", async () => {
    await open(add);
    await screen.findByLabelText("The voice’s link, or its ID");
    act(() => native.set("mac", { link: "asleep" }));
    expect(await screen.findByText("Your computer isn’t connected. Connect it to add a voice.")).toBeDefined();
  });
});

describe("the voices in the settings", () => {
  it("lets one go, which agents keep that use it", async () => {
    await open({ page: "voice" });
    await press("Remove My own voice");
    expect(await screen.findByText("Agents that use it keep it.")).toBeDefined();
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Remove it" }));
    await later();
    expect(hub.voices.custom).toEqual([]);
    await waitFor(() => expect(screen.queryByText("My own voice")).toBeNull());
  });

  it("say who is sent the agents’ words", async () => {
    await open({ page: "voice" });
    expect(await screen.findByText("Fish Audio makes voices for your agents, so the words of those agents’ replies go to it, straight from this iPhone or through your computer.")).toBeDefined();
    hub.voices.default = { provider: "kokoro" };
    act(() => hub.tellAll("voices_changed"));
    expect(await screen.findByText("Your agents’ voices are made on this iPhone. Nothing is sent.")).toBeDefined();
  });

  it("sets the default", async () => {
    await open({ page: "voice" });
    await press(/^Default voice/);
    await press(/^Sarah/);
    await waitFor(() => expect(hub.voices.default).toEqual({ provider: FISH, model: "s2.1-pro", voice: SARAH }));
  });

  it("has the computer that is chosen speak for workspaces", async () => {
    const works = new RemoteHub("works", [{ id: "scout", name: "Scout", default: true }], () => native.cut("works"));
    native.hubs.set("works", works.as());
    native.setWorkspaces({ hubs: [workspace("works")] });
    native.add(computer("server", { name: "build-server" }), new SharedHub({ sam: nobody() }).as("sam"));
    await open({ page: "voice" });
    const { startTalking } = await import("./chat");
    const speaks = async () => {
      await act(async () => void (await startTalking("works/scout")));
      act(() => native.talks({ phase: "ended", why: "asked" }));
      await later();
      return native.speaker;
    };
    expect(await speaks()).toBe("mac");
    await press("build-server");
    expect(await speaks()).toBe("server");
    act(() => native.set("server", { link: "removed" }));
    await later();
    expect(await speaks()).toBe("mac");
  });
});

it("says who is sent an agent’s words before the first conversation", async () => {
  await open({ page: "talk", at: "mac/desk" });
  expect(await screen.findByText(/^Fish Audio makes .* voice, so the words of .* replies go to it, straight from this iPhone or through your computer\.$/)).toBeDefined();
});
