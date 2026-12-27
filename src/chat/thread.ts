import { refusal } from "../hub/client";
import { jsonBody, pairedHub } from "../hub/net";
import type { ChatMessage, DeskLine, HubAccount } from "./types";
import { parseThread, type ListedThread } from "../threads/list";

// A thread in a DM, on a hub with `desk.dm_threads`: a conversation of its
// own on a message, kept under the agent's key and the parent's id, so it has
// its own history and queue and its turns run beside the DM's.

// A group's boss on another hub that runs the group as one conversation
// is had beside its DM too, on the channel its link opened: kept under the
// agent's key, the group and the hub's key for the group.

// A thread of a group's boss conversation is kept under that conversation's
// key and the thread's anchor, as a DM's is under the agent's.

/** The key of the thread on message `parent` of conversation `main`: an
 *  agent's DM, or a group's boss conversation. */
export const threadKey = (main: string, parent: string): string => `${main}#${parent}`;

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

/** The group a boss conversation's key names after its agent's, if it is one. */
const bossOf = (rest: string): BossOf | undefined => {
  const of = rest.startsWith(BOSS_MARK) ? rest.slice(BOSS_MARK.length) : "";
  const colon = of.lastIndexOf(":");
  return colon > 0 && colon < of.length - 1 ? { group: of.slice(0, colon), scope: of.slice(colon + 1) } : undefined;
};

/** The agent's key, and the parent of the thread or the group of the boss
 *  conversation when the key is one: both for a thread of a group's boss
 *  conversation. */
export const splitKey = (key: string): { agent: string; parent?: string; boss?: BossOf } => {
  const at = key.lastIndexOf("#");
  if (at < 0) return { agent: key };
  const head = key.slice(0, at);
  const rest = key.slice(at + 1);
  const inner = head.lastIndexOf("#");
  const over = inner < 0 ? undefined : bossOf(head.slice(inner + 1));
  if (over) return { agent: head.slice(0, inner), boss: over, parent: rest };
  const boss = bossOf(rest);
  return boss ? { agent: head, boss } : { agent: head, parent: rest };
};

/** The key of the conversation `key` is a thread of: `key` itself when it
 *  is no thread. */
export const mainKey = (key: string): string => (splitKey(key).parent === undefined ? key : key.slice(0, key.lastIndexOf("#")));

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

/** One thread of the DM, as the hub lists it: its newest reply where the
 *  hub says. */
export type ThreadSummary = Pick<ListedThread, "parent" | "replies" | "lastAt" | "authors" | "working"> & Partial<Pick<ListedThread, "snippet">>;

const base = (agentId: string) => `/api/desk/conversations/${encodeURIComponent(agentId)}`;

/** A page of the threads of your DM with `agentId`, newest activity
 *  first: those before `before` when given, at most `limit` when given; an
 *  older hub lists them all at once and takes neither. */
export async function fetchThreadPage(hub: HubAccount, agentId: string, page: { before?: string; limit?: number } = {}): Promise<ListedThread[]> {
  const query = new URLSearchParams({ ...(page.before ? { before: page.before } : {}), ...(page.limit ? { limit: String(page.limit) } : {}) }).toString();
  const res = await pairedHub(hub).fetch("GET", `${base(agentId)}/threads${query ? `?${query}` : ""}`);
  if (!res.ok) throw await refusal(res);
  const body = (await res.json()) as { threads?: unknown };
  return Array.isArray(body.threads) ? body.threads.flatMap((t) => parseThread(t) ?? []) : [];
}

/** The threads of your DM with `agentId`, the one with the newest reply first. */
export const fetchThreads = async (hub: HubAccount, agentId: string): Promise<ThreadSummary[]> =>
  (await fetchThreadPage(hub, agentId)).map(({ parent, replies, lastAt, authors, working, snippet }) => ({ parent, replies, lastAt, authors, working, snippet }));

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
