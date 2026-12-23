import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { useSettings } from "../settings/store";
import { useShortcuts } from "../shortcuts/manager";
import { useChat } from "../chat/store";
import { QUIET, toggleTalk, useMic } from "./mic";
import { useVoiceStore } from "./store";
import { VoicePill } from "./VoicePill";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve()) }));

afterEach(() => {
  cleanup();
  useMic.setState(QUIET);
  useVoiceStore.setState({ notice: null, onlyMyVoice: { state: "off" }, heard: null });
});

describe("VoicePill", () => {
  it("shows the turn's progress and the transcript", () => {
    act(() =>
      useVoiceStore.setState({
        status: { state: "listening", conversation: "atlas" },
        thinking: true,
        heardBy: "atlas",
        transcript: "what failed overnight?",
        error: null,
      }),
    );
    render(<VoicePill />);
    expect(screen.getByText("atlas is on it")).toBeTruthy();
    expect(screen.getByText("“what failed overnight?”")).toBeTruthy();
    expect(screen.getByText("Thinking").className).toBe("now");
    expect(screen.getByText("Heard name").className).toBe("done");
  });

  it("offers to stop speaking, and the mic toggles the voice setting", () => {
    act(() => useVoiceStore.setState({ status: { state: "speaking" }, thinking: false, heardBy: null, transcript: "" }));
    render(<VoicePill />);
    expect(screen.getByLabelText("Stop speaking")).toBeTruthy();
    const mic = screen.getByLabelText("Turn voice on");
    fireEvent.click(mic);
    expect(useSettings.getState().voice).toBe(true);
  });

  it("offers to stop an update the speakers alone are playing, with voice off", () => {
    act(() => useVoiceStore.setState({ status: { state: "off" }, aside: "hub-1/allan", thinking: false, heardBy: null, transcript: "" }));
    render(<VoicePill />);
    fireEvent.click(screen.getByLabelText("Stop speaking"));
    expect(useVoiceStore.getState().aside).toBeNull();
    expect(vi.mocked(invoke)).toHaveBeenCalledWith("voice_stop_speaking", undefined);
  });

  it("shows an error in place of the hint", () => {
    act(() => useVoiceStore.setState({ status: { state: "off" }, error: "microphone access was denied" }));
    render(<VoicePill />);
    expect(screen.getByText("microphone access was denied").className).toContain("voice-error");
  });

  it("says why what was heard went nowhere, as a hint, not an error", () => {
    const notice = "Heard “Robin”, but couldn’t make out what was said.";
    act(() => useVoiceStore.setState({ status: { state: "listening", conversation: null }, thinking: false, heardBy: null, transcript: "", error: null, notice }));
    render(<VoicePill />);
    expect(screen.getByText(notice).className).toBe("voice-detail");
    act(() => {
      useChat.setState({ roster: [{ hubId: "local", id: "robin", name: "Robin", model: null, provider: null, isDefault: false }] });
      toggleTalk("local/robin");
    });
    expect(screen.queryByText(notice)).toBeNull();
    act(() => useMic.setState(QUIET));
    act(() => useVoiceStore.setState({ status: { state: "off" } }));
    expect(screen.queryByText(notice)).toBeNull();
  });

  it("says Only my voice is paused, and for which microphone, while listening", () => {
    act(() =>
      useVoiceStore.setState({
        status: { state: "listening", conversation: null },
        thinking: false,
        heardBy: null,
        transcript: "",
        error: null,
        notice: null,
        onlyMyVoice: { state: "paused", device: "Jabra Evolve2", why: "not-tested", tried: null },
      }),
    );
    render(<VoicePill />);
    expect(screen.getByText("Only my voice is paused: test your room with Jabra Evolve2.").className).toBe("voice-detail");
  });

  it("adds what would help when the microphone's test failed", () => {
    const rate = (errors: number, trials: number) => ({ errors, trials, upper: 0.05 });
    const tried = {
      passed: false,
      missed: rate(0, 142),
      accepted: rate(9, 600),
      missedShort: rate(0, 20),
      acceptedShort: rate(0, 150),
      roomVoices: 18,
      referenceVoices: 592,
      overlap: null,
      roomLevel: -60,
      speechAboveRoom: 20,
    };
    act(() =>
      useVoiceStore.setState({
        status: { state: "listening", conversation: null },
        thinking: false,
        heardBy: null,
        transcript: "",
        error: null,
        notice: null,
        onlyMyVoice: { state: "paused", device: "Jabra Evolve2", why: "not-tested", tried },
      }),
    );
    render(<VoicePill />);
    expect(screen.getByText(/^Only my voice is paused: test your room with Jabra Evolve2\. Desk answered other people\. Push to talk avoids that/)).toBeTruthy();
  });

  it("shows who Only my voice just heard", () => {
    act(() => useVoiceStore.setState({ status: { state: "listening", conversation: null }, heard: { who: "you" } }));
    render(<VoicePill />);
    expect(screen.getAllByText("Heard you").length).toBeGreaterThan(0);
    act(() => useVoiceStore.setState({ heard: null }));
  });

  it("shows the configured hold-to-talk keys, and says when another app has them", () => {
    act(() => {
      useSettings.getState().setShortcut("pushToTalk", "Control+Alt+K");
      useVoiceStore.setState({ status: { state: "listening", conversation: null }, thinking: false, heardBy: null, transcript: "", error: null });
    });
    render(<VoicePill />);
    expect(screen.getByText("Say an agent's name, or hold ⌃⌥K")).toBeTruthy();
    act(() =>
      useShortcuts.setState({
        status: { pushToTalk: { state: "taken", message: "Hold to talk can’t use ⌃⌥K: another app already has it — choose other keys" }, ask: { state: "off" } },
      }),
    );
    expect(screen.getByText("Say an agent's name · ⌃⌥K is taken by another app, change it in Settings")).toBeTruthy();
  });

  it("asks to be allowed the microphone, with the setting, and starts again once it is", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    const calls = vi.mocked(invoke);
    calls.mockClear();
    let access = "denied";
    calls.mockImplementation(((cmd: string) => Promise.resolve(cmd === "privacy_check" ? access : undefined)) as typeof invoke);
    act(() => {
      useSettings.setState({ voice: true });
      useVoiceStore.setState({ status: { state: "off" }, error: "starting audio: Desk isn’t allowed to use the microphone." });
    });
    render(<VoicePill />);
    expect(screen.getByText("Allow Desk to use the microphone.")).toBeTruthy();
    // The raw text only under Details.
    expect(document.querySelector(".voice-detail")?.textContent).not.toContain("starting audio");
    fireEvent.click(screen.getByRole("button", { name: "Open Microphone settings" }));
    expect(calls).toHaveBeenCalledWith("privacy_open", { pane: "microphone" });
    // Still not allowed: the problem stays.
    await act(async () => void window.dispatchEvent(new Event("focus")));
    expect(screen.getByText("Allow Desk to use the microphone.")).toBeTruthy();
    // Allowed, and Desk back in front: voice starts again and the problem goes.
    access = "granted";
    await act(async () => void window.dispatchEvent(new Event("focus")));
    await vi.waitFor(() => expect(useVoiceStore.getState().error).toBeNull());
    expect(calls.mock.calls.some(([cmd]) => cmd === "voice_enable")).toBe(true);
    expect(screen.queryByText("Allow Desk to use the microphone.")).toBeNull();
  });

  it("leaves a spoken conversation to the title bar, saying only that voice by name waits", () => {
    act(() => {
      useChat.setState({ roster: [{ hubId: "local", id: "robin", name: "Robin", model: null, provider: null, isDefault: false }] });
      useSettings.setState({ voice: true });
      useVoiceStore.setState({ status: { state: "speaking" }, thinking: false, heardBy: "Robin", transcript: "", error: null });
      toggleTalk("local/robin");
    });
    render(<VoicePill />);
    expect(screen.getByText("Voice by name is paused")).toBeTruthy();
    expect(screen.getByText("While you talk with Robin")).toBeTruthy();
    expect(screen.queryByLabelText("Stop speaking")).toBeNull();
    expect(screen.queryByText("Robin has the mic")).toBeNull();
  });
});
