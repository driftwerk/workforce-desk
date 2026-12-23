import { describe, expect, it } from "vitest";
import { keyStep } from "./drag";

const key = (k: string, mods: { alt?: boolean; shift?: boolean } = {}) => ({ key: k, altKey: !!mods.alt, shiftKey: !!mods.shift });

describe("stepping an event from the keyboard", () => {
  it("does nothing without Alt", () => {
    expect(keyStep(key("ArrowDown"), "minutes")).toBeNull();
    expect(keyStep(key("ArrowDown", { shift: true }), "minutes")).toBeNull();
  });

  it("moves a quarter hour down the day, a day across, and a week down the month", () => {
    expect(keyStep(key("ArrowDown", { alt: true }), "minutes")).toEqual({ edge: "move", days: 0, minutes: 15 });
    expect(keyStep(key("ArrowLeft", { alt: true }), "minutes")).toEqual({ edge: "move", days: -1, minutes: 0 });
    expect(keyStep(key("ArrowUp", { alt: true }), "weeks")).toEqual({ edge: "move", days: -7, minutes: 0 });
    expect(keyStep(key("ArrowUp", { alt: true }), "none")).toBeNull();
  });

  it("pulls the end a quarter hour, or a day across", () => {
    expect(keyStep(key("ArrowUp", { alt: true, shift: true }), "minutes")).toEqual({ edge: "end", days: 0, minutes: -15 });
    expect(keyStep(key("ArrowRight", { alt: true, shift: true }), "none")).toEqual({ edge: "end", days: 1, minutes: 0 });
    expect(keyStep(key("ArrowDown", { alt: true, shift: true }), "weeks")).toBeNull();
  });
});
