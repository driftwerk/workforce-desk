import { hubCall } from "../hub/client";
import type { HubRef } from "../hub/net";

// Talks between agents (DW-1020): an agent of yours on one hub talking to
// an agent on a hub you linked, with your OK. The hub that keeps them says
// `desk.talks` on its link, and `talks_changed` whenever one of them, or
// one of your OKs for a pair, changes. Only your own routes here decide a
// request, step in, stop or revoke: nothing an agent writes can.

export const TALKS_FEATURE = "desk.talks";
/** Declared by a hub whose talks the other hub holds to its limits. An
 *  older one keeps talks too, but may run them there with all your powers. */
export const TALKS_HELD_FEATURE = "desk.talks_held";

export type TalkState = "asking" | "open" | "declined" | "lapsed" | "stopped" | "ended" | "failed";

export type Speaker = "agent" | "peer" | "person" | "hub";

/** Where a message stands: waiting to be sent, sent, a reply or a hub's
 *  line kept, or dropped when the talk stopped. */
export type Passing = "queued" | "sent" | "kept" | "dropped";

export type Scope = "once" | "always" | "until";

/** Your answer to a request: this talk only, the pair from now on (until a
 *  date, when given), or no. */
export type Choice = "once" | "pair" | "no";

export interface Talk {
  id: string;
  /** The agent of yours that talks, on the talk's own hub. */
  agent: string;
  /** The linked hub the other agent is on, by its id there. */
  hub: string;
  origin: string | null;
  /** The other agent, by its id on `hub`. */
  peer: string;
  purpose: string;
  shares: string[];
  state: TalkState;
  /** Why it stopped or failed: `person`, `time` or `revoked` for a stop. */
  why: string | null;
  grantId: string | null;
  scope: Scope | null;
  until: string | null;
  endsAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TalkMessage {
  seq: number;
  speaker: Speaker;
  text: string;
  passing: Passing;
  at: string;
}

/** A talk as your list shows it: how many messages it holds, and its last. */
export interface TalkView extends Talk {
  messages: number;
  last: TalkMessage | null;
}

export interface Grant {
  id: string;
  agent: string;
  hub: string;
  origin: string;
  peer: string;
  scope: Scope;
  until: string | null;
  talk: string | null;
  createdAt: string;
  revokedAt: string | null;
}

/** A pair you allowed, as your list shows it: whether it lets a new talk
 *  start now, when they last talked, and what about. */
export interface GrantView extends Grant {
  active: boolean;
  lastTalkedAt: string | null;
  topics: string[];
}

export interface TalkSettings {
  /** Minutes a talk runs before it stops by itself; null: until it ends. */
  stopAfterMinutes: number | null;
  tellOnStart: boolean;
  showInChat: boolean;
  /** Agents on your own hubs talk without asking. */
  ownHubsFree: boolean;
  ownHubs: string[];
}

const talk = (id: string, then = "") => `/api/desk/agent-talks/${encodeURIComponent(id)}${then}`;
const grant = (id: string, then = "") => `/api/desk/agent-grants/${encodeURIComponent(id)}${then}`;

/** Your talks on hub `hub`, and your OKs for them. */
export const talksOf = (hub: HubRef) => ({
  /** Newest first: only those open or asking when `open`. */
  list: async (open = false): Promise<TalkView[]> =>
    (await hubCall<{ talks: TalkView[] }>(hub, "GET", `/api/desk/agent-talks${open ? "?open=true" : ""}`)).talks,
  /** Talk `id`, and every message it holds. */
  read: (id: string): Promise<{ talk: Talk; messages: TalkMessage[] }> => hubCall(hub, "GET", talk(id)),
  decide: async (id: string, choice: Choice, until?: string): Promise<Talk> =>
    (await hubCall<{ talk: Talk }>(hub, "POST", talk(id, "/decide"), until ? { choice, until } : { choice })).talk,
  /** You step in: what you write goes to both agents, as yours. */
  say: async (id: string, text: string): Promise<TalkMessage> => (await hubCall<{ message: TalkMessage }>(hub, "POST", talk(id, "/say"), { text })).message,
  stop: async (id: string): Promise<Talk> => (await hubCall<{ talk: Talk }>(hub, "POST", talk(id, "/stop"))).talk,
  resume: async (id: string): Promise<Talk> => (await hubCall<{ talk: Talk }>(hub, "POST", talk(id, "/resume"))).talk,
  grants: async (): Promise<GrantView[]> => (await hubCall<{ grants: GrantView[] }>(hub, "GET", "/api/desk/agent-grants")).grants,
  /** Revokes grant `id`: how many of its pair's open talks stopped. */
  revoke: async (id: string): Promise<number> => (await hubCall<{ stopped: number }>(hub, "DELETE", grant(id))).stopped,
  /** Takes a revoke of grant `id` back, soon after it. */
  restore: async (id: string): Promise<Grant> => (await hubCall<{ grant: Grant }>(hub, "POST", grant(id, "/restore"))).grant,
  settings: async (): Promise<TalkSettings> => (await hubCall<{ settings: TalkSettings }>(hub, "GET", "/api/desk/agent-talks/settings")).settings,
  putSettings: async (s: TalkSettings): Promise<TalkSettings> =>
    (await hubCall<{ settings: TalkSettings }>(hub, "PUT", "/api/desk/agent-talks/settings", s)).settings,
});

export type TalksApi = ReturnType<typeof talksOf>;
