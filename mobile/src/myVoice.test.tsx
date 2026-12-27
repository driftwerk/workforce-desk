import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computer, nobody, speech, verdict, withMine } from "../dev/data";
import { SharedHub } from "../dev/hub";
import { NOT_TAUGHT, StubNative } from "../dev/native";
import type { Everyone, MyVoice } from "./native";

let native: StubNative;
let stop: () => void;

const over = () => within(document.querySelector<HTMLElement>(".over")!);
const button = (name: string | RegExp) => over().getByRole("button", { name });
const press = (name: string | RegExp): boolean => fireEvent.click(button(name));
const heading = (name: string | RegExp) => over().findByRole("heading", { name });
const TAUGHT: MyVoice = { ...NOT_TAUGHT, isWanted: true, taughtAt: Math.floor(Date.now() / 1000) };
const PASSED: MyVoice = { ...TAUGHT, setups: [{ setup: { spot: "hand", route: "phone", mode: "standard" }, made: TAUGHT.taughtAt!, verdict: verdict(0, 2) }] };

const open = async (mine: MyVoice): Promise<void> => {
  native.mine = mine;
  vi.resetModules();
  const [{ App }, computers, workspaces, models, voice, { push }, { followDesks }] = await Promise.all([
    import("./App"),
    import("./computers"),
    import("./workspaces"),
    import("./speech"),
    import("./myVoice"),
    import("./nav"),
    import("./live"),
  ]);
  stop = followDesks();
  await Promise.all([computers.listenToComputers(), workspaces.listenToWorkspaces(), models.listenToModels(), voice.listenToMyVoice()]);
  await vi.waitFor(() => expect(computers.useComputers.getState().list && voice.useMyVoice.getState().mine).toBeTruthy());
  await act(async () => void render(<App />));
  await act(async () => push({ page: "myVoice" }));
  await waitFor(() => expect(document.querySelector(".over")).not.toBeNull());
};
/** Has the next recording go on until it is ended here. */
const holdsOn = (): { ends: () => Promise<void>; fails: (why: string) => Promise<void> } => {
  let [ends, fails] = [() => undefined as void, (_: string) => undefined as void];
  native.records = new Promise((resolve, reject) => {
    ends = resolve;
    fails = reject;
  });
  return { ends: () => act(async () => ends()), fails: (why) => act(async () => fails(why)) };
};

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("ResizeObserver", class {
    observe(): void {}
    disconnect(): void {}
  });
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }));
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  Element.prototype.scrollIntoView ??= () => undefined;
  native = new StubNative().install();
  native.speech = withMine(speech(3, { type: "ready" }), { type: "ready" });
  native.add(computer("mac"), new SharedHub({ sam: nobody() }).as("sam"));
});
afterEach(() => {
  cleanup();
  stop();
  vi.unstubAllGlobals();
});

describe("teaching Desk the person’s voice", () => {
  it("shows the size of what tells voices apart before it is fetched", async () => {
    native.speech = withMine(speech(3, { type: "ready" }), { type: "missing" });
    await open(NOT_TAUGHT);
    expect(await heading(/^Desk needs to fetch what tells voices apart: 108\sMB$/)).toBeDefined();
    expect(over().queryByRole("button", { name: "Start" })).toBeNull();
    press("Fetch it");
    await waitFor(() => expect(native.fetched).toEqual([["myVoice", "free"]]));
  });

  it("says plainly, before anything is read, what it still gets wrong", async () => {
    await open(NOT_TAUGHT);
    expect(over().getByText(/Even there it can mishear you, take in a few words from somebody close by, or miss something you say without telling you, most of all over loud music\.$/)).toBeDefined();
  });

  it("reads five passages, and learns the voice after the last by itself", async () => {
    await open(NOT_TAUGHT);
    press("Start");
    const titles = ["Somewhere quiet, up close", "At arm’s length", "Short commands", "With some noise, up close", "With some noise, at arm’s length"];
    for (const title of titles) {
      await heading(title);
      press("Record this");
    }
    expect(await over().findByRole("button", { name: "Only me" })).toHaveProperty("ariaPressed", "true");
    expect(native.mineAsked).toEqual(["teach quiet-close", "teach quiet-far", "teach commands", "teach room-close", "teach room-far", "learn"]);
    expect(over().getByText("Until it passes a test, Desk hears everyone, and says so.")).toBeDefined();
  });

  it("says what to do about a passage it can’t use, and asks for the same again", async () => {
    await open(NOT_TAUGHT);
    press("Start");
    const recording = holdsOn();
    press("Record this");
    expect(await over().findByText("25 seconds left")).toBeDefined();
    await recording.fails("Desk heard no speech. Read the passage again.");
    expect(await over().findByText("Desk heard no speech. Read the passage again.")).toBeDefined();
    expect(over().getByRole("heading", { name: "Somewhere quiet, up close" })).toBeDefined();
  });

  it("stops at once, and keeps what was read before", async () => {
    await open({ ...NOT_TAUGHT, steps: ["quiet-close"] });
    holdsOn();
    press("Record this");
    fireEvent.click(await over().findByRole("button", { name: "Stop" }));
    expect(await over().findByText("Stopped. Record it again when you’re ready.")).toBeDefined();
    expect(over().getByText("Passage 2 of 5")).toBeDefined();
  });

  it("leads to the settings where Desk may not use the microphone", async () => {
    await open({ ...NOT_TAUGHT, steps: ["quiet-close"] });
    const recording = holdsOn();
    press("Record this");
    await over().findByText("25 seconds left");
    await recording.fails("notAllowed");
    fireEvent.click(await over().findByRole("button", { name: "Open Settings" }));
    await waitFor(() => expect(native.settingsOpened).toBe(1));
  });

  it("turns the microphone off as the person leaves", async () => {
    await open(NOT_TAUGHT);
    press("Start");
    holdsOn();
    press("Record this");
    await over().findByText("25 seconds left");
    press("Back");
    await waitFor(() => expect(native.mine.doing.type).toBe("nothing"));
  });

  it("says so if what it knew can’t be read any more", async () => {
    await open({ ...NOT_TAUGHT, isLost: true });
    expect(over().getByText(/^Desk can’t read what it knew of your voice any more/)).toBeDefined();
    expect(button("Start")).toBeDefined();
  });

  it("can’t be read while the phone is locked", async () => {
    await open({ ...NOT_TAUGHT, isRead: false });
    expect(await heading("Unlock your iPhone")).toBeDefined();
  });
});

describe("testing where the phone is", () => {
  it("asks for each part, then for more of what it wasn’t heard reading often enough", async () => {
    native.verdict = verdict(0, 2);
    await open(TAUGHT);
    press("Test it in your hand");
    for (const title of ["Say nothing", "Say nothing, with music on", "Read these aloud, with the music off", "Read these aloud, with music on", "Read these aloud, with music on"]) {
      await heading(title);
      await waitFor(() => expect(over().queryByRole("button", { name: /^Record/ })).not.toBeNull());
      const before = native.mineAsked.length;
      press(/^Record/);
      await waitFor(() => expect(native.mineAsked.length).toBe(before + 1));
      await waitFor(() => expect(native.mine.doing.type).toBe("nothing"));
    }
    await heading("Desk heard you often enough");
    expect(over().getByText("Heard you 110 times. That’s often enough to be sure.")).toBeDefined();
    fireEvent.click(await over().findByRole("button", { name: "See the result" }));
    const card = within(await over().findByRole("region", { name: "In your hand" }));
    expect(card.getByText("Passed")).toBeDefined();
    expect(card.getByText(/1 of the 24 sentences you read didn’t come through\.$/)).toBeDefined();
    expect(card.getByText(/^9 of 118 \(7.6%/)).toBeDefined();
    expect(card.getByText("0 of 124 (0%, could be up to 2.4%)")).toBeDefined();
    expect(native.mineAsked).toEqual(["listen quiet", "listen quiet-over-music", "listen read", "listen read-over-music", "listen read-over-music", "measure"]);
  });

  it("keeps what was recorded where only its result was stopped", async () => {
    await open({ ...TAUGHT, test: { setup: PASSED.setups[0]!.setup, parts: ["quiet", "quiet-over-music", "read", "read-over-music"], heard: { trials: 110, more: 0, next: null } } });
    const { fails } = holdsOn();
    press("See the result");
    await over().findByText(/^Desk works through all it heard/);
    await fails("cancelled");
    expect(await over().findByText("Stopped. What you recorded is kept: press See the result when you’re ready.")).toBeDefined();
    expect(button("See the result")).toBeDefined();
  });

  it("says what didn’t pass, with its numbers", async () => {
    await open({ ...TAUGHT, setups: [{ setup: { spot: "car", route: "bluetooth", mode: "without" }, made: TAUGHT.taughtAt!, verdict: verdict(6, 14) }] });
    const card = within(over().getByRole("region", { name: "In your car, with the sound on Bluetooth" }));
    expect(card.getByText("Didn’t pass")).toBeDefined();
    expect(card.getByText("Desk missed you too often, and took others for you too often.")).toBeDefined();
    expect(card.getByText(/^14 of 380 \(3.7%/)).toBeDefined();
  });

  it("doesn’t pass where too much of what the person says would be lost, and offers to hold to talk", async () => {
    await open({ ...TAUGHT, setups: [{ ...PASSED.setups[0]!, verdict: verdict(0, 2, 7) }] });
    const card = within(over().getByRole("region", { name: "In your hand" }));
    expect(card.getByText("Didn’t pass")).toBeDefined();
    expect(card.getByText(/more than 1 in 10 of the things you said didn’t come through\. Hold to talk here instead\.$/)).toBeDefined();
    expect(card.getByText(/^7 of 24 \(29%/)).toBeDefined();
  });

  it("is never done as the person drives", async () => {
    await open({ ...TAUGHT, spot: "car" });
    press("Test it in your car");
    const parked = "Do this parked, never while you drive.";
    expect(await over().findByText(parked)).toBeDefined();
    press("Record it");
    expect(await over().findByText("Say nothing, with music on")).toBeDefined();
    expect(over().getByText(parked)).toBeDefined();
  });
});

describe("whom Desk listens to", () => {
  it("goes by the microphone mode the person has iOS use, and its tests are its own", async () => {
    await open(PASSED);
    const { ends } = holdsOn();
    press("Turn on Voice Isolation");
    expect(await over().findByText("Choose Voice Isolation in what your iPhone shows.")).toBeDefined();
    expect(button("Test it in your hand")).toHaveProperty("disabled", true);
    await ends();
    expect(await over().findByText(/It was on when Desk last listened/)).toBeDefined();
    expect(button("Change it")).toBeDefined();
    cleanup();
    await open({ ...PASSED, setups: [...PASSED.setups, { ...PASSED.setups[0]!, setup: { spot: "hand", route: "phone", mode: "voiceIsolation" } }] });
    expect(over().getByRole("region", { name: "In your hand, with Voice Isolation" })).toBeDefined();
    expect(over().getByRole("region", { name: "In your hand" })).toBeDefined();
  });

  it("is everyone again by one tap, and the phone is where the person says", async () => {
    await open(PASSED);
    press("Everyone nearby");
    await waitFor(() => expect(native.mine.isWanted).toBe(false));
    press("In my car");
    await waitFor(() => expect(native.mine.spot).toBe("car"));
  });

  it("forgets the voice, and what tells voices apart with it if asked", async () => {
    await open(PASSED);
    press("Forget my voice");
    fireEvent.click(await screen.findByRole("button", { name: /^Forget it, and free 108\sMB$/ }));
    await waitFor(() => expect(native.mine).toEqual(NOT_TAUGHT));
    await waitFor(() => expect(native.speech.sets.map((s) => s.step.type)).toEqual(["ready", "missing"]));
    expect(await heading(/^Desk needs to fetch what tells voices apart/)).toBeDefined();
  });

  it("says so if the voice couldn’t be forgotten", async () => {
    native.keepsVoice = true;
    await open(PASSED);
    press("Forget my voice");
    fireEvent.click(await screen.findByRole("button", { name: "Forget it" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/couldn’t forget/);
  });

  it("is always said, with why it isn’t only the person", async () => {
    const { everyoneWords } = await import("./myVoiceWords");
    const all: (Everyone | null)[] = [null, "off", "notTaught", "noModels", "notTested", "notPassed", "losesThem", "tooHot", "behind", "notStarted"];
    expect(all.filter((why) => !everyoneWords(why, "open").includes("Desk hears everyone nearby, not only you."))).toEqual([null]);
    expect(all.filter((why) => !everyoneWords(why, "held").includes("While you press, Desk hears everyone nearby."))).toEqual([]);
    expect(new Set(all.map((why) => everyoneWords(why, "open"))).size).toBe(all.length);
  });
});
