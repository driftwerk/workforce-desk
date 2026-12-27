import { describe, expect, it } from "vitest";
import css from "./styles.css?raw";

const BLOCK = String.raw`\{((?:[^{}]*\{[^{}]*\})*)\s*\}`;
const LESS_MOTION = new RegExp(String.raw`@media \(prefers-reduced-motion: reduce\) ${BLOCK}`, "g");

/** The animations `styles` gives the dots, with the selector of each. */
const animations = (styles: string): string[][] =>
  [...styles.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, to]) => /\.dots|\*/.test(to!))
    .flatMap(([, to, rule]) => [...rule!.matchAll(/(animation(?!-delay)[a-z-]*): ([^;]+)/g)].map((m) => [to!.trim(), m[1]!, m[2]!]));

/** The values the frames of `name` give each property. */
const frames = (name: string): Record<string, Set<string>> => {
  const values: Record<string, Set<string>> = {};
  const block = new RegExp(`@keyframes ${name} ${BLOCK}`).exec(css)?.[1] ?? "";
  for (const [, property, value] of block.matchAll(/([a-z-]+): ([^;]+);/g)) (values[property!] ??= new Set()).add(value!);
  return values;
};

describe("the dots of an agent thinking", () => {
  it("rise and fall as they brighten, without end", () => {
    expect(animations(css.replaceAll(LESS_MOTION, ""))).toEqual([[".dots i", "animation", "thinking 1.2s ease-in-out infinite"]]);
    expect(frames("thinking")).toEqual({ opacity: new Set([".35", "1"]), transform: new Set(["none", "translateY(-5px)"]) });
  });

  it("only fade when the person wants less motion, and never stand still", () => {
    const less = [...css.matchAll(LESS_MOTION)].map((m) => m[1]).join("\n");
    expect(animations(less)).toEqual([[".dots i", "animation", "thinking-still 2s ease-in-out infinite"]]);
    expect(frames("thinking-still")).toEqual({ opacity: new Set([".25", "1"]) });
  });
});

describe("an answer’s place", () => {
  it("lets the writing box shrink with the page, however large the words", () => {
    expect(css).toMatch(/\.foot > \.composer \{[^}]*min-width: 0/);
  });

  it("has an option’s words in the middle of its box", () => {
    expect(css).toMatch(/\.choice \{[^}]*justify-content: center/);
  });
});
