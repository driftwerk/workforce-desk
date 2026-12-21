import { HubError } from "../hub/client";
import type { HubRef } from "../hub/net";
import { unseen, type Notice, type NoticeAction, type NoticePromise, type Show } from "../notices/api";

// A hub's notification ledger for tests, answering Desk's notification
// routes as the hub does: each person's history newest first, the first
// Open or Dismiss winning, one deleted gone from it, and promises where the
// hub makes them.

const shows: Record<Show, (n: Notice) => boolean> = {
  all: () => true,
  unseen,
  important: (n) => n.importance === "important",
  held: (n) => n.held !== null,
};

/** A notification as the ledger keeps it, sent `at`. */
export const notice = (id: string, at: number, over: Partial<Notice> = {}): Notice => ({
  id,
  agent_id: "ada",
  title: `Notification ${id}`,
  body: "",
  open: null,
  importance: "normal",
  held: null,
  state: "unseen",
  acted_at: null,
  acted_on: null,
  session_id: "s",
  message_id: `m-${id}`,
  created_at: new Date(at).toISOString(),
  ...over,
});

export class NoticesHub {
  notices: Notice[] = [];
  /** None: the hub makes no promises (its route is missing). */
  promises: NoticePromise[] | null = null;
  /** The state route fails. */
  down = false;
  /** The ids deleted from the history. */
  removed = new Set<string>();
  calls: { method: string; path: string; body?: unknown }[] = [];

  constructor(readonly ref: HubRef) {}

  /** The history: what was not deleted from it. */
  get listed(): Notice[] {
    return this.notices.filter((n) => !this.removed.has(n.id));
  }

  act(id: string, action: NoticeAction, computer: string | null, at = Date.now()): Notice | undefined {
    const n = this.listed.find((x) => x.id === id);
    if (!n) return undefined;
    const moves = action === "seen" ? n.state === "unseen" : n.state === "unseen" || n.state === "seen";
    if (moves) Object.assign(n, { state: action, acted_at: new Date(at).toISOString(), acted_on: action === "seen" ? null : computer });
    return n;
  }

  /** What the hub answers `method` `path` with `body`. */
  answer(method: string, path: string, body?: unknown): unknown {
    this.calls.push({ method, path, body });
    const url = new URL(path, "http://hub");
    const q = url.searchParams;
    if (method === "GET" && url.pathname === "/api/desk/notices") {
      const show = (q.get("show") ?? "all") as Show;
      const agent = q.get("agent");
      const kind = q.get("kind");
      const before = q.get("before");
      const beforeId = q.get("before_id") ?? "";
      const page = [...this.listed]
        .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id))
        .filter((n) => shows[show](n) && (!agent || n.agent_id === agent) && (!kind || (n.kind ?? "notification") === kind))
        .filter((n) => !before || n.created_at < before || (n.created_at === before && n.id < beforeId))
        .slice(0, Number(q.get("limit") ?? 50));
      return { notices: page, unseen: this.listed.filter((n) => unseen(n) && (!agent || n.agent_id === agent)).length };
    }
    if (method === "POST" && url.pathname === "/api/desk/notices/state") {
      if (this.down) throw new Error("the hub is down");
      const ids = (body as { ids: string[] }).ids;
      return { notices: this.listed.filter((n) => ids.includes(n.id)) };
    }
    if (method === "POST" && url.pathname === "/api/desk/notices/seen") {
      const agent = (body as { agent?: string }).agent;
      const marked = this.listed.filter((n) => (!agent || n.agent_id === agent) && n.state === "unseen");
      marked.forEach((n) => this.act(n.id, "seen", null));
      return { marked: marked.length };
    }
    if (method === "POST" && url.pathname === "/api/desk/notices/clear") {
      const agent = (body as { agent?: string }).agent;
      const gone = this.listed.filter((n) => !agent || n.agent_id === agent);
      gone.forEach((n) => this.removed.add(n.id));
      return { removed: gone.length };
    }
    const one = /^\/api\/desk\/notices\/([^/]+)$/.exec(url.pathname);
    if (method === "DELETE" && one) {
      const id = decodeURIComponent(one[1]!);
      if (!this.listed.some((n) => n.id === id)) throw new HubError(404, "no such notification");
      this.removed.add(id);
      return { removed: 1 };
    }
    const acted = /^\/api\/desk\/notices\/([^/]+)\/act$/.exec(url.pathname);
    if (method === "POST" && acted) {
      const { action, computer } = body as { action: NoticeAction; computer?: string };
      return { notice: this.act(decodeURIComponent(acted[1]!), action, computer ?? null) };
    }
    if (url.pathname.startsWith("/api/desk/promises") && this.promises === null) throw new HubError(404, "Not found");
    if (method === "GET" && url.pathname === "/api/desk/promises") return { promises: this.promises };
    const cancelled = /^\/api\/desk\/promises\/([^/]+)\/cancel$/.exec(url.pathname);
    if (method === "POST" && cancelled) {
      const p = this.promises?.find((x) => x.id === decodeURIComponent(cancelled[1]!));
      if (p) p.state = "cancelled";
      return {};
    }
    throw new Error(`no route ${method} ${path}`);
  }
}
