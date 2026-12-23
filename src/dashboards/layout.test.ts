import { describe, expect, it } from "vitest";
import { tiles } from "../grids/engine";
import type { Plan } from "./api";
import { DASHBOARD_PRESETS, panesOf, presetOfPanes, withPanes } from "./layout";

const plan: Plan = {
  name: "Money",
  theme: "desk",
  areas: [
    { id: "a", rect: { x: 0, y: 0, w: 3, h: 12 } },
    { id: "b", rect: { x: 3, y: 0, w: 9, h: 12 } },
    { id: "c", rect: null },
  ],
  placements: [
    { area: "b", hub: "local", item: "w1", follow: "published" },
    { area: "c", hub: "team", item: "w2", follow: "3" },
  ],
};

describe("a dashboard's layout", () => {
  it("offers Grids' layouts but 3 × 3, and the two of the mockup, each covering the grid", () => {
    expect(DASHBOARD_PRESETS.map((p) => p.id)).toEqual(["one", "halves", "thirds", "quarters", "focus", "sidebar", "strip"]);
    for (const p of DASHBOARD_PRESETS) expect(tiles(p.rects.map((rect, i) => ({ id: String(i), rect, content: null }))), p.id).toBe(true);
  });

  it("is Grids' panes, each holding what its area shows, and back", () => {
    const panes = panesOf(plan);
    expect(panes.map((p) => [p.id, p.rect === null, p.content])).toEqual([
      ["a", false, null],
      ["b", false, { kind: "library", hub: "local", item: "w1", follow: "published" }],
      ["c", true, { kind: "library", hub: "team", item: "w2", follow: "3" }],
    ]);
    expect(withPanes(plan, panes)).toEqual(plan);
    expect(presetOfPanes(panes)).toBe("sidebar");
    expect(presetOfPanes(panes.map((p) => (p.id === "a" ? { ...p, rect: { x: 0, y: 0, w: 4, h: 12 } } : p)))).toBeNull();
  });
});
