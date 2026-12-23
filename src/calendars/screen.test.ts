// Calendars as a main screen, as Boards and the others are. jsdom lays
// nothing out, so this reads the rules that do it.
import { describe, expect, it } from "vitest";
import board from "../styles/board.css?raw";
import calendars from "../styles/calendars.css?raw";

const flat = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\s+/g, " ");

/** The declarations of `selector`'s own rule in `css`. */
const rule = (css: string, selector: string): string => {
  const body = new RegExp(`(?:^|[}\\s])${selector.replace(/[.-]/g, "\\$&")} \\{([^}]*)\\}`).exec(flat(css))?.[1];
  expect(body, selector).toBeDefined();
  return body!;
};

const padTop = (decls: string) => /padding: (calc\((?:[^()]|\([^()]*\))*\)|\S+)/.exec(decls)?.[1];

describe("Calendars' place in the window", () => {
  it("fills the main area across, as a Board does", () => {
    for (const decls of [rule(calendars, ".calendars-view"), rule(board, ".board")]) {
      expect(decls).toContain("flex: 1;");
      expect(decls).toContain("min-width: 0;");
    }
  });

  it("starts its header, its aside and its empty state below the top bar, where a Board's header starts", () => {
    const boards = padTop(rule(board, ".board-head"));
    expect(boards).toContain("var(--title-h)");
    for (const selector of [".cal-head", ".cal-aside", ".calendars-empty"]) expect(padTop(rule(calendars, selector)), selector).toBe(boards);
  });
});
