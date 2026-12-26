import { absent } from "./history";
import { refusal } from "../hub/client";
import { jsonBody, pairedHub } from "../hub/net";
import type { ReadPoint } from "../hub/types";
import { conversationReadOf, conversationUnreadOf, pointFrom, type ConversationUnread } from "../hubs/surface";
import type { HubAccount } from "./types";

// A boss's work channels, on a hub with `boss.work_channels`: a conversation
// of its own beside the person's main one for each piece of work, and for
// each thread of the DM. Each is the thread on its anchor row of the DM, so
// it is had under that thread's key.

/** The scope of the person's main conversation with a boss on its hub. */
const MAIN_SCOPE = "main";

/** Where a channel's work stands: archived ones are listed only when asked. */
export type ChannelState = "open" | "done" | "archived";

/** A session at work on a channel's work. */
export interface ChannelSession {
  id: string;
  name: string;
  state: string;
}

/** A channel, or a thread of the DM, as its hub lists it. */
export interface WorkChannel {
  conversation: string;
  /** Its piece of work at the top of main's list; none for a thread. */
  item: string | null;
  /** The person's request a helper answers: a helper is a thread under
   *  their message, never a piece of work; none for anything else. */
  helps: string | null;
  /** The short name a helper's thread goes by, where the hub names it. */
  name: string | null;
  handle: string | null;
  /** The DM row it is the thread on. */
  anchor: string;
  title: string;
  ticket: string | null;
  pr: string | null;
  state: ChannelState;
  /** Why it is paused, while it is. */
  paused: string | null;
  /** Why it is paused and what ends it, in its hub's words; null from an
   *  older hub. */
  pausedSaid: string | null;
  /** Whether Resume lifts its pause, or reads it again now; null from an
   *  older hub, which lifts only your Stop and failing turns. */
  resumable: boolean | null;
  running: boolean;
  /** It waits for one of its family's slots to run its turn. */
  queued: boolean;
  sessions: ChannelSession[];
  replies: number;
  lastAt: string | null;
  /** The questions its sessions asked that wait on you. */
  needs: number;
  doneEvidence: string | null;
  /** Its ticket's title in plain words, where the hub says. */
  ticketTitle: string | null;
  /** When it opened, where the hub says. */
  openedAt: string | null;
  /** When a done one goes to Archived, where the hub says. */
  archivesAt: string | null;
  /** Its thread in Slack, where it has one. */
  slack: string | null;
  /** How far you've read it, as its hub keeps it. */
  read: ReadPoint | null;
  /** What's unread in it, on a hub that counts it; null on one that
   *  doesn't, whose rows are told unread by `lastAt` alone. */
  unread: ConversationUnread | null;
}

const STATES: readonly ChannelState[] = ["open", "done", "archived"];

const text = (v: unknown): string | null => (typeof v === "string" ? v : null);

const pointOf = (v: unknown): ReadPoint | null => {
  const r = conversationReadOf(v);
  return r && pointFrom(r);
};

const sessionOf = (v: unknown): ChannelSession[] => {
  const s = v as Record<string, unknown> | null;
  return s && typeof s.id === "string" ? [{ id: s.id, name: text(s.name) ?? s.id, state: text(s.state) ?? "unknown" }] : [];
};

const listed = (v: unknown): WorkChannel[] => {
  const c = v as Record<string, unknown> | null;
  const state = STATES.find((s) => s === c?.channel_state);
  if (!c || typeof c.conversation !== "string" || typeof c.anchor !== "string" || !state) return [];
  return [
    {
      conversation: c.conversation,
      item: text(c.item),
      helps: text(c.helps),
      name: text(c.name) || null,
      handle: text(c.handle),
      anchor: c.anchor,
      title: text(c.title) ?? "",
      ticket: text(c.ticket),
      pr: text(c.pr),
      state,
      paused: text(c.paused),
      pausedSaid: text(c.paused_said),
      resumable: typeof c.resumable === "boolean" ? c.resumable : null,
      running: c.running === true,
      queued: c.queued === true,
      sessions: Array.isArray(c.sessions) ? c.sessions.flatMap(sessionOf) : [],
      replies: typeof c.replies === "number" ? c.replies : 0,
      lastAt: text(c.last_at),
      needs: typeof c.needs === "number" ? c.needs : 0,
      doneEvidence: text(c.done_evidence),
      ticketTitle: text(c.ticket_title),
      openedAt: text(c.opened_at),
      archivesAt: text(c.archives_at),
      slack: text(c.slack),
      read: pointOf(c.read),
      unread: conversationUnreadOf(c.unread),
    },
  ];
};

/** What a boss's children are asked of by: its channels, or, on a hub with
 *  `boss.threads_are_helpers`, its helpers. */
type Children = "channels" | "helpers";

const path = (agentId: string, rest = "", of: Children = "channels"): string =>
  `/api/desk/conversations/${encodeURIComponent(agentId)}/${of}${rest}?scope=${MAIN_SCOPE}`;

/** Asks `agentId`'s hub to do `what` to a channel or helper, or to the
 *  list, with `body`; what the hub refused with, thrown. */
const post = async (hub: HubAccount, agentId: string, rest: string, body?: unknown, of: Children = "channels"): Promise<Record<string, unknown>> => {
  const res = await pairedHub(hub).fetch("POST", path(agentId, rest, of), jsonBody(body ?? {}));
  if (!res.ok) throw await refusal(res);
  return (await res.json()) as Record<string, unknown>;
};

/** Opens a channel for new work called `title` beside your main
 *  conversation with `agentId`: its conversation. */
export const startChannel = async (hub: HubAccount, agentId: string, title: string): Promise<string> => {
  const { conversation } = await post(hub, agentId, "", { title });
  if (typeof conversation !== "string") throw new Error("The hub didn't say which channel it opened.");
  return conversation;
};

/** Marks channel `conversation` done, archives it, or opens it again. */
export const setChannelState = async (hub: HubAccount, agentId: string, conversation: string, state: ChannelState): Promise<void> =>
  void (await post(hub, agentId, `/${encodeURIComponent(conversation)}/state`, { state }));

/** Stops channel `conversation`'s turn, and pauses it until you resume it. */
export const stopChannel = async (hub: HubAccount, agentId: string, conversation: string): Promise<void> =>
  void (await post(hub, agentId, `/${encodeURIComponent(conversation)}/stop`));

/** What a channel's Resume did: the pause it lifted, or none, and then
 *  why it stays paused, where its hub says. */
export interface Resumed {
  lifted: string | null;
  said: string | null;
}

const resume = async (hub: HubAccount, agentId: string, conversation: string, of: Children): Promise<Resumed> => {
  const { resumed, said } = await post(hub, agentId, `/${encodeURIComponent(conversation)}/resume`, undefined, of);
  return { lifted: text(resumed), said: text(said) };
};

/** Lets paused channel `conversation` run again, on a hub with
 *  `boss.channel_resume`: what it lifted, or why it stays paused. */
export const resumeChannel = (hub: HubAccount, agentId: string, conversation: string): Promise<Resumed> => resume(hub, agentId, conversation, "channels");

/** Stops helper `conversation`'s turn, and pauses it until you resume it,
 *  on a hub with `boss.threads_are_helpers`. */
export const stopHelper = async (hub: HubAccount, agentId: string, conversation: string): Promise<void> =>
  void (await post(hub, agentId, `/${encodeURIComponent(conversation)}/stop`, undefined, "helpers"));

/** Lets paused helper `conversation` run again, on a hub with
 *  `boss.threads_are_helpers`: what it lifted, or why it stays paused. */
export const resumeHelper = (hub: HubAccount, agentId: string, conversation: string): Promise<Resumed> => resume(hub, agentId, conversation, "helpers");

/** The channels of your main conversation with `agentId` over `scope`
 *  (`archived` too when asked); null on a hub without them, or
 *  where `agentId` is no conversing boss of yours. */
export async function fetchChannels(
  hub: HubAccount,
  agentId: string,
  { scope = MAIN_SCOPE, archived = false }: { scope?: string; archived?: boolean } = {},
): Promise<WorkChannel[] | null> {
  const query = new URLSearchParams({ scope, ...(archived ? { archived: "1" } : {}) });
  const res = await pairedHub(hub).fetch("GET", `/api/desk/conversations/${encodeURIComponent(agentId)}/channels?${query}`);
  if (absent(res)) return null;
  if (!res.ok) throw await refusal(res);
  const { conversations } = (await res.json()) as { conversations?: unknown };
  return Array.isArray(conversations) ? conversations.flatMap((m: { channels?: unknown } | null) => (Array.isArray(m?.channels) ? m.channels.flatMap(listed) : [])) : [];
}
