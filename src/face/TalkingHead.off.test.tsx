import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useSettings } from "../settings/store";
import { useVoiceStore } from "../voice/store";
import { TalkingHead } from "./TalkingHead";

const face = vi.hoisted(() => ({ listening: false, read: false, loaded: false, frames: 0 }));

vi.mock("./api", () => ({
  faceModel: () => {
    face.read = true;
    return Promise.resolve(new ArrayBuffer(8));
  },
  onFace: () => {
    face.listening = true;
    return Promise.resolve(() => undefined);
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

it("is off as Desk starts, with a model chosen: nothing drawn, read, loaded or listened to", async () => {
  vi.stubGlobal("requestAnimationFrame", () => ++face.frames);
  useSettings.setState({ loaded: true, talkingHead: useSettings.getInitialState().talkingHead, talkingHeadModel: "Atlas.vrm" });
  useVoiceStore.setState({ status: { state: "live", agent: "Atlas" } });
  const { container } = render(<TalkingHead />);
  await act(async () => new Promise((done) => setTimeout(done, 50)));
  expect(container.innerHTML).toBe("");
  expect(face).toEqual({ listening: false, read: false, loaded: false, frames: 0 });
});
