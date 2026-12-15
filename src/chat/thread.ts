import { refusal } from "../hub/client";
import { jsonBody, pairedHub } from "../hub/net";
import type { ChatMessage, DeskLine, HubAccount } from "./types";

// A thread in a DM, on a hub with `desk.dm_threads`: a conversation of its
// own on a message, kept under the agent's key and the parent's id, so it has
// its own history and queue and its turns run beside the DM's.

// A group's boss on another hub that runs the group as one conversation
// is had beside its DM too, on the channel its link opened: kept under the
// agent's key, the group and the hub's key for the group.

/** The key of the thread on DM message `parent` of agent `agent`. */
export const threadKey = (agent: string, parent: string): string => `${agent}#${parent}`;

/** A group's boss conversation: the sidebar group it bosses, and the key its
 *  hub knows the group by. */
export interface BossOf {
  group: string;
  scope: string;
}

/** What follows `#` in a boss conversation's key, before its group. */
const BOSS_MARK = "boss:";

/** The key of agent `agent`'s boss conversation over `of`. */
export const bossKey = (agent: string, of: BossOf): string => `${agent}#${BOSS_MARK}${of.group}:${of.scope}`;

/** The agent's key, and the parent of the thread or the group of the boss
 *  conversation when the key is one. */
export const splitKey = (key: string): { agent: string; parent?: string; boss?: BossOf } => {
  const at = key.lastIndexOf("#");
  if (at < 0) return { agent: key };
  const agent = key.slice(0, at);
  const rest = key.slice(at + 1);
  const of = rest.startsWith(BOSS_MARK) ? rest.slice(BOSS_MARK.length) : "";
  const colon = of.lastIndexOf(":");
  return colon > 0 && colon < of.length - 1
    ? { agent, boss: { group: of.slice(0, colon), scope: of.slice(colon + 1) } }
    : { agent, parent: rest };
};

/** What the channel of a thread of the DM starts with. */
const THREAD_CHANNEL = "desk:thread:";

/** The Desk channel of the thread on `parent`. */
export const threadChannel = (parent: string): string => `${THREAD_CHANNEL}${parent}`;

/** The message the thread kept on `channel` is on, when it is a thread's. */
export const threadParent = (channel: string): string | undefined =>
  (channel.startsWith(THREAD_CHANNEL) && channel.slice(THREAD_CHANNEL.length)) || undefined;

/** What the channel of a group's boss conversation starts with. */
export const BOSS_CHANNEL = "desk:boss:";

/** The channel conversation `key` is kept on: none for a DM. */
export const channelOf = (key: string): string | undefined => {
  const { parent, boss } = splitKey(key);
  return parent ? threadChannel(parent) : boss && `${BOSS_CHANNEL}${boss.scope}`;
};

/** One thread of the DM, as the hub lists it. */
export interface ThreadSummary {
  parent: string;
  replies: number;
  lastAt: string;
  authors: ("user" | "agent")[];
  working: boolean;
}

const base = (agentId: string) => `/api/desk/conversations/${encodeURIComponent(agentId)}`;

/** The threads of your DM with `agentId`, the one with the newest reply first. */
export async function fetchThreads(hub: HubAccount, agentId: string): Promise<ThreadSummary[]> {
  const res = await pairedHub(hub).fetch("GET", `${base(agentId)}/threads`);
  if (!res.ok) throw await refusal(res);
  const body = (await res.json()) as { threads?: unknown };
  if (!Array.isArray(body.threads)) return [];
  return body.threads.flatMap((t: Record<string, unknown>) =>
    t && typeof t.parent === "string" && typeof t.replies === "number"
      ? [
          {
            parent: t.parent,
            replies: t.replies,
            lastAt: typeof t.last_at === "string" ? t.last_at : "",
            authors: Array.isArray(t.authors) ? t.authors.filter((a): a is "user" | "agent" => a === "user" || a === "agent") : [],
            working: t.working === true,
          },
        ]
      : [],
  );
}

/** Your reply in a thread, also sent to the DM: the hub appends it there,
 *  marked as the thread's, and starts no turn. The id it has in the DM. */
export async function copyToChat(hub: HubAccount, agentId: string, parent: string, text: string): Promise<string> {
  const res = await pairedHub(hub).fetch("POST", `${base(agentId)}/messages`, jsonBody({ text, thread_of: parent }));
  if (!res.ok) throw await refusal(res);
  const body = (await res.json()) as { id?: string };
  return typeof body.id === "string" ? body.id : "";
}

/** The most lines of the chat before a thread's parent a turn carries. */
export const CONTEXT_LINES = 20;

/** The lines a thread turn carries: the chat up to and including the parent
 *  message, newest kept. `you` and `agent` name who said them. */
export function contextBefore(messages: readonly ChatMessage[], parent: string, you: string, agent: string): DeskLine[] {
  const at = messages.findIndex((m) => m.id === parent);
  if (at < 0) return [];
  return messages
    .slice(Math.max(0, at + 1 - CONTEXT_LINES), at + 1)
    .filter((m) => m.content.trim() !== "")
    .map((m) => ({ from: m.role === "user" ? you : agent, text: m.content }));
}
