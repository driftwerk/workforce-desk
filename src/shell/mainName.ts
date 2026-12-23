import { useChat } from "../chat/store";
import { agentKey } from "../chat/types";
import { shownGrid, useGrids } from "../grids/store";
import { useDesk } from "../hub/store";
import { openedApp, useLibrary } from "../library/store";
import { dashboardIn, useDashboards } from "../dashboards/store";

/** What the main area shows, as the breadcrumb back to it says: the room or
 *  agent open in Rooms, the grid, or the Dashboard. */
export function useMainName(): string {
  const view = useDesk((s) => s.view);
  const room = useDesk((s) => (s.activeRoom ? s.rooms[s.activeRoom]?.name : undefined));
  const agent = useChat((s) => (s.activeAgent ? s.roster.find((a) => agentKey(a) === s.activeAgent)?.name : undefined));
  const grid = useGrids((s) => shownGrid(s)?.name);
  const app = useLibrary((s) => openedApp(s)?.item.name);
  const dashboard = useDashboards((s) => dashboardIn(s, s.open)?.name);
  if (view === "floor") return "Dashboard";
  if (view === "board") return "Board";
  if (view === "notices") return "Notifications";
  if (view === "needs") return "Needs you";
  if (view === "calendars") return "Calendars";
  if (view === "library") return "Library";
  if (view === "apps") return app ?? "Apps";
  if (view === "dashboard") return dashboard ?? "Dashboards";
  if (view === "grids") return grid ?? "Grids";
  return room ?? agent ?? "Rooms";
}

/** Which thing the main area shows: it changing (a room or view picked in
 *  the sidebar) brings the main area back from behind a focused panel. */
export function useMainKey(): string {
  const view = useDesk((s) => s.view);
  const room = useDesk((s) => s.activeRoom);
  const dm = useChat((s) => s.activeAgent);
  const grid = useGrids((s) => shownGrid(s)?.id);
  const app = useLibrary((s) => s.app);
  const dashboard = useDashboards((s) => s.open);
  if (view === "apps") return `app:${app ? `${app.hubId}/${app.id}` : ""}`;
  if (view === "rooms") return room ? `room:${room}` : `dm:${dm ?? ""}`;
  if (view === "dashboard") return `dashboard:${dashboard ?? ""}`;
  return view === "grids" ? `grid:${grid ?? ""}` : view;
}
