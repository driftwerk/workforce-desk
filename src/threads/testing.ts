import type { WorkChannel } from "../chat/channels";
import type { ListedThread } from "./list";

/** A boss's helper on row `row-1`, as its hub lists it, changed by `over`. */
export const helperChild = (over: Partial<WorkChannel> = {}): WorkChannel => ({
  conversation: "c-1",
  item: null,
  helps: "ask-1",
  name: "Larkspur PRs",
  handle: null,
  anchor: "row-1",
  title: "",
  ticket: null,
  pr: null,
  state: "open",
  paused: null,
  pausedSaid: null,
  resumable: true,
  running: false,
  queued: false,
  sessions: [],
  replies: 0,
  lastAt: null,
  needs: 0,
  doneEvidence: null,
  ticketTitle: null,
  openedAt: null,
  archivesAt: null,
  slack: null,
  read: null,
  unread: null,
  ...over,
});

/** DM thread `parent` as a hub lists it, with nothing named or marked but
 *  what `over` says. */
export const listed = (parent: string, over: Partial<ListedThread> = {}): ListedThread => ({
  parent,
  replies: 2,
  lastAt: "2026-12-26T12:00:00Z",
  authors: ["agent"],
  working: false,
  name: null,
  snippet: null,
  mark: null,
  helper: null,
  origin: null,
  unread: null,
  anchor: null,
  summary: null,
  line: null,
  ...over,
});
