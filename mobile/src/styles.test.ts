import { describe, expect, it } from "vitest";
import css from "./styles.css?raw";

/** What `selector` is given in `styles`, all its rules together. */
const given = (styles: string, selector: string): string =>
  [...styles.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, to]) => to!.trim() === selector).map(([, , rule]) => rule).join(";");

/** What the frames of `name` change. */
const changed = (name: string): Set<string> => {
  const frames = new RegExp(`@keyframes ${name} \\{((?:[^{}]*\\{[^{}]*\\})*)\\s*\\}`).exec(css)?.[1] ?? "";
  return new Set([...frames.matchAll(/([a-z-]+):/g)].map((m) => m[1]!));
};

const animation = (rule: string): string => /animation(?:-name)?: ?([a-z-]+)/.exec(rule)?.[1] ?? "none";

describe("the dots of an agent thinking", () => {
  const LESS = /@media \(prefers-reduced-motion: reduce\) \{((?:[^{}]*\{[^{}]*\})*)\s*\}/g;

  it("move", () => {
    expect(changed(animation(given(css.replaceAll(LESS, ""), ".dots i")))).toEqual(new Set(["opacity", "transform"]));
  });

  it("only fade when the person wants less motion, and never stand still", () => {
    const less = [...css.matchAll(LESS)].map((m) => m[1]).join("\n");
    expect(changed(animation(given(less, ".dots i")))).toEqual(new Set(["opacity"]));
  });
});
