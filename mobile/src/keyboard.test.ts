import { afterEach, expect, it, vi } from "vitest";
import { followKeyboard } from "./keyboard";

afterEach(() => vi.unstubAllGlobals());

it("keeps the page clear of the keyboard while it’s up, and only then", () => {
  const view = Object.assign(new EventTarget(), { height: 844, scale: 1 });
  vi.stubGlobal("visualViewport", view);
  vi.stubGlobal("innerHeight", 844);
  vi.stubGlobal("scrollTo", vi.fn());
  const root = document.documentElement;
  const sized = (height: number, scale = 1) => {
    Object.assign(view, { height, scale });
    view.dispatchEvent(new Event("resize"));
    return [root.style.getPropertyValue("--keyboard"), root.hasAttribute("data-keyboard")];
  };
  const stop = followKeyboard();
  expect(sized(508)).toEqual(["336px", true]);
  expect(window.scrollTo).toHaveBeenCalledWith(0, 0);
  expect(sized(422, 2)).toEqual(["0px", false]);
  expect(sized(844)).toEqual(["0px", false]);
  stop();
  expect(sized(508)).toEqual(["0px", false]);
});
