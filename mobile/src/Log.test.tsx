import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Log } from "./Log";

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(1_000);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(400);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("follows what the person writes, not what settles, once they have scrolled back", () => {
  const onEnd = vi.fn();
  const log = (own?: string) => (
    <Log label="Talk" first="m1" own={own} onEnd={onEnd}>
      words
    </Log>
  );
  const { rerender } = render(log("a"));
  const el = screen.getByRole("log");
  const back = () => {
    el.scrollTop = 100;
    fireEvent.scroll(el);
  };
  rerender(log("b"));
  back();
  onEnd.mockClear();
  rerender(log("a"));
  rerender(log());
  expect(el.scrollTop).toBe(100);
  expect(onEnd).not.toHaveBeenCalled();
  rerender(log("c"));
  expect(el.scrollTop).toBe(1_000);
  expect(onEnd).toHaveBeenLastCalledWith(true);
});

it("stays on the field the person fills in as more is said", () => {
  const log = (first: string, own?: string) => (
    <Log label="Talk" first={first} own={own}>
      <input aria-label="City" />
    </Log>
  );
  const { rerender } = render(log("m1"));
  const el = screen.getByRole("log");
  screen.getByLabelText("City").focus();
  el.scrollTop = 580;
  rerender(log("m1"));
  expect(el.scrollTop).toBe(580);
  rerender(log("m1", "a"));
  expect(el.scrollTop).toBe(1_000);
});

it("brings the field being filled in back into view when the keyboard takes its place", () => {
  let resized = () => undefined as void;
  vi.stubGlobal("ResizeObserver", class {
    constructor(heard: () => void) {
      resized = heard;
    }
    observe() {}
    disconnect() {}
  });
  const shown = vi.fn();
  Element.prototype.scrollIntoView = shown;
  render(
    <Log label="Talk" first="m1">
      <input aria-label="City" />
    </Log>,
  );
  resized();
  expect(shown).not.toHaveBeenCalled();
  screen.getByLabelText("City").focus();
  resized();
  expect(shown.mock.contexts).toEqual([screen.getByLabelText("City")]);
});

it("leaves the person where they scrolled as more is said, though a field has the focus", async () => {
  const pulled = vi.fn();
  Element.prototype.scrollIntoView = pulled;
  const log = (more: string) => (
    <Log label="Talk" first="m1">
      <input aria-label="City" />
      {more && <p>{more}</p>}
    </Log>
  );
  const { rerender } = render(log(""));
  const el = screen.getByRole("log");
  screen.getByLabelText("City").focus();
  el.scrollTop = 100;
  fireEvent.scroll(el);
  rerender(log("more"));
  await Promise.resolve();
  expect(pulled).not.toHaveBeenCalled();
  expect(el.scrollTop).toBe(100);
});

it("stays at the end as what a message holds grows by itself", async () => {
  render(
    <Log label="Talk" first="m1">
      <p>one</p>
    </Log>,
  );
  const el = screen.getByRole("log");
  el.scrollTop = 0;
  screen.getByText("one").append(document.createElement("b"));
  await Promise.resolve();
  expect(el.scrollTop).toBe(1_000);
});
