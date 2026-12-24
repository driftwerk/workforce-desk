// Rooms and boards in a grid's pane, beside sessions, agents and terminals:
// each the view Desk already has (the room with its composer, the board with
// its filters and drag), shown under the pane's own header, which says what
// it is. A pane the Floor was put in, kept as saved, points to the Overview.

import { useEffect, useMemo } from "react";
import { create } from "zustand";
import { Board, NARROW_PX } from "../board/BoardView";
import { FILTERS, type BoardFilter } from "../board/board";
import { useBoard } from "../board/store";
import { hubNameOf, useSyncHubs } from "../board/syncStore";
import { useChat } from "../chat/store";
import { SYSTEM_TITLE, syncStatus, targetWords } from "../hub/boardSync";
import { useDesk } from "../hub/store";
import { RoomPaneContext, type RoomPane } from "../rooms/inPane";
import { useAuthor } from "../rooms/names";
import { memberKey } from "../rooms/routing";
import { RoomView } from "../rooms/RoomView";
import { Marks, useRoomMarker } from "../unread/Marks";
import type { PaneContent } from "./engine";
import { openInMain } from "./elsewhere";

export type ViewKind = "room" | "board" | "floor";

/** Below this width (px) a board's pane shows a column at a time
 *  (grids.css, kept in step by kinds.test.tsx). */
export const NARROW_PANE = NARROW_PX;
/** Below this height (px) a board's pane shows its counts. */
export const SHORT_PANE = 240;

export const isView = (c: PaneContent | null | undefined): c is Extract<PaneContent, { kind: ViewKind }> =>
  c?.kind === "room" || c?.kind === "board" || c?.kind === "floor";

/** A room, a board or a kept Floor pane, drawn small in its pane's header. */
export function KindIcon({ kind }: { kind: ViewKind }) {
  return (
    <svg className="gpane-kind" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      {kind === "floor" ? (
        <>
          <rect x="2" y="2" width="5" height="5" rx="1" />
          <rect x="9" y="2" width="5" height="5" rx="1" />
          <rect x="2" y="9" width="5" height="5" rx="1" />
          <rect x="9" y="9" width="5" height="5" rx="1" />
        </>
      ) : kind === "board" ? (
        <>
          <rect x="2" y="2" width="3" height="12" rx="1" />
          <rect x="6.5" y="2" width="3" height="8" rx="1" />
          <rect x="11" y="2" width="3" height="10" rx="1" />
        </>
      ) : (
        <path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z" />
      )}
    </svg>
  );
}

/** What a room's, a board's or a Floor pane's header says. */
export interface ViewLabel {
  kind: ViewKind;
  name: string;
  meta: string;
  /** What it shows is gone: the room or board deleted, or the retired Floor. */
  gone: boolean;
}

/** The sync a board's header says: "Jira SHOP · synced". */
const syncLine = (b: NonNullable<ReturnType<typeof useBoard.getState>["boards"][string]>, hub: string): string | null => {
  const status = syncStatus(b, hub);
  if (!b.sync || !status) return null;
  return `${SYSTEM_TITLE[b.sync.system]} ${targetWords(b.sync.system, b.sync.target)} · ${status.kind === "synced" ? "synced" : status.kind === "paused" ? "paused" : "sync problem"}`;
};

/** The header of a pane showing a room, a board or a kept Floor; null for
 *  any other. */
export function useViewLabel(content: PaneContent | null): ViewLabel | null {
  const room = useDesk((s) => (content?.kind === "room" ? s.rooms[content.room] : undefined));
  const roomsLoaded = useDesk((s) => s.loaded);
  const author = useAuthor();
  const board = useBoard((s) => (content?.kind === "board" ? s.boards[content.board] : undefined));
  const boardsRead = useBoard((s) => s.supported !== null);
  const tickets = useBoard((s) =>
    content?.kind === "board" ? Object.values(s.tickets).filter((t) => t.board === content.board && t.state !== "dropped").length : 0,
  );
  const kept = useSyncHubs((s) => s.hubs);
  const paired = useChat((s) => s.hubs);
  if (content?.kind === "room") {
    if (!room) return { kind: "room", name: "Room", meta: roomsLoaded ? "no longer here" : "", gone: roomsLoaded };
    const members = room.members.map((m) => author(memberKey(m)).name);
    return { kind: "room", name: room.name, meta: `Room · ${[...members, "you"].join(", ")}`, gone: false };
  }
  if (content?.kind === "board") {
    if (!board) return { kind: "board", name: "Board", meta: boardsRead ? "no longer here" : "", gone: boardsRead };
    const sync = board.sync ? syncLine(board, hubNameOf(board.sync.via, kept, paired)) : null;
    return {
      kind: "board",
      name: board.name,
      meta: sync ?? [board.prefix, `${tickets} ${tickets === 1 ? "ticket" : "tickets"}`].filter(Boolean).join(" · "),
      gone: false,
    };
  }
  if (content?.kind === "floor") return { kind: "floor", name: "Floor", meta: "now the Overview", gone: true };
  return null;
}

// ── Each kind's header extras ──────────────────────────────────────────────

/** A board pane's filter, by pane, for as long as Desk runs: its header's
 *  chips and its body read the same one. */
export const usePaneFilters = create<Record<string, BoardFilter>>(() => ({}));

const filterKey = (gridId: string, paneId: string) => `${gridId}/${paneId}`;

export const setPaneFilter = (gridId: string, paneId: string, f: BoardFilter): void =>
  usePaneFilters.setState({ [filterKey(gridId, paneId)]: f });

/** A pane's filter is forgotten: it closed, or shows another board. */
export const clearPaneFilter = (gridId: string, paneId: string): void =>
  usePaneFilters.setState((s) => {
    const key = filterKey(gridId, paneId);
    if (!(key in s)) return s;
    const { [key]: _gone, ...rest } = s;
    return rest;
  }, true);

export const usePaneFilter = (gridId: string, paneId: string): BoardFilter => usePaneFilters((s) => s[filterKey(gridId, paneId)] ?? "all");

/** A board pane's filter, in its header: All, Waiting on me, Pinned. */
export function BoardChips({ gridId, paneId }: { gridId: string; paneId: string }) {
  const filter = usePaneFilter(gridId, paneId);
  return (
    <span className="gpane-chips search-filters" role="group" aria-label="Show">
      {FILTERS.map((f) => (
        <button key={f.id} type="button" className="chip-btn" aria-pressed={filter === f.id} onClick={() => setPaneFilter(gridId, paneId, f.id)}>
          {f.label}
        </button>
      ))}
    </span>
  );
}

/** A room pane's badge: what's unread in it, as its sidebar row says. */
export function RoomPaneMarks({ room }: { room: string }) {
  return <Marks badge={useRoomMarker(room)} />;
}

// ── Bodies ─────────────────────────────────────────────────────────────────

/** A room in a pane: its timeline and composer, read as the room view reads
 *  (while it's on screen); a thread opens in Rooms. */
export function RoomPaneBody({ room: id }: { room: string }) {
  const room = useDesk((s) => s.rooms[id]);
  const loaded = useDesk((s) => s.loaded);
  const connected = useDesk((s) => s.connected);
  // Its timeline is read here, as Rooms reads the room it shows, and again
  // when the hub is back after a restart.
  useEffect(() => {
    if (!connected) return;
    const desk = useDesk.getState();
    if (!desk.hub) return;
    if (desk.windows[id]) void desk.reloadRoom(id);
    else void desk.page(id, null, "newest").catch(() => undefined);
  }, [id, connected]);
  const inPane = useMemo<RoomPane>(() => ({ openThread: (r, thread) => openInMain({ kind: "thread", room: r, thread }) }), []);
  if (!room) {
    return (
      <div className="pane-note">
        <p className="muted small">{loaded ? "This room is no longer on this computer." : "Reading the room…"}</p>
      </div>
    );
  }
  return (
    <RoomPaneContext.Provider value={inPane}>
      <RoomView key={room.id} room={room} />
    </RoomPaneContext.Provider>
  );
}

/** A board in a pane, with the filter its header shows. */
export function BoardPaneBody({ gridId, paneId, board }: { gridId: string; paneId: string; board: string }) {
  const filter = usePaneFilter(gridId, paneId);
  // Its filter goes with it: when the pane closes, or shows another board.
  useEffect(() => () => clearPaneFilter(gridId, paneId), [gridId, paneId, board]);
  const pane = useMemo(
    () => ({
      board,
      filter,
      onFilter: (f: BoardFilter) => setPaneFilter(gridId, paneId, f),
      // A popup over the grid here, which a side panel would squeeze; a
      // grid's own window has neither, and sends it to the main window.
      openTicket: (id: string) => (useDesk.getState().detached ? openInMain({ kind: "ticket", id }) : useBoard.getState().openPopup(id)),
    }),
    [board, filter, gridId, paneId],
  );
  return <Board pane={pane} />;
}

/** A pane the Floor was put in: the Floor is the Overview now, a
 *  dashboard the main window shows. */
export function FloorPaneBody() {
  return (
    <div className="pane-note">
      <p className="muted small">The Floor is now the Overview: a dashboard of what runs and what waits on you.</p>
      <button type="button" className="btn btn-sm" onClick={() => openInMain({ kind: "overview" })}>
        Open the Overview
      </button>
    </div>
  );
}
