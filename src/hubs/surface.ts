import { absent } from "../chat/history";
import type { BatchView, DecisionResult, RequestState, TrustToday } from "../chat/batch";
import type { DeskBatch, HubAccount, PermissionChoice } from "../chat/types";
import type { ReadPoint } from "../hub/types";
import { refusal } from "../hub/client";
import { jsonBody, pairedHub } from "../hub/net";

/** The Desk surface's routes on a paired hub: which conversations changed,
 *  closing a deleted room's, deciding a routed approval, and a device
 *  unpairing itself. */

const call = (hub: HubAccount, method: string, path: string, body?: unknown): Promise<Response> =>
  pairedHub(hub).fetch(method, path, jsonBody(body));

/** How far you've read a conversation, as its hub keeps it. */
export interface ConversationRead {
  at: string;
  message_id: string | null;
}

/** Read point `r` as Desk keeps one. */
export const pointFrom = (r: ConversationRead): ReadPoint => ({ at: r.at, message: r.message_id });

/** What's unread in a DM, from its read point (or your floor on its hub). */
export interface ConversationUnread {
  count: number;
  for_you: number;
  first: string | null;
  /** The newest agent message: Mark read moves to it. */
  last: ConversationRead | null;
  /** The count stopped at the hub's limit. */
  capped: boolean;
}

const textOf = (v: unknown): string | null => (typeof v === "string" ? v : null);

/** A hub's read point, or null when it isn't one. */
export const conversationReadOf = (v: unknown): ConversationRead | null => {
  const r = v as Record<string, unknown> | null;
  return r && typeof r.at === "string" ? { at: r.at, message_id: textOf(r.message_id) } : null;
};

/** What a hub says is unread in a conversation, or null when it says nothing. */
export const conversationUnreadOf = (v: unknown): ConversationUnread | null => {
  const u = v as Record<string, unknown> | null;
  return u && typeof u.count === "number"
    ? {
        count: u.count,
        for_you: typeof u.for_you === "number" ? u.for_you : 0,
        first: textOf(u.first),
        last: conversationReadOf(u.last),
        capped: u.capped === true,
      }
    : null;
};

/** A conversation of yours on a hub that changed, or has something unread. */
export interface Active {
  agent_id: string;
  channel: string;
  updated_at: string;
  /** For a DM, on a hub that keeps read points. */
  read?: ConversationRead | null;
  unread?: ConversationUnread | null;
}

/** Your Desk conversations on `hub` that changed after `since`, least
 *  recently first; null where the hub has no such route. */
export const activeConversations = async (hub: HubAccount, since: string | null): Promise<Active[] | null> => {
  const path = since ? `/api/desk/conversations?since=${encodeURIComponent(since)}` : "/api/desk/conversations";
  const res = await call(hub, "GET", path);
  if (absent(res)) return null;
  if (!res.ok) throw await refusal(res);
  return ((await res.json()) as { conversations?: Active[] }).conversations ?? [];
};

/** Moves your read point in a conversation with `agent` on `hub`. */
export const putConversationRead = async (
  hub: HubAccount,
  agent: string,
  read: { channel: string; at: string; message: string | null; mark: "advance" | "set" },
): Promise<void> => {
  const res = await call(hub, "PUT", `/api/desk/conversations/${encodeURIComponent(agent)}/read`, read);
  if (!res.ok) throw await refusal(res);
};

/** Tells `hub` that a room you deleted is gone: what its agent sets up
 *  there goes to your DM from now on, and so do `undelivered`, the
 *  messages Desk found for the room after it went. */
export const closeConversation = async (hub: HubAccount, agent: string, channel: string, undelivered: string[] = []): Promise<void> => {
  const res = await call(hub, "POST", `/api/desk/conversations/${encodeURIComponent(agent)}/close`, { channel, undelivered });
  if (!res.ok) throw await refusal(res);
};

/** What became of a routed approval you decided. */
export type Decided = "approved" | "denied" | "already_resolved";

export const decideApproval = async (hub: HubAccount, requestId: string, choice: PermissionChoice): Promise<Decided> => {
  const res = await call(hub, "POST", `/api/approvals/${encodeURIComponent(requestId)}/decision`, { choice });
  if (!res.ok) throw await refusal(res);
  return ((await res.json()) as { status: Decided }).status;
};

/** The card of `batch` as its hub reads it for you now; null where the hub
 *  has no such batch for you (or no batches at all). */
export const readBatch = async (hub: HubAccount, batch: DeskBatch): Promise<BatchView | null> => {
  const query = `since=${encodeURIComponent(batch.since)}&card=${encodeURIComponent(batch.card)}`;
  const res = await call(hub, "GET", `/api/approvals/batches/${encodeURIComponent(batch.id)}?${query}`);
  if (absent(res)) return null;
  if (!res.ok) throw await refusal(res);
  return (await res.json()) as BatchView;
};

/** The most decisions a hub takes in one go. */
const MOST_DECISIONS = 500;

/** Decides several routed approvals at once, a part at a time (each part
 *  resumes its runs once), trusting the batch's agent for the day with the
 *  first part when `trust` says so: how each came out, in the order asked. */
export const decideApprovals = async (
  hub: HubAccount,
  decisions: readonly { request_id: string; choice: PermissionChoice }[],
  trust?: TrustToday,
): Promise<DecisionResult[]> => {
  const parts = Array.from({ length: Math.ceil(decisions.length / MOST_DECISIONS) }, (_, i) => decisions.slice(i * MOST_DECISIONS, (i + 1) * MOST_DECISIONS));
  return parts.reduce<Promise<DecisionResult[]>>(async (before, part, i) => {
    const done = await before;
    const res = await call(hub, "POST", "/api/approvals/decisions", i === 0 && trust ? { decisions: part, trust_today: trust } : { decisions: part });
    if (!res.ok) throw await refusal(res);
    return [...done, ...((await res.json()) as { results: DecisionResult[] }).results];
  }, Promise.resolve([]));
};

/** One of your bank accounts, as a helper's card offers it to tick. */
export interface BankChoice {
  connection: string;
  account: string;
  /** Its name and the end of its number: "Current •••• 1234". */
  label: string;
  type: string;
  currency: string;
}

/** A helper's ask to read your bank: its question, what it may do, and
 *  your accounts to tick, read live and without balances. */
export interface BankAsk {
  question: string;
  lines: string[];
  accounts: BankChoice[];
}

const bankPath = (requestId: string): string => `/api/approvals/${encodeURIComponent(requestId)}/bank`;

/** What the helper asking `requestId` would read of your bank, for its card. */
export const readBankAsk = async (hub: HubAccount, requestId: string): Promise<BankAsk> => {
  const res = await call(hub, "GET", bankPath(requestId));
  if (!res.ok) throw await refusal(res);
  return (await res.json()) as BankAsk;
};

/** Lets the helper asking `requestId` read `accounts` of your bank, and
 *  nothing else of it. */
export const allowBank = async (hub: HubAccount, requestId: string, accounts: readonly Pick<BankChoice, "connection" | "account">[]): Promise<Decided> => {
  const res = await call(hub, "POST", bankPath(requestId), { accounts: accounts.map(({ connection, account }) => ({ connection, account })) });
  if (!res.ok) throw await refusal(res);
  return ((await res.json()) as { status: Decided }).status;
};

/** Where a routed approval stands now; null where the hub can't say (an
 *  older one, or a request that isn't yours to read). */
export const approvalState = async (hub: HubAccount, requestId: string): Promise<RequestState | null> => {
  const res = await call(hub, "GET", `/api/approvals/${encodeURIComponent(requestId)}`);
  if (absent(res)) return null;
  if (!res.ok) throw await refusal(res);
  return (await res.json()) as RequestState;
};

/** Unpairs this device from `hub`, so what it set up for rooms on this computer
 *  goes to your DM instead: whether its sign-in there is surely over. It isn't
 *  on a hub too old to have the route, or one that can't be reached. */
export const revokeSelf = async (hub: HubAccount): Promise<boolean> => {
  try {
    const res = await call(hub, "POST", "/api/pair/device/revoke-self");
    if (res.ok || res.status === 401) return true;
    console.warn(`${hub.label} didn't unpair this computer: ${(await refusal(res)).message}`);
  } catch (e) {
    console.warn(`couldn't reach ${hub.label} to unpair this computer:`, e);
  }
  return false;
};
