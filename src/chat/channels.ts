import { absent } from "./history";
import { refusal } from "../hub/client";
import { pairedHub } from "../hub/net";
import type { HubAccount } from "./types";

// A boss's work channels, on a hub with `boss.work_channels`: a conversation
// of its own beside the person's main one for each piece of work, and for
// each thread of the DM. Each is the thread on its anchor row of the DM, so
// it is had under that thread's key.

/** The scope of the person's main conversation with a boss on its hub. */
export const MAIN_SCOPE = "main";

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
  handle: string | null;
  /** The DM row it is the thread on. */
  anchor: string;
  title: string;
  ticket: string | null;
  pr: string | null;
  state: ChannelState;
  /** Why it is paused, while it is. */
  paused: string | null;
  running: boolean;
  /** It waits for one of its family's slots to run its turn. */
  queued: boolean;
  sessions: ChannelSession[];
  replies: number;
  lastAt: string | null;
  /** The questions its sessions asked that wait on you. */
  needs: number;
  doneEvidence: string | null;
}

const STATES: readonly ChannelState[] = ["open", "done", "archived"];

const text = (v: unknown): string | null => (typeof v === "string" ? v : null);

const sessionOf = (v: unknown): ChannelSession[] => {
  const s = v as Record<string, unknown> | null;
  return s && typeof s.id === "string" ? [{ id: s.id, name: text(s.name) ?? s.id, state: text(s.state) ?? "unknown" }] : [];
};

const channelOf = (v: unknown): WorkChannel[] => {
  const c = v as Record<string, unknown> | null;
  const state = STATES.find((s) => s === c?.channel_state);
  if (!c || typeof c.conversation !== "string" || typeof c.anchor !== "string" || !state) return [];
  return [
    {
      conversation: c.conversation,
      item: text(c.item),
      handle: text(c.handle),
      anchor: c.anchor,
      title: text(c.title) ?? "",
      ticket: text(c.ticket),
      pr: text(c.pr),
      state,
      paused: text(c.paused),
      running: c.running === true,
      queued: c.queued === true,
      sessions: Array.isArray(c.sessions) ? c.sessions.flatMap(sessionOf) : [],
      replies: typeof c.replies === "number" ? c.replies : 0,
      lastAt: text(c.last_at),
      needs: typeof c.needs === "number" ? c.needs : 0,
      doneEvidence: text(c.done_evidence),
    },
  ];
};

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
  const body = (await res.json()) as { conversations?: unknown };
  const mains = Array.isArray(body.conversations) ? (body.conversations as Record<string, unknown>[]) : [];
  return mains.filter((m) => m?.scope === scope).flatMap((m) => (Array.isArray(m.channels) ? m.channels.flatMap(channelOf) : []));
}
