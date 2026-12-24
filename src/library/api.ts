import type { ActionFor, Cell, FeedFrame } from "@workforce/rich";
import { hubCall } from "../hub/client";
import type { HubRef } from "../hub/net";

// Your Library on a hub: the feeds, widgets and apps your agents made there,
// each a draft until published. A hub that keeps one says `desk.library` on
// its link, and `library_changed` whenever an item changes or a feed you
// watch has new data. One that runs apps' actions says `desk.library_apps`.

/** What a hub that keeps your Library says on its link. */
export const LIBRARY_FEATURE = "desk.library";
/** What a hub that runs its apps' actions on your click says on its link. */
export const APPS_FEATURE = "desk.library_apps";

export type ItemKind = "feed" | "widget" | "app";
export type ItemStatus = "draft" | "published";

/** When a feed's data is fetched again. */
export type Refresh = { mode: "live"; every_secs: number } | { mode: "every"; every_secs: number } | { mode: "on_open"; max_age_secs: number };

/** One of the streams a hub serves itself, behind its built-in feeds. */
export type StreamKey = "sessions" | "needs" | "plans" | "pipelines" | "agenda" | "timeline" | "activity";

/** A feed on another hub, named by the hub's id, that a linked feed
 *  shows: Desk reads it there, and the hub the linked feed is on never
 *  does. */
export interface Link {
  hub: string;
  feed: string;
}

/** What an item reads, or runs: a feed's own tool, the hub's own stream (a
 *  built-in feed's), the feed of another hub's a linked feed shows, a feed
 *  (a widget's, or a feed's input, named `input`), with the stream it shows
 *  when it's built in and where it leads when it's linked, or an app's
 *  action and the tool that undoes it. A feed's `name` is null once it was
 *  removed from the Library. */
export type Wire =
  | { kind: "tool"; tool: string; refresh: Refresh }
  | { kind: "stream"; stream: StreamKey }
  | ({ kind: "linked" } & Link)
  | { kind: "feed"; id: string; name: string | null; tool: string | null; refresh: Refresh | null; input?: string; stream?: StreamKey; linked?: Link }
  | { kind: "action"; name: string; label: string; tool: string; for: ActionFor; undo: string | null };

/** An item, or one of the reader's dashboards, that uses another. */
export interface UsedBy {
  id: string;
  kind: ItemKind | "dashboard";
  name: string;
}

/** One item of your Library, as its hub lists it. `version` is its latest
 *  version, `published` the one others see (none while a draft); `spec` is
 *  the published one's, else the latest's. `mine` when you own it: only
 *  then can you publish, change or delete it. `builtin` when the hub comes
 *  with it (absent from older hubs): no one can change it. */
export interface Item {
  id: string;
  kind: ItemKind;
  name: string;
  description: string;
  status: ItemStatus;
  version: number;
  published: number | null;
  shared: boolean;
  mine: boolean;
  agent: string;
  updated_at: string;
  builtin?: boolean;
  spec: Record<string, unknown>;
  wired: Wire[];
  used_by: UsedBy[];
}

/** One item with its specs: the published one, the newer draft when there
 *  is one, the version asked for as the reader is shown it, and a feed's
 *  latest data. */
export interface ItemDetail {
  entry: Item;
  spec: unknown;
  draft: unknown;
  shown: { version: number; spec: unknown } | null;
  data: Pick<FeedRead, "frame" | "rows" | "fetched_at" | "error" | "refreshing" | "sealed"> | null;
}

/** One feed of a copied widget, as its own hub names it. */
export interface CopiedFeed {
  id: string;
  name: string;
}

/** A widget shown on hub `hub`, to be copied into your own Library. */
export interface Copy {
  hub: string;
  name: string;
  description: string;
  spec: unknown;
  feeds: CopiedFeed[];
}


/** A feed's data as a read returns it: `same` when it matches the
 *  fingerprint sent, and then without its frame. `grant` names the helper
 *  whose OK it waits for, which only you, its owner, can give. A built-in
 *  feed names the link frames after which it's read again (`floor_changed`…). */
export interface FeedRead {
  id: string;
  frame: FeedFrame | null;
  rows: number;
  fingerprint: string | null;
  error: string | null;
  grant?: string | null;
  fetched_at: string | null;
  refreshing: boolean;
  sealed: boolean;
  same?: true;
  signals?: string[];
}

/** What a read of feeds answers: the feeds it found, and those it didn't. */
export interface FeedsRead {
  feeds: FeedRead[];
  missing: string[];
}

/** A click on an app's action: the version shown, the action, and the
 *  rows (each by column key) or form it binds. */
export interface Click {
  version: number;
  action: string;
  rows?: Record<string, Cell>[];
  form?: Record<string, unknown>;
}

/** What a click did: how many calls ran, waited for a go-ahead, or failed,
 *  in words, and the click to undo when what ran can be. */
export interface Acted {
  said: string;
  done: number;
  asked: number;
  failed: string[];
  undo: string | null;
}

/** What an undo did, and the click to undo again when some of it failed. */
export interface Undone {
  said: string;
  failed: string[];
  undo: string | null;
}

/** A helper's ask to use its tools, raised from a feed waiting for it:
 *  the request to decide, its question and what it may do, a line each,
 *  and whether you may allow it for everyone. */
export interface GrantAsk {
  request_id: string;
  question: string;
  lines: string[];
  everyone: boolean;
}

/** What the list is narrowed to: a status and words to search for. */
export interface LibraryQuery {
  status: ItemStatus | null;
  q: string;
}

const itemPath = (id: string): string => `/api/desk/library/${encodeURIComponent(id)}`;

/** The list's query string: only what narrows it. */
export const queryOf = ({ status, q }: LibraryQuery): string => {
  const params = new URLSearchParams([...(status ? [["status", status]] : []), ...(q.trim() ? [["q", q.trim()]] : [])]).toString();
  return params ? `?${params}` : "";
};

/** Your Library on hub `hub`. */
export const libraryOf = (hub: HubRef) => ({
  list: async (query: LibraryQuery): Promise<Item[]> => (await hubCall<{ items: Item[] }>(hub, "GET", `/api/desk/library${queryOf(query)}`)).items,
  /** Item `id`, and when `version` is given, that version as you're
   *  shown it. */
  get: (id: string, version?: number): Promise<ItemDetail> => hubCall<ItemDetail>(hub, "GET", version === undefined ? itemPath(id) : `${itemPath(id)}?v=${version}`),
  /** Publishes the latest version of item `id`, or takes it back to a
   *  draft. */
  publish: (id: string, draft: boolean): Promise<unknown> => hubCall(hub, "POST", `${itemPath(id)}/publish`, draft ? { draft: true } : {}),
  /** Deletes item `id`; one a dashboard shows only when `force`. */
  remove: (id: string, force: boolean): Promise<unknown> => hubCall(hub, "DELETE", `${itemPath(id)}${force ? "?force=true" : ""}`),
  /** The ask of the helper your feed `id` waits for, raised or the one
   *  already waiting; null once the helper may use its tools. */
  allow: async (id: string): Promise<GrantAsk | null> => (await hubCall<{ ask: GrantAsk | null }>(hub, "POST", `${itemPath(id)}/allow`, {})).ask,
  /** Reads feeds and watches them for two minutes: only those whose data
   *  differs from the fingerprint sent come with a frame. */
  readFeeds: (feeds: { id: string; fingerprint?: string }[]): Promise<FeedsRead> => hubCall<FeedsRead>(hub, "POST", "/api/desk/library/feeds/read", { feeds }),
  /** Copies a widget shown on another hub into your Library on this one,
   *  as a draft whose feeds stay linked to that hub's. */
  copy: (copy: Copy): Promise<{ item: Item; said: string }> => hubCall(hub, "POST", "/api/desk/library/copy", copy),
  /** Runs an action of app `id` on your click. */
  act: (id: string, click: Click): Promise<Acted> => hubCall<Acted>(hub, "POST", `/api/desk/library/apps/${encodeURIComponent(id)}/act`, click),
  /** Puts back what click `action` did. */
  undo: (action: string): Promise<Undone> => hubCall<Undone>(hub, "POST", `/api/desk/library/undo/${encodeURIComponent(action)}`, {}),
});
