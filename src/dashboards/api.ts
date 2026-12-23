import { hubCall } from "../hub/client";
import type { HubRef } from "../hub/net";
import type { Follow, Rect } from "../grids/engine";

// Your dashboards, kept on Desk's own hub beside your Library: each a name,
// areas laid out on a grid of twelfths as Grids lays out panes (an area out
// of the layout is parked, keeping what it shows), what each area shows (an
// item of a Library on any of your hubs) and a theme. A save names the
// revision it was made from, and one made from an older revision gets the
// dashboard as it is now.

/** Desk's own theme, as a dashboard names it. */
export const DESK_THEME = "desk";

/** One area: its place, or none while parked. */
export interface Area {
  id: string;
  rect: Rect | null;
}

/** What area `area` shows: item `item` of the Library on the hub whose
 *  account is `hub` (`local` for Desk's own). */
export interface Placement {
  area: string;
  hub: string;
  item: string;
  follow: Follow;
}

/** What a save keeps. */
export interface Plan {
  name: string;
  areas: Area[];
  placements: Placement[];
  theme: string;
}

export interface Dashboard extends Plan {
  id: string;
  owner: string;
  revision: number;
  created_at: string;
  updated_at: string;
}

/** What a save answers: the dashboard as kept, or, when someone saved it
 *  since, as it is now and why. */
export interface Kept {
  dashboard: Dashboard;
  stale?: true;
  said?: string;
}

const path = (id: string): string => `/api/desk/dashboards/${encodeURIComponent(id)}`;

/** Your dashboards on hub `hub`. */
export const dashboardsOf = (hub: HubRef) => ({
  list: async (): Promise<Dashboard[]> => (await hubCall<{ dashboards: Dashboard[] }>(hub, "GET", "/api/desk/dashboards")).dashboards,
  /** A new dashboard called `name`, laid out as preset `preset`. */
  create: async (name: string, preset: string): Promise<Dashboard> =>
    (await hubCall<{ dashboard: Dashboard }>(hub, "POST", "/api/desk/dashboards", { name, preset })).dashboard,
  save: (id: string, revision: number, plan: Plan): Promise<Kept> => hubCall<Kept>(hub, "PUT", path(id), { revision, plan }),
  remove: (id: string): Promise<unknown> => hubCall(hub, "DELETE", path(id)),
});
