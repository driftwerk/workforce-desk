// What a pane opens that only Desk's main window can show: a room's thread
// (in Rooms), a ticket (in its panel beside the view), a session (in its
// card there), an item of Needs you and the Overview. In the main window it opens there; from a grid's own
// window it's sent to the main window, which opens it and comes forward
// (shell/elsewhere.ts, the main window's alone).

import { emitTo } from "@tauri-apps/api/event";
import { useBoard } from "../board/store";
import { openOverview } from "../dashboards/store";
import { useDesk } from "../hub/store";
import { openNeed } from "../needs/store";
import { inApp } from "../platform";
import { openTarget } from "../shell/navigate";

export type Elsewhere = { kind: "thread"; room: string; thread: string } | { kind: "ticket"; id: string } | { kind: "session"; key: string } | { kind: "need"; hubId: string; id: string } | { kind: "overview" };

export const ELSEWHERE_EVENT = "desk-open";

/** Opens `what` here. */
export const openHere = (what: Elsewhere): void => {
  switch (what.kind) {
    case "thread":
      return openTarget({ kind: "room", roomId: what.room, threadId: what.thread });
    case "ticket":
      return useBoard.getState().openTicket(what.id);
    case "session":
      return openTarget({ kind: "session", sessionId: what.key }, { beside: true });
    case "need":
      return openNeed(what.hubId, what.id);
    case "overview":
      return openOverview();
  }
};

/** Opens `what` in the main window: here when this is it. */
export const openInMain = (what: Elsewhere): void => {
  if (inApp && useDesk.getState().detached) void emitTo("main", ELSEWHERE_EVENT, what).catch(() => undefined);
  else openHere(what);
};
