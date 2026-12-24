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
