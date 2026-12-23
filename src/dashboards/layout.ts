import { newId } from "../grids/model";
import { PRESETS, presetIn, type LibraryContent, type Pane, type Rect } from "../grids/engine";
import type { Dashboard, Placement, Plan } from "./api";

// A dashboard's layout as Grids' panes, so every change to it is one of
// grids/engine.ts's: an area is a pane, and what it shows the pane's
// Library content.

/** A layout a dashboard can take, by the id its hub knows it by. */
export interface DashboardPreset {
  id: string;
  name: string;
  rects: readonly Rect[];
}

/** Grids' layouts but 3 × 3, then a sidebar beside the main area, and a big
 *  view over a strip of three: as the hub lays dashboards out. */
export const DASHBOARD_PRESETS: readonly DashboardPreset[] = [
  ...PRESETS.filter((p) => p.id !== "nine").map((p) => (p.id === "one" ? { ...p, name: "One area" } : p)),
  {
    id: "sidebar",
    name: "Sidebar + main",
    rects: [
      { x: 0, y: 0, w: 3, h: 12 },
      { x: 3, y: 0, w: 9, h: 12 },
    ],
  },
  {
    id: "strip",
    name: "Big view + strip",
    rects: [
      { x: 0, y: 0, w: 12, h: 8 },
      { x: 0, y: 8, w: 4, h: 4 },
      { x: 4, y: 8, w: 4, h: 4 },
      { x: 8, y: 8, w: 4, h: 4 },
    ],
  },
];

/** The layout a new dashboard takes. */
export const NEW_PRESET = "quarters";

/** A new area's id. */
export const areaId = (): string => `a-${newId().replace(/-/g, "").slice(0, 12)}`;

/** What placement `p` shows, as a pane holds it. */
export const contentOf = (p: Pick<Placement, "hub" | "item" | "follow">): LibraryContent => ({ kind: "library", hub: p.hub, item: p.item, follow: p.follow });

/** A dashboard's areas as panes, each holding what it shows. */
export const panesOf = (plan: Pick<Plan, "areas" | "placements">): Pane[] =>
  plan.areas.map((a) => {
    const shown = plan.placements.find((p) => p.area === a.id);
    return { id: a.id, rect: a.rect, content: shown ? contentOf(shown) : null };
  });

/** What pane `p` shows, when it's an item of a Library. */
export const libraryIn = (p: Pick<Pane, "content">): LibraryContent | null => (p.content?.kind === "library" ? p.content : null);

/** `plan` laid out as `panes`. */
export const withPanes = (plan: Plan, panes: readonly Pane[]): Plan => ({
  ...plan,
  areas: panes.map(({ id, rect }) => ({ id, rect })),
  placements: panes.flatMap((p) => {
    const c = libraryIn(p);
    return c ? [{ area: p.id, hub: c.hub, item: c.item, follow: c.follow }] : [];
  }),
});

/** What a save of `d` keeps. */
export const planOf = (d: Dashboard): Plan => ({ name: d.name, areas: d.areas, placements: d.placements, theme: d.theme });

/** The preset the layout is exactly, if any. */
export const presetOfPanes = (panes: readonly Pane[]): string | null => presetIn(DASHBOARD_PRESETS, panes);
