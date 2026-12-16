import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useChat } from "../chat/store";
import { useSettings } from "../settings/store";
import { QUIET, useMic } from "../voice/mic";
import { useVoiceStore } from "../voice/store";
import { choiceId, faceChosen, USUAL, useFaceStore, type Report } from "./store";
import { TalkingHead } from "./TalkingHead";
import { latest, sendFaceState, type FaceState } from "./window";

const heard = vi.hoisted(() => ({ ready: null as (() => void) | null, report: null as ((r: Report) => void) | null }));

vi.mock("./window", () => ({
  latest: vi.fn(() => vi.fn(() => Promise.resolve())),
  sendFaceState: vi.fn(() => Promise.resolve()),
  onFaceReady: (f: () => void) => {
    heard.ready = f;
    return Promise.resolve(() => (heard.ready = null));
  },
  onFaceReport: (f: (r: Report) => void) => {
    heard.report = f;
    return Promise.resolve(() => (heard.report = null));
  },
}));

const showFaceWindow = vi.mocked(latest).mock.results[0]!.value as ReturnType<typeof vi.fn>;
const shown = () => showFaceWindow.mock.calls.at(-1)?.[0];
const told = (): FaceState => vi.mocked(sendFaceState).mock.calls.at(-1)![0];
const worn = () => told().wearing?.face ?? null;

beforeEach(() => {
  showFaceWindow.mockClear();
  vi.mocked(sendFaceState).mockClear();
  Object.assign(heard, { ready: null, report: null });
  useSettings.setState({ loaded: true, talkingHead: true, talkingHeadModel: "Usual.vrm", talkingHeadModels: { "local/kai": "Kai.vrm" } });
  useVoiceStore.setState({ status: { state: "live", agent: "Kai" }, thinking: false, mood: "neutral", speakingFor: null, talkingWith: null });
  useMic.setState(QUIET);
  useChat.setState({ roster: [] });
  useFaceStore.setState({ faces: {} });
});

afterEach(cleanup);

it("has the face's window open only while its setting and voice are both on and voice is ready", () => {
  render(<TalkingHead />);
  expect(shown()).toBe(true);
  act(() => useVoiceStore.setState({ status: { state: "downloading", model: "kokoro", progress: 0.4 } }));
  expect(shown()).toBe(false);
  act(() => useVoiceStore.setState({ status: { state: "live", agent: "Kai" } }));
  expect(shown()).toBe(true);
  act(() => useVoiceStore.setState({ status: { state: "off" } }));
  expect(shown()).toBe(false);
  act(() => useVoiceStore.setState({ status: { state: "live", agent: "Kai" } }));
  act(() => useSettings.setState({ talkingHead: false }));
  expect(shown()).toBe(false);
});

it("wears the face of whoever the person is talking with, switching as they do", () => {
  render(<TalkingHead />);
  expect(worn()).toBe(USUAL);
  act(() => useVoiceStore.setState({ talkingWith: "local/kai" }));
  expect(worn()).toBe("local/kai");
  act(() => useMic.setState({ talk: "local/ada" }));
  expect(worn()).toBe(USUAL);
  act(() => useVoiceStore.setState({ speakingFor: "local/kai" }));
  expect(worn()).toBe("local/kai");
  act(() => useSettings.setState({ talkingHeadModels: {} }));
  expect(worn()).toBe(USUAL);
  act(() => useSettings.setState({ talkingHeadModel: null }));
  expect(told().wearing).toBeNull();
});

it("wears the face of the agent a cloud session was opened for, or that was just called by name", () => {
  useChat.setState({ roster: [{ hubId: "local", id: "kai", name: "Kai", model: null, provider: null, isDefault: false }] });
  render(<TalkingHead />);
  expect(worn()).toBe("local/kai");
  act(() => useVoiceStore.setState({ status: { state: "listening", conversation: null } }));
  expect(worn()).toBe(USUAL);
  act(() => useVoiceStore.setState({ status: { state: "heard-name", agent: "kai" } }));
  expect(worn()).toBe("local/kai");
});

it("wears a model chosen again as a new one", () => {
  useVoiceStore.setState({ talkingWith: "local/kai" });
  render(<TalkingHead />);
  expect(told().wearing).toEqual({ face: "local/kai", id: choiceId(0) });
  act(() => faceChosen("local/kai"));
  expect(told().wearing).toEqual({ face: "local/kai", id: choiceId(1) });
});

it("tells the conversation around the face and the theme, and tells a window that's ready", () => {
  render(<TalkingHead />);
  act(() => useVoiceStore.setState({ thinking: true, mood: "pleased" }));
  expect(told().around).toEqual({ engaged: true, thinking: true, reply: "pleased" });
  expect(told().theme.colors.raised).toEqual(expect.any(String));
  vi.mocked(sendFaceState).mockClear();
  act(() => heard.ready!());
  expect(told().around.reply).toBe("pleased");
});

it("wears another face when a model can't be shown, and tries it again when voice comes back on", () => {
  useVoiceStore.setState({ talkingWith: "local/kai" });
  render(<TalkingHead />);
  act(() => heard.report!({ face: "local/kai", id: choiceId(0), terms: "Kai · by Someone" }));
  expect(useFaceStore.getState().faces["local/kai"]?.terms).toBe("Kai · by Someone");
  act(() => heard.report!({ face: "local/kai", id: choiceId(0), failure: "That file isn't a VRM model." }));
  expect(worn()).toBe(USUAL);
  act(() => useVoiceStore.setState({ status: { state: "off" } }));
  act(() => useVoiceStore.setState({ status: { state: "live", agent: "Kai" } }));
  expect(worn()).toBe("local/kai");
});
