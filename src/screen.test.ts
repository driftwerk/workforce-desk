import { describe, expect, it } from "vitest";
import panels from "./styles/panels.css?raw";

const rule = (selector: string) => new RegExp(`\\n\\${selector} \\{([^}]*)\\}`).exec(panels)?.[1] ?? "";

describe("a screen of the main area", () => {
  it("fills the area across", () => {
    expect(rule(".screen")).toMatch(/flex: 1;[\s\S]*min-width: 0;/);
  });

  it("starts its header below the top bar", () => {
    expect(rule(".screen-head")).toContain("padding: calc(var(--title-h) + 2px)");
  });
});
