import "@fontsource-variable/bricolage-grotesque";
import "@fontsource-variable/figtree";
import "@fontsource-variable/geist-mono";
import { StrictMode, useEffect, useRef, type ComponentType } from "react";
import { createRoot } from "react-dom/client";
import { deskReady } from "./platform";
import { paintSavedTheme } from "./theme/boot";
import { NIGHT } from "./theme/builtin";
import { useTheme } from "./theme/store";
import { followDrops } from "./drop/native";
import { GridWindow } from "./grids/GridWindow";
import { GRID_PREFIX } from "./grids/storage";
import { DRAIN_PREFIX } from "./hubs/drain";
import { detachedGrid } from "./grids/windows";
import { followMachineSessions, machineSessions, SIDEBAR_PREFIX } from "./groups/machines";
import { deskState, restoreBeforeRender } from "./restore/boot";
import { keepFileDrafts } from "./restore/drafts";
import { mainUi } from "./restore/ui";
import { THREADS_PREFIX, threadsLast, threadsOpen } from "./threads/store";
import { followRooms, roomOrder, ROOMS_PREFIX } from "./rooms/order";
import { boardOrder } from "./board/order";
import { boardViews } from "./board/views";
import { App } from "./shell/App";
import { SECRET_WINDOW, SecretWindow } from "./machines/SecretWindow";
import { FaceWindow } from "./face/FaceWindow";
import { FACE_WINDOW } from "./face/window";
import { AlarmWindow } from "./alarms/AlarmWindow";
import { isAlarmWindow } from "./alarms/window";
import { thisWindow } from "./grids/windows";
import { loadHost } from "./shell/host";
import { followInput } from "./updates/away";
import { DeskRichHost } from "./shell/richHost";
import { ErrorBoundary } from "./ui/ErrorBoundary";
import { followAgentConfigs, followVoiceChoices, moveVoicesToHub, VOICE_PREFIX } from "./voice/choices";
import { shareHearing } from "./voice/hearing";
import { followSelectAll } from "./shell/selectAll";
import "./styles/app.css";
import "./styles/crew.css";
import "./styles/problem.css";
import "./styles/overview.css";
import "./styles/floor.css";
import "./styles/grids.css";
import "./styles/panels.css";
import "./styles/attachments.css";
import "./styles/board.css";
import "./styles/memory.css";
import "./styles/session-chrome.css";

/** Shows the window once the restored shell has been committed in its
 *  theme, on that theme's background. (Not on an animation frame: a hidden
 *  window's page never gets one.) */
function Ready() {
  return <Shown bg={useTheme().colors.bg} />;
}

function Shown({ bg }: { bg: string }) {
  const first = useRef(bg);
  useEffect(() => {
    void deskReady(first.current).catch(() => undefined);
  }, []);
  return null;
}

/** Each of a window's followers on its own: one that throws is said and
 *  never keeps the rest, or the window, from starting. */
const follow = (followers: readonly (() => void)[]): void =>
  followers.forEach((f) => {
    try {
      f();
    } catch (e) {
      console.error(`${f.name} failed:`, e);
    }
  });

// Desk's own field for a machine's password, the talking head and the
// alarms' popups are windows of their own: nothing else of the app runs in
// them.
const OWN_WINDOWS: Readonly<Record<string, ComponentType | undefined>> = {
  [SECRET_WINDOW]: SecretWindow,
  [FACE_WINDOW]: FaceWindow,
};
const Own = isAlarmWindow(thisWindow()) ? AlarmWindow : OWN_WINDOWS[thisWindow()];

// Grids, the rooms' order (and the boards', under the sidebar's), how far each conversation has been drained,
// the machines' sessions in the sidebar and how agents sound and what they're
// heard in are kept with the rest of what Desk restores.
if (!Own) {
  void deskState.register(GRID_PREFIX);
  void deskState.register(ROOMS_PREFIX);
  void deskState.register(DRAIN_PREFIX);
  void deskState.register(SIDEBAR_PREFIX);
  void deskState.register(THREADS_PREFIX);
  void deskState.register(VOICE_PREFIX);
}

// The Edit menu's Select All, in every window: what has focus decides.
followSelectAll();

// A detached grid's window shows that grid alone (see grids/GridWindow).
const grid = detachedGrid();

// What was open is put back before the shell first renders, and the window
// (made hidden, where it was) is shown once it has: no default view first.
// What this computer is (its platform, where the backend runs) is read then
// too, so every screen words itself for it from the start.
// The theme too: the window first shows in the one chosen.
// Desk's own password field paints a built-in theme of its own, never the
// saved one: nothing the page can write changes how it looks. The talking
// head wears the theme the main window tells it.
if (Own)
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <ErrorBoundary name="window" whole>
        <Own />
      </ErrorBoundary>
    </StrictMode>,
  );
else void Promise.all([
  restoreBeforeRender(grid ? [] : [mainUi, roomOrder, boardOrder, boardViews, machineSessions, threadsOpen, threadsLast]),
  loadHost().catch(() => undefined),
  paintSavedTheme().catch(() => undefined),
])
  .catch((e: unknown) => console.error("Desk's restore failed:", e))
  .then(() => {
    // Unsaved file drafts are kept in every window: a grid's own window can
    // hold a room's or an agent's composer. Whether the person is at Desk
    // counts every window, for an update to wait until they've stepped away
    // from all of them, and every window shows how agents sound. Rooms'
    // order, the machines' sessions and handing the hub how agents sound and
    // what they're heard in are the main window's; files dropped come from
    // the system's drag and drop.
    follow([keepFileDrafts, followInput, followVoiceChoices, ...(grid ? [] : [followRooms, followMachineSessions, moveVoicesToHub, shareHearing, followAgentConfigs]), followDrops]);
    createRoot(document.getElementById("root")!).render(
      <StrictMode>
        <ErrorBoundary name="window" whole>
          <DeskRichHost>{grid ? <GridWindow gridId={grid} /> : <App />}</DeskRichHost>
        </ErrorBoundary>
        <ErrorBoundary name="ready" fallback={<Shown bg={NIGHT.background} />}>
          <Ready />
        </ErrorBoundary>
      </StrictMode>,
    );
  });
