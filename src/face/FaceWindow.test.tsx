import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deskReady, windowBackground } from "../platform";
import { resolveTheme } from "../theme/store";
import type { FaceEvent } from "./api";
import { RESTING_MOUTH } from "./draw";
import { FaceWindow } from "./FaceWindow";
import type { Shown } from "./model";
import { dragFaceWindow, faceReady, reportFace, sizeFaceWindow, type FaceState, type Wearing } from "./window";

const shown = (): Shown => ({ terms: "Kai · by Someone", show: () => undefined, dispose: () => undefined });

const face = vi.hoisted(() => ({
  listener: null as ((e: FaceEvent) => void) | null,
  state: null as ((s: FaceState) => void) | null,
  read: [] as string[],
  model: null as unknown as () => Promise<ArrayBuffer>,
  open: null as unknown as () => Promise<Shown>,
}));

vi.mock("./api", () => ({
  faceModel: (f: string) => {
    face.read.push(f);
    return face.model();
  },
  onFace: (f: (e: FaceEvent) => void) => {
    face.listener = f;
    return Promise.resolve(() => (face.listener = null));
  },
}));

vi.mock("./window", async (original) => ({
  ...(await original<typeof import("./window")>()),
  onFaceState: (f: (s: FaceState) => void) => {
    face.state = f;
    return Promise.resolve(() => (face.state = null));
  },
  faceReady: vi.fn(() => Promise.resolve()),
  reportFace: vi.fn(() => Promise.resolve()),
  dragFaceWindow: vi.fn(() => Promise.resolve()),
  sizeFaceWindow: vi.fn(() => Promise.resolve()),
}));

vi.mock("../platform", async (original) => ({
  ...(await original<typeof import("../platform")>()),
  deskReady: vi.fn(() => Promise.resolve()),
  windowBackground: vi.fn(() => Promise.resolve()),
}));

vi.mock("./vrm", () => ({ openVrm: () => face.open() }));

const theme = resolveTheme("system", [], true);
const around = { engaged: true, thinking: false, reply: "neutral" as const };
const tell = (wearing: Wearing | null) => act(() => face.state!({ wearing, around, theme }));
const settle = () => act(async () => vi.runAllTimersAsync());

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
  Object.assign(face, { listener: null, state: null, read: [], model: () => Promise.resolve(new ArrayBuffer(8)), open: () => Promise.resolve(shown()) });
  vi.mocked(deskReady).mockClear();
  vi.mocked(windowBackground).mockClear();
  vi.mocked(faceReady).mockClear();
  vi.mocked(reportFace).mockClear();
  vi.mocked(dragFaceWindow).mockClear();
  vi.mocked(sizeFaceWindow).mockClear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("shows nothing until told, says it's listening, shows itself once in the theme it's told, and follows the theme", async () => {
  const { container } = render(<FaceWindow />);
  await settle();
  expect(container.innerHTML).toBe("");
  expect(faceReady).toHaveBeenCalledTimes(1);
  expect(deskReady).not.toHaveBeenCalled();
  tell(null);
  expect(container.querySelector(".face-window .talking-head .face-mouth")).not.toBeNull();
  expect(deskReady).toHaveBeenCalledWith(theme.colors.raised);
  act(() => face.state!({ wearing: null, around: { ...around, thinking: true }, theme: structuredClone(theme) }));
  expect(windowBackground).not.toHaveBeenCalled();
  const light = resolveTheme("system", [], false);
  act(() => face.state!({ wearing: null, around, theme: light }));
  expect(deskReady).toHaveBeenCalledTimes(1);
  expect(windowBackground).toHaveBeenLastCalledWith(light.colors.raised);
});

it("moves its mouth with the speech it's told of, and shuts it when hushed", () => {
  const { container } = render(<FaceWindow />);
  tell(null);
  const mouth = () => container.querySelector(".face-mouth")!.getAttribute("d");
  nextFrames(3);
  expect(mouth()).toBe(RESTING_MOUTH);
  act(() => face.listener!({ kind: "speak", at: Date.now(), step: 20, mouths: Array.from({ length: 50 }, () => [0.9, 0.2, 0] as const) }));
  nextFrames(5);
  const open = mouth()!;
  expect(open).not.toBe(RESTING_MOUTH);
  act(() => face.listener!({ kind: "hush" }));
  nextFrames(10);
  expect(mouth()).not.toBe(open);
  expect(container.querySelector(".face-teeth")!.getAttribute("opacity")).toBe("0");
});

it("wears the drawing while the face's own model opens, then the model, and says who made it", async () => {
  let opened = (_: Shown) => undefined as void;
  face.open = () => new Promise((done) => (opened = done));
  const { container } = render(<FaceWindow />);
  tell({ face: "local/kai", id: "r.0" });
  await settle();
  expect(face.read).toEqual(["local/kai"]);
  expect(container.querySelector(".face-mouth")).not.toBeNull();
  expect(container.querySelector(".face-model.face-opening")).not.toBeNull();
  await act(async () => opened(shown()));
  expect(container.querySelector(".face-mouth")).toBeNull();
  expect(container.querySelector(".face-model:not(.face-opening)")).not.toBeNull();
  expect(reportFace).toHaveBeenCalledWith({ face: "local/kai", id: "r.0", terms: "Kai · by Someone" });
});

it("opens another face's model as the person talks with someone else, and a model chosen again afresh", async () => {
  render(<FaceWindow />);
  tell({ face: "local/kai", id: "r.0" });
  await settle();
  act(() => face.state!({ wearing: { face: "local/kai", id: "r.0" }, around: { ...around, thinking: true }, theme }));
  await settle();
  expect(face.read).toEqual(["local/kai"]);
  tell({ face: "", id: "r.0" });
  await settle();
  tell({ face: "", id: "r.1" });
  await settle();
  expect(face.read).toEqual(["local/kai", "", ""]);
});

it("says why a model couldn't be shown, wearing the drawing meanwhile", async () => {
  face.model = () => Promise.reject(new Error("No model is chosen for the talking head."));
  const { container } = render(<FaceWindow />);
  tell({ face: "local/kai", id: "r.0" });
  await settle();
  expect(reportFace).toHaveBeenCalledWith({ face: "local/kai", id: "r.0", failure: "No model is chosen for the talking head." });
  expect(container.querySelector(".face-mouth")).not.toBeNull();
});

it("is dragged from anywhere on it, and sized by pulling its corner", () => {
  HTMLElement.prototype.setPointerCapture = vi.fn();
  vi.stubGlobal("innerWidth", 184);
  vi.stubGlobal("innerHeight", 212);
  const { container } = render(<FaceWindow />);
  tell(null);
  const whole = container.querySelector(".face-window")!;
  const corner = container.querySelector(".face-corner")!;

  fireEvent.pointerDown(whole, { button: 2 });
  expect(dragFaceWindow).not.toHaveBeenCalled();
  fireEvent.pointerDown(whole.querySelector(".talking-head")!, { button: 0 });
  expect(dragFaceWindow).toHaveBeenCalledTimes(1);

  fireEvent.pointerMove(corner, { screenX: 900, screenY: 900 });
  expect(sizeFaceWindow).not.toHaveBeenCalled();
  fireEvent.pointerDown(corner, { button: 0, pointerId: 1, screenX: 600, screenY: 500 });
  expect(dragFaceWindow).toHaveBeenCalledTimes(1);
  fireEvent.pointerMove(corner, { screenX: 1000, screenY: 900 });
  fireEvent.pointerMove(corner, { screenX: 1600, screenY: 1300 });
  expect(sizeFaceWindow).not.toHaveBeenCalled();
  nextFrames(1);
  expect(sizeFaceWindow).toHaveBeenCalledTimes(1);
  expect(sizeFaceWindow).toHaveBeenLastCalledWith({ width: 1184, height: 1012 });
  fireEvent.pointerMove(corner, { screenX: 1700, screenY: 1400 });
  fireEvent.pointerUp(corner);
  expect(sizeFaceWindow).toHaveBeenLastCalledWith({ width: 1284, height: 1112 });
  fireEvent.pointerMove(corner, { screenX: 0, screenY: 0 });
  nextFrames(1);
  expect(sizeFaceWindow).toHaveBeenCalledTimes(2);
});
