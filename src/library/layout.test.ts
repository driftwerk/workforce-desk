// The Library as a main screen, as Boards and the others are. jsdom lays
// nothing out, so this reads the rules that do it.
import { describe, expect, it } from "vitest";
import panels from "../styles/panels.css?raw";
import board from "../styles/board.css?raw";
import library from "../styles/library.css?raw";

const flat = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\s+/g, " ");

/** The declarations of `selector`'s own rule in `css`. */
const rule = (css: string, selector: string): string => {
  const body = new RegExp(`(?:^|[}\\s])${selector.replace(/[.-]/g, "\\$&")} \\{([^}]*)\\}`).exec(flat(css))?.[1];
  expect(body, selector).toBeDefined();
  return body!;
};

const padTop = (decls: string) => /padding: (calc\([^)]*\)|\S+)/.exec(decls)?.[1];

describe("the Library's place in the window", () => {
  it("fills the main area across, as a Board does", () => {
    expect(rule(panels, ".stage-main")).toContain("display: flex;");
    for (const decls of [rule(library, ".library"), rule(board, ".board")]) {
      expect(decls).toContain("flex: 1;");
      expect(decls).toContain("min-width: 0;");
    }
  });

  it("starts its header below the top bar, where a Board's starts", () => {
    expect(padTop(rule(library, ".lib-head"))).toBe(padTop(rule(board, ".board-head")));
    expect(padTop(rule(library, ".lib-head"))).toContain("var(--title-h)");
  });

  it("keeps the details clear of the top bar's meters too", () => {
    expect(padTop(rule(library, ".lib-aside"))).toContain("var(--title-h)");
  });
});
