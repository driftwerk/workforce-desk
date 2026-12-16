import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSettings } from "../settings/store";
import { useVoiceStore } from "../voice/store";
import type { FaceEvent } from "./api";
import { RESTING_MOUTH } from "./draw";
import type { Shown } from "./model";
import { inConversation, NOTHING_HEARD, told } from "./senses";
import { faceChosen, useFaceStore } from "./store";
import { TalkingHead } from "./TalkingHead";

const shown = (): Shown => ({ terms: "Atlas · by Someone", show: () => undefined, dispose: () => undefined });
const readable = (): Promise<ArrayBuffer> => Promise.resolve(new ArrayBuffer(8));

const face = vi.hoisted(() => ({
  listener: null as ((e: FaceEvent) => void) | null,
  read: 0,
  model: null as unknown as () => Promise<ArrayBuffer>,
  open: null as unknown as () => Promise<Shown>,
}));

vi.mock("./api", () => ({
  faceModel: () => {
    face.read++;
    return face.model();
  },
  onFace: (f: (e: FaceEvent) => void) => {
    face.listener = f;
    return Promise.resolve(() => {
      face.listener = null;
    });
  },
}));

let frames: FrameRequestCallback[] = [];
const nextFrames = (n: number, ms = 16) => {
  for (let i = 0; i < n; i++) {
    act(() => {
      vi.advanceTimersByTime(ms);
      const due = frames;
      frames = [];
      due.forEach((f) => f(Date.now()));
    });
  }
};
const settle = () => act(async () => vi.runAllTimersAsync());

vi.mock("./vrm", () => ({ openVrm: () => face.open() }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(1_000_000);
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (f: FrameRequestCallback) => frames.push(f));
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
  Object.assign(face, { listener: null, read: 0, model: readable, open: () => Promise.resolve(shown()) });
  useSettings.setState({ loaded: true, talkingHead: true, talkingHeadModel: null });
  useVoiceStore.setState({ status: { state: "live", agent: "Atlas" }, thinking: false, mood: "neutral" });
  useFaceStore.setState({ chosen: 0, terms: null, failure: null });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("what the face is told", () => {
  it("keeps speech to come, drops it all when hushed, and follows the person", () => {
    const spoken = told(NOTHING_HEARD, { kind: "speak", at: 100, step: 20, mouths: [[1, 0, 0]] }, 50);
    expect(spoken.runs).toHaveLength(1);
    const hushed = told(spoken, { kind: "hush" }, 110);
    expect(hushed).toMatchObject({ runs: [], hushedAt: 110 });
    const loud = told(told(hushed, { kind: "hearing", speaking: true }, 120), { kind: "level", level: 0.2 }, 130);
    expect(loud).toMatchObject({ hearing: true, level: 0.2 });
    expect(told(loud, { kind: "hearing", speaking: false }, 140)).toMatchObject({ hearing: false, level: 0 });
  });

  it("counts a conversation from a session opening to its answer", () => {
    expect(inConversation({ state: "listening", conversation: null }, false)).toBe(false);
    expect(inConversation({ state: "listening", conversation: null }, true)).toBe(true);
    expect(inConversation({ state: "live", agent: null }, false)).toBe(true);
    expect(inConversation({ state: "speaking" }, false)).toBe(true);
    expect(inConversation({ state: "listening", conversation: "hub/atlas" }, false)).toBe(true);
    expect(inConversation({ state: "off" }, false)).toBe(false);
  });
});

describe("the talking head", () => {
  it("is shown only while its setting and voice are both on and voice is ready", () => {
    const { container } = render(<TalkingHead />);
    expect(container.querySelector(".talking-head")).not.toBeNull();
    act(() => useVoiceStore.setState({ status: { state: "downloading", model: "kokoro", progress: 0.4 } }));
    expect(container.querySelector(".talking-head")).toBeNull();
    act(() => useVoiceStore.setState({ status: { state: "off" } }));
    expect(container.querySelector(".talking-head")).toBeNull();
    act(() => useVoiceStore.setState({ status: { state: "live", agent: "Atlas" } }));
    act(() => useSettings.setState({ talkingHead: false }));
    expect(container.querySelector(".talking-head")).toBeNull();
  });

  it("moves its mouth with the speech it's told of, and shuts it when hushed", () => {
    const { container } = render(<TalkingHead />);
    const mouth = () => container.querySelector(".face-mouth")!.getAttribute("d");
    nextFrames(3);
    const rest = mouth();
    expect(rest).toBe(RESTING_MOUTH);
    act(() => face.listener!({ kind: "speak", at: Date.now(), step: 20, mouths: Array.from({ length: 50 }, () => [0.9, 0.2, 0] as const) }));
    nextFrames(5);
    expect(mouth()).not.toBe(rest);
    const open = mouth()!;
    act(() => face.listener!({ kind: "hush" }));
    nextFrames(10);
    expect(mouth()).not.toBe(open);
    expect(container.querySelector(".face-teeth")!.getAttribute("opacity")).toBe("0");
  });

  it("wears Desk's drawing while its model opens, then the model, and says who made it", async () => {
    let opened = (_: Shown) => undefined as void;
    face.open = () => new Promise((done) => (opened = done));
    useSettings.setState({ talkingHeadModel: "Atlas.vrm" });
    const { container } = render(<TalkingHead />);
    await settle();
    expect(container.querySelector(".face-mouth")).not.toBeNull();
    expect(container.querySelector(".face-model.face-opening")).not.toBeNull();
    await act(async () => opened(shown()));
    expect(container.querySelector(".face-mouth")).toBeNull();
    expect(container.querySelector(".face-model:not(.face-opening)")).not.toBeNull();
    expect(useFaceStore.getState().terms).toBe("Atlas · by Someone");
  });

  it("wears Desk's drawing when its model can't be read, says why, and tries again when chosen again", async () => {
    face.model = () => Promise.reject(new Error("No model is chosen for the talking head."));
    useSettings.setState({ talkingHeadModel: "Atlas.vrm" });
    const { container } = render(<TalkingHead />);
    await settle();
    expect(container.querySelector(".face-model")).toBeNull();
    expect(container.querySelector(".face-mouth")).not.toBeNull();
    expect(useFaceStore.getState().failure).toBe("No model is chosen for the talking head.");
    face.model = readable;
    act(() => faceChosen());
    await settle();
    expect(face.read).toBe(2);
    expect(container.querySelector(".face-model:not(.face-opening)")).not.toBeNull();
  });

  it("tries a model that couldn't be shown again when voice comes back on", async () => {
    useFaceStore.setState({ failure: "The talking head's model can't be read: busy" });
    useSettings.setState({ talkingHeadModel: "Atlas.vrm" });
    const { container } = render(<TalkingHead />);
    await settle();
    expect(face.read).toBe(1);
    expect(useFaceStore.getState().failure).toBeNull();
    expect(container.querySelector(".face-model:not(.face-opening)")).not.toBeNull();
  });
});
