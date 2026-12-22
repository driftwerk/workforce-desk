import type { Importance, NoticeOpen } from "../chat/types";
import { HubError, hubCall, noRoute } from "../hub/client";
import type { HubRef } from "../hub/net";

// A person's notifications on an agent's hub: the ledger of what its agents
// sent them and what became of each, how they want each agent's (the mute,
// quiet hours, limits and copies the hub enforces for every computer), and
// what its agents promised to tell them. A hub that has them says
// `desk.notices` on its link, and `notices_changed` when any of it moves.

/** What a hub that keeps notifications says on its link. */
export const NOTICES_FEATURE = "desk.notices";

/** What a hub whose History holds the reminders that fired, and lets you
 *  delete from it, says on its link. */
export const HISTORY_FEATURE = "desk.notices.history";

/** Quiet hours in the person's own time, `HH:MM:SS`: from is in them,
 *  until isn't, and they may run over midnight. */
export interface QuietHours {
  from: string;
  until: string;
}

/** How a person wants one agent's notifications, as its hub enforces them. */
export interface NoticePrefs {
  muted: boolean;
  slack_copy: boolean;
  voice_copy: boolean;
  quiet: QuietHours | null;
  quiet_important_through: boolean;
  per_hour: number;
  important_per_hour: number;
  /** The IANA zone the quiet hours are in. */
  time_zone: string | null;
}

/** The most an agent may be let send in an hour, and of those, important. */
export const MAX_PER_HOUR = 60;
export const MAX_IMPORTANT_PER_HOUR = 10;

/** This computer's IANA time zone. */
export const timeZone = (): string | null => Intl.DateTimeFormat().resolvedOptions().timeZone || null;

const prefsPath = (agent: string): string => `/api/desk/agents/${encodeURIComponent(agent)}/notice-prefs`;

/** Your notifications on hub `hub`. */
export const noticesOf = (hub: HubRef) => ({
  /** How you want `agent`'s. */
  prefs: async (agent: string): Promise<NoticePrefs> => (await hubCall<{ prefs: NoticePrefs }>(hub, "GET", prefsPath(agent))).prefs,
  /** Sets all of how you want `agent`'s, in this computer's time zone: how
   *  they stand after, as the hub keeps them. */
  setPrefs: async (agent: string, prefs: NoticePrefs): Promise<NoticePrefs> =>
    (await hubCall<{ prefs: NoticePrefs }>(hub, "PUT", prefsPath(agent), { ...prefs, time_zone: timeZone() })).prefs,
});

/** Why a notification was kept but not popped up. */
export type Held = "quiet" | "muted" | "limited";

/** What has become of a notification. */
export type NoticeState = "unseen" | "seen" | "opened" | "dismissed";

/** What you did with one, on this computer or another. */
export type NoticeAction = "opened" | "dismissed" | "seen";

/** Which of your notifications a history page holds. */
export type Show = "all" | "unseen" | "important" | "held";

/** What a row of your History is: a notification an agent sent, a
 *  reminder that fired, or an item of your Needs you list popping up. */
export type NoticeKind = "notification" | "reminder" | "needs_you";

/** What each kind is called in a sentence. */
export const KIND_WORD: Record<NoticeKind, string> = { notification: "notification", reminder: "reminder", needs_you: "question" };

/** One notification, as its hub's ledger keeps it. */
export interface Notice {
  id: string;
  agent_id: string;
  /** Unsaid by a hub whose History holds notifications alone. */
  kind?: NoticeKind;
  title: string;
  body: string;
  open: NoticeOpen | null;
  importance: Importance;
  held: Held | null;
  state: NoticeState;
  acted_at: string | null;
  /** The computer it was opened or dismissed on. */
  acted_on: string | null;
  session_id: string | null;
  message_id: string | null;
  created_at: string;
  /** The item of your Needs you list it popped up. */
  item?: string;
}

/** What `n` is. */
export const kindOf = (n: Pick<Notice, "kind">): NoticeKind => n.kind ?? "notification";

/** Whether `n` waits for you, as its hub counts it: nobody has seen or
 *  acted on it, and it was sent, or held only for your quiet hours. */
export const unseen = (n: Pick<Notice, "state" | "held">): boolean => n.state === "unseen" && (n.held === null || n.held === "quiet");

/** A page of your history on one hub, and how many of yours wait there. */
export interface HistoryPage {
  notices: Notice[];
  unseen: number;
}

/** Where a history page starts: past the notification `id`, sent `at`. */
export interface Before {
  at: string;
  id: string;
}

/** The most a history page holds, and a state read asks after. */
export const PAGE_MAX = 200;
export const STATES_MAX = 200;

/** What a promise waits on, as the agent that made it said: all of some
 *  PRs merged, a CI run finished, a ticket in a state, a job's next run, or
 *  a check the agent runs. */
export type Condition = Partial<Record<"prs" | "ci" | "ticket" | "job" | "check", Record<string, unknown>>>;

/** What an agent promised to tell you once something is true. */
export interface NoticePromise {
  id: string;
  agent_id: string;
  title: string;
  condition: Condition;
  state: "waiting" | "told" | "failed" | "cancelled";
  created_at: string;
  expires_at: string;
}

const query = (params: Record<string, string | number | undefined>): string => {
  const q = new URLSearchParams(Object.entries(params).flatMap(([k, v]) => (v === undefined ? [] : [[k, String(v)]])));
  return q.size ? `?${q}` : "";
};

/** `ids` in turns a hub answers at once. */
const inTurns = <T,>(ids: readonly T[], size: number): T[][] => Array.from({ length: Math.ceil(ids.length / size) }, (_, i) => ids.slice(i * size, (i + 1) * size));

/** Your history, and what to do with it, on hub `hub`. */
export const historyOf = (hub: HubRef) => ({
  /** A page of your notifications, newest first: `agent`'s only, when
   *  named, past `before`, when given. */
  page: (filter: { show: Show; agent?: string; before?: Before; limit: number }): Promise<HistoryPage> =>
    hubCall<HistoryPage>(
      hub,
      "GET",
      `/api/desk/notices${query({ show: filter.show, agent: filter.agent, before: filter.before?.at, before_id: filter.before?.id, limit: filter.limit })}`,
    ),
  /** Those of `ids` that are yours, as they now stand. */
  states: async (ids: readonly string[]): Promise<Notice[]> =>
    (await Promise.all(inTurns(ids, STATES_MAX).map((turn) => hubCall<{ notices: Notice[] }>(hub, "POST", "/api/desk/notices/state", { ids: turn })))).flatMap(
      (r) => r.notices,
    ),
  /** Notes what you did with notification `id` on `computer`: it as it now
   *  stands (the first Open or Dismiss wins). */
  act: async (id: string, action: NoticeAction, computer: string | null): Promise<Notice> =>
    (await hubCall<{ notice: Notice }>(hub, "POST", `/api/desk/notices/${encodeURIComponent(id)}/act`, { action, ...(computer ? { computer } : {}) })).notice,
  /** Marks all of yours (`agent`'s, when named) seen. */
  seenAll: (agent?: string): Promise<unknown> => hubCall(hub, "POST", "/api/desk/notices/seen", agent ? { agent } : {}),
  /** Deletes `id` from your History: the agent still knows it sent it. */
  remove: (id: string): Promise<unknown> => hubCall(hub, "DELETE", `/api/desk/notices/${encodeURIComponent(id)}`),
  /** Deletes all of yours (`agent`'s, when named) from your History. */
  clear: (agent?: string): Promise<unknown> => hubCall(hub, "POST", "/api/desk/notices/clear", agent ? { agent } : {}),
  /** What its agents promised to tell you; null where the hub makes no
   *  promises. */
  promises: (): Promise<NoticePromise[] | null> =>
    hubCall<{ promises: NoticePromise[] }>(hub, "GET", "/api/desk/promises").then(
      (r) => r.promises,
      (e: unknown) => {
        if (noRoute(e) || (e instanceof HubError && (e.status === 404 || e.status === 405))) return null;
        throw e;
      },
    ),
  /** Cancels promise `id`: nothing is told. */
  cancelPromise: (id: string): Promise<unknown> => hubCall(hub, "POST", `/api/desk/promises/${encodeURIComponent(id)}/cancel`),
});
