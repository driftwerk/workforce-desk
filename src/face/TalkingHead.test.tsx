import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSettings } from "../settings/store";
import { useVoiceStore } from "../voice/store";
import type { FaceEvent } from "./api";
import { RESTING_MOUTH, told, type Heard } from "./Rig";
import { inConversation, TalkingHead } from "./TalkingHead";

const face = vi.hoisted(() => ({
  shown: [] as boolean[],
  listener: null as ((e: FaceEvent) => void) | null,
  models: 0,
  drawn: 0,
}));

vi.mock("./api", () => ({
  showFace: (on: boolean) => {
    face.shown.push(on);
    return Promise.resolve();
  },
  faceModel: () => {
    face.models++;
    return Promise.reject(new Error("unreadable"));
  },
  onFace: (f: (e: FaceEvent) => void) => {
    face.listener = f;
    return Promise.resolve(() => {
      face.listener = null;
    });
  },
}));

vi.mock("./vrm", () => {
  face.drawn++;
  return { openVrm: () => Promise.reject(new Error("unreadable")) };
});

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

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(1_000_000);
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (f: FrameRequestCallback) => frames.push(f));
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
  face.shown = [];
  face.models = 0;
  face.drawn = 0;
  useSettings.setState({ loaded: true, talkingHead: true, talkingHeadModel: null });
  useVoiceStore.setState({ status: { state: "live", agent: "Atlas" }, thinking: false, reply: null });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("what the face is told", () => {
  const none: Heard = { runs: [], hearing: false, level: 0, hushedAt: null };

  it("keeps speech to come, drops it all when hushed, and follows the person", () => {
    const spoken = told(none, { kind: "speak", at: 100, step: 20, mouths: [[1, 0, 0]] }, 50);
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
  it("is off as Desk starts: nothing drawn, read or loaded, and voice tells it nothing", async () => {
    useSettings.setState({ talkingHead: useSettings.getInitialState().talkingHead, talkingHeadModel: "/Models/atlas.vrm" });
    const { container } = render(<TalkingHead />);
    await act(async () => vi.runAllTimersAsync());
    expect(container.innerHTML).toBe("");
    expect(frames).toEqual([]);
    expect(face).toMatchObject({ shown: [false], listener: null, models: 0, drawn: 0 });
  });

  it("is shown only while its setting and voice are both on, and tells voice so", async () => {
    const { container, rerender } = render(<TalkingHead />);
    expect(container.querySelector(".talking-head")).not.toBeNull();
    act(() => useVoiceStore.setState({ status: { state: "off" } }));
    rerender(<TalkingHead />);
    expect(container.querySelector(".talking-head")).toBeNull();
    act(() => useSettings.setState({ talkingHead: false }));
    await act(async () => undefined);
    expect(face.shown).toEqual([true, false]);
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

  it("wears Desk's drawing when the chosen model can't be read", async () => {
    act(() => useSettings.setState({ talkingHeadModel: "/Models/gone.vrm" }));
    const { container } = render(<TalkingHead />);
    expect(container.querySelector(".face-model")).not.toBeNull();
    await act(async () => vi.runAllTimersAsync());
    expect(container.querySelector(".face-model")).toBeNull();
    expect(container.querySelector(".face-mouth")).not.toBeNull();
  });
});
