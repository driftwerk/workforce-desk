import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChat } from "../chat/store";
import type { Agent } from "../chat/types";
import { useSettings } from "../settings/store";
import { plainError } from "../ui/plainError";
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

  it("says updates in their own voice, named, or the one chosen for them", () => {
    const heart = { provider: "kokoro", voice: "af_heart" };
    useSettings.setState({ agentVoices: { "dw/allan": { provider: "kokoro", voice: "am_adam" } }, spokenUpdates: { "dw/allan": { ...SPOKEN, voice: heart } } });
    render(<SpokenUpdates agent={allan} hub={hub} />);
    const voice = screen.getByRole("combobox", { name: /Voice/ }) as HTMLSelectElement;
    expect(voice.value).toBe("other");
    expect(within(voice).getAllByRole("option").map((o) => o.textContent)).toEqual([expect.stringMatching(/^Their own voice \(.+\)$/), expect.any(String), "Another voice…"]);
    fireEvent.change(voice, { target: { value: "own" } });
    expect(useSettings.getState().spokenUpdates["dw/allan"]?.voice).toBeNull();
  });

  it("plays a test update and shows it beside what the agent says", async () => {
    vi.mocked(testUpdate).mockResolvedValue({ update: "PR #504 merged → main", said: "Allan here. Pull request five oh four is merged.", problem: null });
    useSettings.setState({ spokenUpdates: { "dw/allan": SPOKEN } });
    render(<SpokenUpdates agent={allan} hub={hub} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /Play a test update/ })));
    expect(testUpdate).toHaveBeenCalledWith(hub, allan);
    expect(screen.getByText("PR #504 merged → main")).toBeTruthy();
    expect(screen.getByText("“Allan here. Pull request five oh four is merged.”")).toBeTruthy();
  });

  it("shows what kept a test update from being heard beside what it says", async () => {
    vi.mocked(testUpdate).mockResolvedValue({ update: "Merged → main", said: "Allan here. It's merged.", problem: "The hub has no key for Fish Audio." });
    useSettings.setState({ spokenUpdates: { "dw/allan": SPOKEN } });
    render(<SpokenUpdates agent={allan} hub={hub} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /Play a test update/ })));
    expect(screen.getByText("“Allan here. It's merged.”")).toBeTruthy();
    expect(screen.getByText(plainError("The hub has no key for Fish Audio."))).toBeTruthy();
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
