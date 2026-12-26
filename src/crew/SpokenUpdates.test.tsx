import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChat } from "../chat/store";
import { HubError } from "../hub/client";
import type { Agent } from "../chat/types";
import { useSettings } from "../settings/store";
import { useVoiceChoices } from "../voice/choices";
import { SpeaksBadge } from "../voice/DmVoice";
import { saidAt, SPEECH_FEATURE, SPOKEN } from "../voice/updates";
import { testUpdate } from "../voice/useVoice";
import { SpokenUpdates } from "./SpokenUpdates";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve([])) }));
vi.mock("@tauri-apps/plugin-global-shortcut", () => ({ register: vi.fn(), unregister: vi.fn() }));
vi.mock("../voice/useVoice", async (actual) => ({ ...(await actual<typeof import("../voice/useVoice")>()), testUpdate: vi.fn() }));

const hub = { id: "dw", url: "https://dw.example" };
const allan: Agent = { hubId: "dw", id: "allan", name: "Allan", model: null, provider: null, isDefault: false };
const bea: Agent = { ...allan, id: "bea", name: "Bea" };

const choose = (name: string | RegExp) => fireEvent.click(screen.getByRole("checkbox", { name }));
const switchOf = (agent: Agent) => screen.getByRole("switch", { name: new RegExp(`Say ${agent.name}’s updates out loud`) });

beforeEach(() => {
  useChat.setState({ hubFeatures: { dw: new Set([SPEECH_FEATURE]) } });
  useSettings.setState({ voice: true, spokenUpdates: {} });
});
afterEach(cleanup);

describe("Spoken updates in an agent's Settings", () => {
  it("is chosen for each agent on its own: on, how much, which kinds and when it stays quiet", () => {
    const { unmount } = render(<SpokenUpdates agent={allan} hub={hub} />);
    expect(screen.getByText(/Off\. Allan’s updates are shown, never said\./)).toBeTruthy();
    fireEvent.click(switchOf(allan));
    expect(screen.getByRole("radio", { name: "Important" }).getAttribute("aria-checked")).toBe("true");
    choose(/Routine/);
    expect(screen.queryByRole("radio", { checked: true })).toBeNull();
    choose(/From 22:00 to 07:00/);
    choose(/Their name/);
    unmount();

    render(<SpokenUpdates agent={bea} hub={hub} />);
    fireEvent.click(switchOf(bea));
    fireEvent.click(screen.getByRole("radio", { name: "Only when it needs me" }));
    choose(/Say each roundup as a short summary/);
    expect(useSettings.getState().spokenUpdates).toEqual({
      "dw/allan": { ...SPOKEN, said: ["needs_you", "problems", "finished", "routine"], quietAtNight: false, name: false },
      "dw/bea": { ...SPOKEN, said: saidAt("needs"), brief: false },
    });
    fireEvent.click(switchOf(bea));
    expect(Object.keys(useSettings.getState().spokenUpdates)).toEqual(["dw/allan"]);
  });

  it("turns off when no kind is left to say", () => {
    useSettings.setState({ spokenUpdates: { "dw/allan": { ...SPOKEN, said: ["finished"] } } });
    render(<SpokenUpdates agent={allan} hub={hub} />);
    choose(/Finished/);
    expect(useSettings.getState().spokenUpdates).toEqual({});
  });

  it("sets each tickbox in a group, as its neighbours are", () => {
    useSettings.setState({ spokenUpdates: { "dw/allan": SPOKEN } });
    render(<SpokenUpdates agent={allan} hub={hub} />);
    expect(screen.getAllByRole("checkbox").filter((c) => !c.closest(".upd-field"))).toEqual([]);
  });

  it("says updates in their own voice, named, or the one chosen for them, picked from Desk's menu", () => {
    const heart = { provider: "kokoro", voice: "af_heart" };
    useVoiceChoices.setState({ agentVoices: { "dw/allan": { provider: "kokoro", voice: "am_adam" } } });
    useSettings.setState({ spokenUpdates: { "dw/allan": { ...SPOKEN, voice: heart } } });
    render(<SpokenUpdates agent={allan} hub={hub} />);
    expect(screen.queryByRole("combobox")).toBeNull();
    const picker = screen.getByRole("button", { name: "Voice: af_heart", description: "The voice Allan’s updates are said in." });
    expect(picker.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(picker);
    expect(picker.getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(picker.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(picker);
    fireEvent.click(picker);
    expect(screen.getAllByRole("menuitemradio").map((o) => [o.textContent, o.getAttribute("aria-checked")])).toEqual([
      [expect.stringMatching(/^Their own voice \(am_adam\)/), "false"],
      [expect.stringMatching(/^af_heart/), "true"],
    ]);
    fireEvent.click(screen.getByRole("menuitemradio", { name: /^af_heart/ }));
    expect(useSettings.getState().spokenUpdates["dw/allan"]?.voice).toEqual(heart);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(picker);
    fireEvent.click(screen.getByRole("menuitemradio", { name: /^Their own voice/ }));
    expect(useSettings.getState().spokenUpdates["dw/allan"]?.voice).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Voice: Their own voice (am_adam)" }));
    expect(screen.getAllByRole("menuitemradio")).toHaveLength(1);
    fireEvent.click(screen.getByRole("menuitem", { name: /Another voice…/ }));
    expect(screen.getByRole("heading", { name: "How Allan’s updates sound" })).toBeTruthy();
    expect(useSettings.getState().spokenUpdates["dw/allan"]?.voice).toBeNull();
  });

  it("offers only voices Desk can say updates in, and names the one that says them when their own is a live voice", () => {
    useVoiceChoices.setState({
      agentVoices: { "dw/allan": { provider: "gpt-live", voice: "marin" } },
      defaultVoice: { provider: "kokoro", voice: "af_heart" },
    });
    useSettings.setState({ spokenUpdates: { "dw/allan": SPOKEN } });
    render(<SpokenUpdates agent={allan} hub={hub} />);
    fireEvent.click(screen.getByRole("button", { name: "Voice: Their own voice (af_heart)" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Another voice…/ }));
    const providers = within(screen.getByRole("navigation", { name: "Voice providers" })).getAllByRole("button");
    expect(providers.map((b) => b.querySelector("b")?.textContent)).toEqual(["Fish Audio", "ElevenLabs", "OpenAI", "Kokoro"]);
    expect(providers.find((b) => b.getAttribute("aria-current") === "true")?.querySelector("b")?.textContent).toBe("Kokoro");
  });

  it("plays a test update, shows it beside what the agent says, and plays one at a time", async () => {
    const heard = { update: "PR #504 merged → main", said: "Allan here. Pull request five oh four is merged." };
    let finish: () => void = () => undefined;
    vi.mocked(testUpdate).mockImplementation((_hub, _agent, onWritten) => {
      onWritten(heard);
      return new Promise((resolve) => (finish = () => resolve(heard)));
    });
    useSettings.setState({ spokenUpdates: { "dw/allan": SPOKEN } });
    render(<SpokenUpdates agent={allan} hub={hub} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /Play a test update/ })));
    const playing = screen.getByRole("button", { name: "Playing…" }) as HTMLButtonElement;
    expect(playing.disabled).toBe(true);
    fireEvent.click(playing);
    expect(testUpdate).toHaveBeenCalledTimes(1);
    expect(testUpdate).toHaveBeenCalledWith(hub, allan, expect.any(Function));
    expect(screen.getByText("PR #504 merged → main")).toBeTruthy();
    expect(screen.getByText("“Allan here. Pull request five oh four is merged.”")).toBeTruthy();
    await act(async () => finish());
    expect((screen.getByRole("button", { name: /Play a test update/ }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByText("PR #504 merged → main")).toBeTruthy();
  });

  it("says in plain words why a test update couldn't be played, and why it couldn't be written", async () => {
    useSettings.setState({ spokenUpdates: { "dw/allan": SPOKEN } });
    render(<SpokenUpdates agent={allan} hub={hub} />);
    const play = () => act(async () => fireEvent.click(screen.getByRole("button", { name: /Play a test update/ })));
    vi.mocked(testUpdate).mockRejectedValueOnce(new Error("Voice didn’t say it. Try again, or check Settings → Voice."));
    await play();
    expect(screen.getByText("Voice didn’t say it. Try again, or check Settings → Voice.")).toBeTruthy();
    vi.mocked(testUpdate).mockRejectedValueOnce(new Error("Allan couldn’t write it to be heard.", { cause: new HubError(401, "unauthorized") }));
    await play();
    expect(screen.getByText("Allan couldn’t write it to be heard. You’re signed out of this workspace.")).toBeTruthy();
    for (const why of [
      "Fish Audio doesn’t recognise this voice or its model, so it couldn’t say this. Pick another voice.",
      "ElevenLabs won’t let Desk use this voice: it’s private to another account, or ElevenLabs no longer accepts Desk’s key.",
      "Gemini Live voices are heard only in a conversation with Gemini Live as your voice engine. Choose it in Settings → Voice to hear one.",
    ]) {
      vi.mocked(testUpdate).mockRejectedValueOnce(why);
      await play();
      expect(screen.getByText(why)).toBeTruthy();
    }
  });

  it("needs no Talk to agents by name to hear them, and is left out where the hub can't write them to be heard", () => {
    useSettings.setState({ voice: false, spokenUpdates: { "dw/allan": SPOKEN } });
    const { unmount } = render(<SpokenUpdates agent={allan} hub={hub} />);
    expect(screen.getByText("On. Said in Allan’s voice through your speakers or headset.")).toBeTruthy();
    expect(screen.queryByText(/Talk to agents/)).toBeNull();
    unmount();
    useChat.setState({ hubFeatures: {} });
    render(<SpokenUpdates agent={allan} hub={hub} />);
    expect(screen.queryByRole("heading", { name: "Spoken updates" })).toBeNull();
  });
});

describe("The crew list", () => {
  it("marks an agent that says its updates out loud, and how much", () => {
    useSettings.setState({ spokenUpdates: { "dw/allan": SPOKEN, "dw/bea": { ...SPOKEN, said: ["routine"] } } });
    const { container } = render(
      <>
        <SpeaksBadge agent="dw/allan" />
        <SpeaksBadge agent="dw/bea" />
        <SpeaksBadge agent="dw/sarah" />
      </>,
    );
    expect(within(container).getAllByRole("img").map((m) => m.getAttribute("aria-label"))).toEqual([
      "Says updates out loud: Important",
      "Says updates out loud: Chosen kinds",
    ]);
  });
});
