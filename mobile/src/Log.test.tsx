import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Log } from "./Log";

// The conversation 1000px tall in a log 400px tall, which keeps its
// scrollTop within what it can scroll; the observers called as the webview
// would once what they watch changes size.
let tall = 1_000;
let scrolled = 0;
let observers: (() => void)[] = [];
const resized = () => act(() => observers.forEach((o) => o()));
const end = () => tall - 400;

beforeEach(() => {
  tall = 1_000;
  scrolled = 0;
  observers = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(heard: () => void) {
        observers.push(heard);
      }
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(() => tall);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(400);
  vi.spyOn(Element.prototype, "scrollTop", "get").mockImplementation(() => scrolled);
  vi.spyOn(Element.prototype, "scrollTop", "set").mockImplementation((v: number) => void (scrolled = Math.min(end(), Math.max(0, v))));
  Element.prototype.scrollIntoView = () => {};
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const scrollUp = (by: number) => {
  const el = screen.getByRole("log");
  fireEvent.wheel(el, { deltaY: -by });
  scrolled -= by;
  fireEvent.scroll(el);
};

it("opens at its end, and follows what the person writes once they've scrolled back", () => {
  const onEnd = vi.fn();
  const log = (own?: string) => (
    <Log label="Talk" own={own} onEnd={onEnd}>
      words
    </Log>
  );
  const { rerender } = render(log("a"));
  expect(scrolled).toBe(end());
  scrollUp(500);
  expect(onEnd).toHaveBeenLastCalledWith(false);
  onEnd.mockClear();
  rerender(log("a"));
  rerender(log());
  expect(scrolled).toBe(100);
  expect(onEnd).not.toHaveBeenCalled();
  rerender(log("c"));
  expect(scrolled).toBe(end());
  expect(onEnd).toHaveBeenLastCalledWith(true);
});

it("stays at its end as what a message holds grows by itself, an image loading", () => {
  render(
    <Log label="Talk">
      <p>one</p>
    </Log>,
  );
  tall = 1_600;
  resized();
  expect(scrolled).toBe(end());
});

it("stays on the field the person fills in as more is said, until they write", () => {
  const log = (own?: string) => (
    <Log label="Talk" own={own}>
      <input aria-label="City" />
    </Log>
  );
  const { rerender } = render(log());
  screen.getByLabelText("City").focus();
  tall = 1_200;
  rerender(log());
  expect(scrolled).toBe(600);
  rerender(log("a"));
  expect(scrolled).toBe(end());
});

it("brings the field being filled in back into view when the keyboard takes its place", () => {
  const shown = vi.fn();
  Element.prototype.scrollIntoView = shown;
  render(
    <Log label="Talk">
      <input aria-label="City" />
    </Log>,
  );
  resized();
  expect(shown).not.toHaveBeenCalled();
  screen.getByLabelText("City").focus();
  resized();
  expect(shown.mock.contexts).toEqual([screen.getByLabelText("City")]);
});

it("leaves the person where they scrolled as more is said", () => {
  const log = (more: string) => (
    <Log label="Talk">
      <p>one</p>
      {more && <p>{more}</p>}
    </Log>
  );
  const { rerender } = render(log(""));
  scrollUp(500);
  tall = 1_400;
  rerender(log("more"));
  resized();
  expect(scrolled).toBe(100);
});
