import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useSettings } from "../settings/store";
import { useMic } from "../voice/mic";
import { useVoiceStore } from "../voice/store";
import { TalkingHead } from "./TalkingHead";

const face = vi.hoisted(() => ({ invoked: [] as string[], listened: [] as string[], told: [] as string[], loaded: false, frames: 0 }));

vi.mock("../platform", async (original) => ({
  ...(await original<typeof import("../platform")>()),
  invoke: (command: string) => {
    face.invoked.push(command);
    return Promise.resolve();
  },
  listen: (event: string) => {
    face.listened.push(event);
    return Promise.resolve(() => undefined);
  },
}));

vi.mock("@tauri-apps/api/event", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/event")>()),
  emitTo: (_: string, event: string) => {
    face.told.push(event);
    return Promise.resolve();
  },
}));

vi.mock("./vrm", () => {
  face.loaded = true;
  return { openVrm: () => new Promise(() => undefined) };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("is off as Desk starts, with faces chosen and a conversation going: nothing opened, drawn, read, loaded, told or listened to", async () => {
  vi.stubGlobal("requestAnimationFrame", () => ++face.frames);
  useSettings.setState({
    loaded: true,
    talkingHead: useSettings.getInitialState().talkingHead,
    talkingHeadModel: "Atlas.vrm",
    talkingHeadModels: { "local/kai": "Kai.vrm" },
  });
  useVoiceStore.setState({ status: { state: "live", agent: "Kai" }, talkingWith: "local/kai", speakingFor: "local/kai", thinking: true });
  useMic.setState({ talk: "local/kai" });
  const { container } = render(<TalkingHead />);
  await act(async () => new Promise((done) => setTimeout(done, 50)));
  act(() => useVoiceStore.setState({ status: { state: "off" }, mood: "pleased" }));
  await act(async () => new Promise((done) => setTimeout(done, 50)));
  expect(container.innerHTML).toBe("");
  expect(face).toEqual({ invoked: [], listened: [], told: [], loaded: false, frames: 0 });
});
