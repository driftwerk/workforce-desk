import { act, cleanup, render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const advanced = vi.hoisted(() => [] as { place: unknown; point: unknown }[]);
vi.mock("./reads", () => ({ advance: vi.fn(async (place: unknown, point: unknown) => void advanced.push({ place, point })) }));
vi.mock("./summary", () => ({ useUnread: () => undefined }));

const { SEEN_MS, useSeenWhole } = await import("./seen");

/** An IntersectionObserver Desk drives: `show(el, bottomIn, ratio)` says how much of it is on screen. */
class FakeObserver {
  static all: FakeObserver[] = [];
  observed: Element[] = [];
  constructor(private cb: IntersectionObserverCallback) {
    FakeObserver.all.push(this);
  }
  observe(el: Element) {
    this.observed.push(el);
  }
  disconnect() {
    this.observed = [];
  }
  show(el: Element, bottomIn: boolean, ratio = bottomIn ? 1 : 0.3) {
    const entry = {
      target: el,
      isIntersecting: ratio > 0,
      intersectionRatio: ratio,
      boundingClientRect: { bottom: bottomIn ? 100 : 300 },
      rootBounds: { bottom: 200 },
    } as unknown as IntersectionObserverEntry;
    this.cb([entry], this as unknown as IntersectionObserver);
  }
}

function Card() {
  const ref = useRef<HTMLDivElement>(null);
  useSeenWhole({ kind: "brief" }, { at: "2026-10-30T08:00:00Z", message: null }, ref, { enabled: true });
  return <div ref={ref} />;
}

let focused = true;
let visibility: DocumentVisibilityState = "visible";

beforeEach(() => {
  vi.useFakeTimers();
  FakeObserver.all = [];
  advanced.length = 0;
  focused = true;
  visibility = "visible";
  vi.stubGlobal("IntersectionObserver", FakeObserver);
  vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const observer = () => FakeObserver.all.at(-1)!;

describe("what's on screen is read", () => {
  it("a whole thing once half of it showed", () => {
    render(<Card />);
    act(() => observer().show(observer().observed[0]!, false, 0.3));
    act(() => void vi.advanceTimersByTime(SEEN_MS));
    expect(advanced).toEqual([]);
    act(() => observer().show(observer().observed[0]!, false, 0.6));
    act(() => void vi.advanceTimersByTime(SEEN_MS));
    expect(advanced).toEqual([{ place: { kind: "brief" }, point: { at: "2026-10-30T08:00:00Z", message: null } }]);
  });
});
