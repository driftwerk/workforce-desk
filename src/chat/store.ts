import { create } from "zustand";
import { Conversation, emptyConversation, sinceOwnEnd, type ConversationState, type QueuedOutcome } from "./conversation";
import { currentTurn, type PausedTurn } from "./turnStatus";
import { cursorIn, fetchHistory, keepingSame, prepend } from "./history";
import { settle, type Reading } from "./legacy";
import { keptOf } from "./reconcile";
import { isWorkingNote } from "./notes";
import {
  agentKey,
  FEATURES,
  type Agent,
  type Attachment,
  type ChatMessage,
  type DeskTurn,
  type DeskVoice,
  type HubAccount,
  type Me,
  type PermissionChoice,
  type PersonalRouteShown,
} from "./types";
import { pairedHub } from "../hub/net";
import type { BossState } from "../hub/types";
import { conversing, readBossState, useBossStates } from "../rooms/bossState";
import { HubError } from "../hub/client";
import { deleteMessage } from "./remove";
import { fetchChannels, type WorkChannel } from "./channels";
import { channelOf, CONTEXT_LINES, contextBefore, copyToChat, fetchThreads, mainKey, splitKey, threadKey, type ThreadSummary } from "./thread";
import { readAround, type Around } from "./search";
import { emptyQueue, heldRetryMs, keepQueue, keptItems, merged, readQueue, withKept, type Queue } from "./queue";
import { deskState } from "../restore/boot";
import { draftKey } from "../restore/drafts";
import { pictureOf, type Picture } from "../pictures/pictures";

/** What the hub kept of a DM, read when it opens. */
export interface History {
  /** `absent`: the hub doesn't keep DMs for Desk, so there's nothing to read. */
  state: "loading" | "ready" | "absent" | "failed";
  /** Oldest first, with the hub's own ids. */
  messages: ChatMessage[];
  more: boolean;
  /** Reading the page before the first message. */
  earlier: "idle" | "loading" | "failed";
  /** When the read of the latest page began: live messages sent after it may
   *  not be in it. */
  loadedAt: string | null;
}

const blankHistory = (): History => ({ state: "loading", messages: [], more: false, earlier: "idle", loadedAt: null });

/** What Resume says to a paused turn's agent. */
export const CARRY_ON = "Carry on from where you stopped.";
/** What Nudge asks a turn that has gone quiet. */
export const NUDGE = "You've gone quiet. Are you still going? Tell me what you're waiting on, or carry on.";
/** What Restart step asks once it has stopped a turn that went quiet. */
export const RESTART_STEP = "That last step went quiet, so I stopped it. Start that step again.";

/** Asks `text` as the agent's next turn, once the one stopping has: it
 *  goes with what was queued, which goes on with it. */
const askNext = (key: string, text: string) => {
  const { enqueue, resumeQueue } = useChat.getState();
  enqueue(key, text);
  resumeQueue(key);
};

/** `key`'s turn is no longer paused: you resumed it, or said something else. */
const unpause = (key: string) => {
  if (!(key in useChat.getState().paused)) return;
  useChat.setState((s) => {
    const { [key]: _was, ...rest } = s.paused;
    return { paused: rest };
  });
};

interface ChatStore {
  hubs: HubAccount[];
  roster: Agent[];
  rosterErrors: Record<string, string>;
  /** Why each hub's agents couldn't be read, by kind: its token no longer
   *  works (`signedOut`, a 401 — sign in again), or it couldn't be reached. */
  rosterTrouble: Record<string, "signedOut" | "unreachable" | "other">;
  /** You on each hub that knows you (your name there words a suggestion you
   *  said yes to; your picture there shows you in its places), by hub id. */
  me: Record<string, Me>;
  /** Reads who you are on `hubId` again (after your picture changed elsewhere). */
  refreshMe: (hubId: string) => Promise<void>;
  /** Shows the picture an agent or you now have, until the hub is read again. */
  setPicture: (who: { agent: string } | { me: string }, picture: Picture | null) => void;
  conversations: Record<string, ConversationState>;
  /** Each open DM's earlier messages, by agent key. */
  histories: Record<string, History>;
  activeAgent: string | null;
  /** The agent whose DM is open in the side panel beside the dashboard. */
  panelAgent: string | null;
  /** What each hub offers Desk, by hub id, as its connections and link say. */
  hubFeatures: Record<string, ReadonlySet<string>>;
  learnFeatures: (hubId: string, features: ReadonlySet<string>) => void;
  setHubs: (hubs: HubAccount[]) => void;
  /** Whether `hubs` is the list as read, not just empty so far. */
  hubsRead: boolean;
  refreshRoster: () => Promise<void>;
  /** Agents being built again on their hub (a new name or instructions),
   *  by key: until they serve, the hub doesn't list them, and a roster read
   *  keeps them as they were rather than losing them. */
  settling: Readonly<Record<string, true>>;
  /** Marks agent `key` as being built again (`on`), or done. */
  settle: (key: string, on: boolean) => void;
  openDm: (key: string) => void;
  /** Opens the DM that's shown (`activeAgent`, as restored) once its agent
   *  is on the roster; until then it stays chosen. */
  reopenDm: () => void;
  /** Shows agent `key`'s DM in the side panel (null closes it). */
  setPanelAgent: (key: string | null) => void;
  /** The roster has been read at least once. */
  rosterRead: boolean;
  /** Opens a conversation (and reads what the hub kept of it) without
   *  making it the DM Rooms shows: for a grid pane. */
  watchDm: (key: string) => void;
  /** Reads a DM's latest messages from its hub (again, after a failure). */
  loadHistory: (key: string) => Promise<void>;
  /** Reads the page before the earliest message shown. */
  loadEarlier: (key: string) => Promise<void>;
  /** Reads a DM's latest messages again after a turn the person didn't
   *  start whose prompt only the hub's copy has (a schedule's, or the
   *  overseer's on a hub that doesn't send it live); the live messages that
   *  copy shows give way to it. */
  refreshHistory: (key: string) => Promise<void>;
  send: (key: string, content: string, opts?: SendOptions) => boolean;
  /** Sends a message that wasn't delivered again, in its place's stead;
   *  false if it couldn't be sent. */
  retry: (key: string, id: string) => boolean;
  /** Takes away a message that wasn't delivered. */
  discard: (key: string, id: string) => void;
  /** Says `content` to an agent without opening their DM (connecting first
   *  if need be); false if it couldn't be sent. */
  sendTo: (key: string, content: string, opts?: SendOptions) => Promise<boolean>;
  /** Answers a permission prompt in a DM. */
  answerPrompt: (key: string, requestId: string, choice: PermissionChoice) => boolean;
  /** Stops the agent's turn; what's queued for it then waits, paused. */
  cancel: (key: string) => void;
  /** The turns you paused, by agent key, until you resume them or send. */
  paused: Record<string, PausedTurn>;
  /** Stops the agent's turn as paused: its card stays, its clock stopped,
   *  until you resume it. */
  pause: (key: string) => void;
  /** Asks the agent to carry on from where you paused it. */
  resume: (key: string) => void;
  /** Asks a turn that has gone quiet what it is waiting on, in the turn. */
  nudge: (key: string) => void;
  /** Stops a turn that has gone quiet and asks it to start its step again. */
  restartStep: (key: string) => void;
  /** Each DM's threads, by agent key, the one with the newest reply first;
   *  absent until read, and on a hub that has none. */
  threads: Record<string, ThreadSummary[]>;
  /** Reads the DM's threads from the hub (on one with `desk.dm_threads`),
   *  and a conversing boss's work channels with them. */
  loadThreads: (key: string) => Promise<void>;
  /** Each conversing boss's work channels, by its main conversation's key;
   *  absent until read, and on a hub that has none. */
  channels: Record<string, WorkChannel[]>;
  /** Reads a conversing boss's work channels from the hub (on one with
   *  `boss.work_channels`). */
  loadChannels: (key: string) => Promise<void>;
  /** Sends your reply in a thread to the DM too, marked as the thread's; false
   *  when the hub couldn't take it. */
  copyReply: (key: string, text: string) => Promise<boolean>;
  /** Your new messages in each DM that start threads on themselves, by agent
   *  key, shown there until the hub's copy of the DM has them. */
  starting: Record<string, ChatMessage[]>;
  /** Sends your new message in DM `key` as the start of a thread on itself
   *  (on a hub with `desk.thread_starts`), under `opts.message` or a new id:
   *  the hub keeps it in the DM and the agent answers in the thread. The
   *  thread's parent id once sent, null if it couldn't be. */
  startThread: (key: string, content: string, opts?: { attachments?: Attachment[]; message?: string }) => Promise<string | null>;
  /** Lets thread `key`'s connection go while nothing goes on in it: no turn
   *  running, nothing queued, and no message of yours left undelivered. It
   *  opens again when the thread is shown. */
  release: (key: string) => void;
  /** What's queued in each DM for its agent's next turn, by agent key. */
  queues: Record<string, Queue>;
  /** Queues a message for the agent's next turn; behind a paused queue it
   *  waits with the rest until you send them on. */
  enqueue: (key: string, text: string, attachments?: Attachment[]) => void;
  /** Changes a queued message's text; with none left (and no files), takes
   *  it out. */
  editQueued: (key: string, id: string, text: string) => void;
  removeQueued: (key: string, id: string) => void;
  /** Sends a queued message at once, into the running turn (a message with
   *  files can't join one, so it waits); false if it couldn't be sent. */
  sendQueuedNow: (key: string, id: string) => boolean;
  /** Sends a paused queue on: now if the agent is free, else when it is. */
  resumeQueue: (key: string) => void;
  /** Marks the queued message being edited (null: none), so nothing goes
   *  until the edit is saved. */
  editingQueued: (key: string, id: string | null) => void;
  /** In each DM, by agent key: the messages an edit set aside (by id or
   *  client id), hidden at once, before the hub's next read leaves them out. */
  setAside: Record<string, string[]>;
  /** Replaces your latest sent message, kept as `replaces`, with `text`,
   *  setting aside it and what followed (`aside`, ids or client ids), and
   *  asks again; null once sent, else why not: the agent is busy, messages
   *  wait in the queue, or the hub can't be reached. */
  editLast: (key: string, replaces: string, aside: string[], text: string) => EditRefusal | null;
  /** By agent key: an edit the hub didn't take, its text to give back to
   *  the composer and the hub's reason. Taken once shown. */
  editBack: Record<string, { text: string; why: string }>;
  /** Clears `editBack` for `key`, once the composer has taken it. */
  tookEditBack: (key: string) => void;
  /** In each DM, by agent key: the stretch of it shown around a search
   *  match that isn't loaded, in place of its newest messages. */
  around: Record<string, Around>;
  /** In each open thread, by thread key: the DM around the message it is
   *  on, read from the hub where Desk hasn't that message loaded; "reading"
   *  while that read is under way. */
  leads: Record<string, ChatMessage[] | "reading">;
  /** Shows the DM around message `id`, read from the hub. */
  showAround: (key: string, id: string) => Promise<void>;
  /** Back to the DM's newest messages. */
  leaveAround: (key: string) => void;
  /** In each DM, by agent key: the answers to messages you deleted, until
   *  the hub's next read marks them so. */
  orphans: Record<string, string[]>;
  /** Deletes your message `id` (its kept id; `ids` all it's known by) from
   *  the DM, forgetting the memories `forget`; `replies` are marked as
   *  answering a deleted message. Throws what the hub refused with. */
  deleteMine: (key: string, id: string, ids: string[], replies: string[], forget: string[]) => Promise<void>;
  /** Shows an agent under a new name at once (until the roster is read again). */
  rename: (key: string, name: string) => void;
  /** Closes a removed agent's conversation and leaves it. */
  forget: (key: string) => void;
}

/** How a DM message is sent: said rather than typed (and how it's
 *  answered), and with files uploaded to the agent already. */
export interface SendOptions {
  voice?: DeskVoice;
  attachments?: Attachment[];
  /** The client id to send it under: a message sent again keeps its own,
   *  so a hub that has it already takes it once. */
  message?: string;
}

/** Forgets the messages starting threads in DM `base` that the hub's copy
 *  of it has now. */
const pruneStarting = (base: string): void =>
  useChat.setState((s) => {
    const kept = new Set((s.histories[base]?.messages ?? []).map((m) => m.id));
    const was = s.starting[base];
    if (!was?.some((m) => kept.has(m.id))) return s;
    return { starting: { ...s.starting, [base]: was.filter((m) => !kept.has(m.id)) } };
  });

/** How often, and how many times, a new thread's first message is tried
 *  while its connection opens. */
const START_RETRY_MS = 150;
const START_TRIES = 40;

/** A turn in your DM with an agent. */
/** Why an edit wasn't sent. */
export type EditRefusal = "busy" | "queued" | "offline";

/** Edits sent and not yet settled, by conversation: the turn each went
 *  as, the client id and text it was sent with, and what it set aside. */
const edits = new Map<string, { ref: string; clientId: string; text: string; aside: string[] }[]>();

/** Whether turn `t` of an edit didn't take: refused, or never heard of. */
const refusedTurn = (t: ConversationState["turns"][string] | undefined): boolean =>
  !!t && (t.state === "failed" || (t.state === "ended" && !!t.error) || (t.state === "stalled" && !t.acked));

/** An edit the hub refused (busy, or not your latest message) changed
 *  nothing there: what it set aside comes back, and the hub's copy is read
 *  again, in case an earlier try of it had landed. One that ended is done. */
const settleEdits = (key: string, c: ConversationState) => {
  const pending = edits.get(key);
  if (!pending?.length) return;
  const refused = pending.filter((e) => refusedTurn(c.turns[e.ref]));
  const left = pending.filter((e) => !refused.includes(e) && c.turns[e.ref]?.state !== "ended");
  if (left.length === pending.length) return;
  if (left.length) edits.set(key, left);
  else edits.delete(key);
  if (!refused.length) return;
  const back = new Set(refused.flatMap((e) => e.aside));
  const last = refused.at(-1)!;
  queueMicrotask(() => {
    // The new version never took: it goes, and its words go back to you.
    const convo = live.get(key);
    for (const e of refused) for (const m of useChat.getState().conversations[key]?.messages ?? []) if (m.role === "user" && m.clientId === e.clientId) convo?.remove(m.id);
    const t = c.turns[last.ref];
    useChat.setState((s) => ({
      setAside: { ...s.setAside, [key]: (s.setAside[key] ?? []).filter((id) => !back.has(id)) },
      editBack: { ...s.editBack, [key]: { text: last.text, why: t?.error ?? "" } },
    }));
    void useChat.getState().refreshHistory(key);
  });
};

export const dmTurn = (voice?: DeskVoice): DeskTurn => ({
  place: { kind: "dm" },
  speaker: { kind: "person" },
  hop: 0,
  context: [],
  spoken: voice?.reply === "spoken",
  ...(voice ? { voice } : {}),
});

const live = new Map<string, Conversation>();

/** Each open DM's watch on whether its agent is a boss in one conversation. */
const bossWatch = new Map<string, () => void>();

/** How long after its answer stopped streaming a turn the hub never said
 *  ended is taken as ended, so a queue can't wait on it for ever. */
export const STREAM_END_GRACE_MS = 10_000;
/** How long a turn the hub says on a beat still runs is taken to, past its
 *  last beat: three of its beats, missed. */
export const ALIVE_GRACE_MS = 45_000;

/** How long the turn nothing you sent started in `c` runs on unheard. */
const graceOf = (c: ConversationState): number => (c.beats ? ALIVE_GRACE_MS : STREAM_END_GRACE_MS);

/** Turns you stopped: the hub says nothing more of them. */
const stopped = new Set<string>();
/** How many times in a row each DM's queue was held back as busy, and when
 *  it may be offered again. */
const held = new Map<string, { times: number; until: number }>();
/** Each DM's pending re-check: a held-back queue's retry, or a turn's grace. */
const later = new Map<string, ReturnType<typeof setTimeout>>();
/** Each DM's watch on its kept queue, for what other windows send. */
const unwatch = new Map<string, () => void>();

/** `q` with the messages of send `ticket` no longer on their way. */
const unmark = (q: Queue, ticket: string): Queue => ({
  ...q,
  items: q.items.map((i) => {
    if (i.sending !== ticket) return i;
    const { sending: _sent, ...rest } = i;
    return rest;
  }),
});

const putQueue = (key: string, f: (q: Queue) => Queue) => {
  const was = useChat.getState().queues[key] ?? emptyQueue();
  const next = f(was);
  if (next === was) return;
  useChat.setState((s) => ({ queues: { ...s.queues, [key]: next } }));
  keepQueue(key, next);
};

const checkAgain = (key: string, ms: number) => {
  clearTimeout(later.get(key));
  later.set(
    key,
    setTimeout(() => {
      later.delete(key);
      drain(key);
    }, ms),
  );
};

/** Whether the agent is still at its turn in conversation `c`: working, or
 *  a turn the hub streams that hasn't said it ended, until a grace after
 *  its last frame (a stopped one ends silently). The composer reads the
 *  same, so a queue that waits always has Stop beside it. */
export const isRunning = (c: ConversationState | undefined, now = Date.now()): boolean =>
  !!c &&
  ((!!c.working && !(c.unprompted && c.beats)) ||
    (c.unprompted && now - (c.heardAt ?? now) < graceOf(c)) ||
    (!!c.features?.has(FEATURES.stream) &&
      Object.values(c.turns).some(
        (t) => t.acked && t.state === "live" && !stopped.has(t.ref) && now - (t.heardAt ?? now) < STREAM_END_GRACE_MS,
      )));

/** The answer conversation `c` shows as its turn's working row (with the
 *  tools it has run) while it has said nothing you see yet: nothing at
 *  all, or only a boss's working note. In a boss's DM, only while a turn
 *  runs, and a note only if begun since its last turn ended, so one a
 *  dropped or lapsed turn left shows, with its cards. */
export const workingRowOf = (c: ConversationState | undefined): ChatMessage | undefined => {
  const last = c?.messages.at(-1);
  if (!c || last?.role !== "assistant" || last.status !== "streaming" || (last.content && !isWorkingNote(last))) return undefined;
  return !c.endsOwn || (isRunning(c) && (!last.note || sinceOwnEnd(c, last))) ? last : undefined;
};

/** The thread of the DM that a boss's own turn running in conversation `c`
 *  answers you in, where it shows working; none while it answers in the DM,
 *  and none on a hub whose threads run turns of their own, where a turn of
 *  the DM is the DM's wherever it answers. */
export const answeringIn = (c: ConversationState | undefined): string | undefined =>
  c?.endsOwn && c.ownThread && !c.features?.has(FEATURES.workChannels) && isRunning(c) ? c.ownThread : undefined;

/** Whether conversation `c`'s answer is being said where you see it: a
 *  boss's working note never is. */
export const answeringOf = (c: ConversationState | undefined): boolean => {
  const last = c?.messages.at(-1);
  return last?.role === "assistant" && last.status === "streaming" && !!last.content && !isWorkingNote(last);
};

/** Sends what's queued for `key`'s agent, as one message, once nothing is
 *  running there, the queue isn't paused or being edited, and nothing of it
 *  is already on its way (from here or another window). What's sent stays
 *  in the queue until the hub takes it. */
const drain = (key: string) => {
  const { queues, conversations } = useChat.getState();
  const q = queues[key];
  const c = conversations[key];
  const convo = live.get(key);
  if (!c || !convo) return;
  const now = Date.now();
  // A turn whose answer has stopped streaming: after the grace it's done,
  // and until then it's looked at again when the grace is up.
  const quiet = c.working ? [] : Object.values(c.turns).filter((t) => t.acked && t.state === "live" && !stopped.has(t.ref));
  for (const t of quiet) if (now - (t.heardAt ?? now) >= STREAM_END_GRACE_MS) convo.lapse(t.ref);
  // So is a turn nothing you sent started, gone quiet between its answers.
  const own = (!c.working || c.beats) && c.unprompted && c.heardAt !== undefined ? [c.heardAt] : [];
  if (own.some((at) => now - at >= graceOf(c))) convo.lapseOwn();
  if (isRunning(useChat.getState().conversations[key], now)) {
    const due = [...quiet.map((t) => (t.heardAt ?? now) + STREAM_END_GRACE_MS), ...own.map((at) => at + graceOf(c))];
    if (due.length) checkAgain(key, Math.min(...due) - now + 5);
    return;
  }
  // A queued message being edited that's gone (sent or taken out from
  // another window) holds nothing back.
  if (q?.editing && !q.items.some((i) => i.id === q.editing)) return useChat.getState().editingQueued(key, null);
  if (!q?.items.length || q.paused || q.editing || !c.connected || useChat.getState().leads[key] === "reading") return;
  if (q.items.some((i) => i.sending)) return;
  const wait = held.get(key);
  if (wait && wait.until > now) return checkAgain(key, wait.until - now);
  // Another window may have sent some of it: only what the kept queue
  // still holds, not on its way, goes.
  const kept = deskState.get(draftKey.queue(key));
  const keptIds = kept === undefined ? null : new Set(keptItems(kept).filter((i) => !i.sending).map((i) => i.id));
  const items = q.items.filter((i) => !keptIds || keptIds.has(i.id));
  if (!items.length) return;
  const ticket = crypto.randomUUID();
  const { text, attachments } = merged(items);
  // Marked first, so another window reading the kept queue holds off.
  putQueue(key, (was) => ({ ...was, items: was.items.map((i) => (items.includes(i) ? { ...i, sending: ticket } : i)) }));
  if (!convo.send(text, { turn: turnOf(key), attachments, queued: ticket })) putQueue(key, (was) => unmark(was, ticket));
};

/** What became of queued send `ticket`: taken, it leaves the queue; held
 *  back as busy, it's offered again later, backing off; lost, it waits in
 *  front, paused, for you to send it again. */
const settleQueued = (key: string, ticket: string, outcome: QueuedOutcome) => {
  if (outcome === "taken") {
    held.delete(key);
    putQueue(key, (q) => ({ ...q, items: q.items.filter((i) => i.sending !== ticket) }));
    return;
  }
  putQueue(key, (q) => ({ ...unmark(q, ticket), ...(outcome === "lost" ? { paused: true } : {}) }));
  if (outcome === "busy") {
    const times = (held.get(key)?.times ?? 0) + 1;
    const ms = heldRetryMs(times);
    held.set(key, { times, until: Date.now() + ms });
    checkAgain(key, ms);
  }
};

/** What another window or device did to `key`'s kept queue, shown here. */
const adopt = (key: string, value: unknown) => {
  const was = useChat.getState().queues[key] ?? emptyQueue();
  // What this window has on its way stays marked until the hub answers.
  const mine = new Map(was.items.filter((i) => i.sending).map((i) => [i.id, i.sending!]));
  const items = keptItems(value).map((i) => (!i.sending && mine.has(i.id) ? { ...i, sending: mine.get(i.id)! } : i));
  useChat.setState((s) => ({ queues: { ...s.queues, [key]: { ...was, items } } }));
};

/** The hub an agent key (`hub/agent`) is on. */
export const hubOf = (key: string): string => key.slice(0, key.indexOf("/"));

interface AgentsResponse {
  agents: {
    id: string;
    name?: string | null;
    model?: string | null;
    provider?: string | null;
    default?: boolean;
    picture?: unknown;
    personal_route?: unknown;
  }[];
}

/** Your own route on an agent as its hub lists it; `null` for anything
 *  else, read as the hub's models. */
const personalRouteOf = (raw: unknown): PersonalRouteShown | null => {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (
    typeof r.kind !== "string" ||
    typeof r.model !== "string" ||
    !r.model.trim() ||
    (r.fallback !== "wait" && r.fallback !== "hub") ||
    typeof r.connected !== "boolean"
  )
    return null;
  return {
    kind: r.kind,
    title: typeof r.title === "string" ? r.title : r.kind,
    model: r.model,
    fallback: r.fallback,
    connected: r.connected,
    ...(typeof r.refused === "string" && r.refused.trim() ? { refused: r.refused } : {}),
  };
};

const fetchAgents = async (hub: HubAccount): Promise<Agent[]> => {
  const res = await pairedHub(hub).fetch("GET", "/api/agents");
  if (!res.ok) throw new HubError(res.status, `${hub.label}: ${res.status === 401 ? "not paired any more" : res.statusText}`);
  const body = (await res.json()) as AgentsResponse;
  return body.agents.map((a) => ({
    hubId: hub.id,
    id: a.id,
    name: a.name || a.id,
    model: a.model ?? null,
    provider: a.provider ?? null,
    isDefault: a.default ?? false,
    picture: pictureOf(a.picture),
    personalRoute: personalRouteOf(a.personal_route),
  }));
};

/** The ids of the agents `hub` serves now, as the roster reads them. */
export const agentIdsOn = async (hub: HubAccount): Promise<string[]> => (await fetchAgents(hub)).map((a) => a.id);

/** A machine's agents aren't listed: its hub runs the sessions placed
 *  there and serves no agents (an older one's Desk agent is removed when
 *  its Desk Helper is updated). */
const machineAgents = async (): Promise<Agent[]> => [];

/** How many times the workspaces' agents have been asked for, and which of
 *  those is shown. */
let rosterReads = 0;
let rosterShown = 0;

/** You on `hub`: null when it doesn't know you, undefined when it
 *  couldn't say (unreachable, or failing). */
const fetchMe = async (hub: HubAccount): Promise<Me | null | undefined> => {
  try {
    const res = await pairedHub(hub).fetch("GET", "/api/me");
    if (res.status >= 500) return undefined;
    if (!res.ok || !(res.headers.get("content-type") ?? "").includes("json")) return null;
    const body = (await res.json()) as { id?: unknown; display_name?: unknown; picture?: unknown };
    if (typeof body.id !== "string") return null;
    const name = typeof body.display_name === "string" && body.display_name.trim() ? body.display_name.trim() : null;
    return { id: body.id, name, picture: pictureOf(body.picture) };
  } catch {
    return undefined;
  }
};

/** Each DM's count of reads of its history begun, and the count of the one
 *  shown, so a read that began before the one shown changes nothing. */
const readsBegun = new Map<string, number>();
/** How many reads of each DM's threads have begun: only the newest is shown. */
const threadsBegun = new Map<string, number>();
/** How many reads of each boss's channels have begun: only the newest is shown. */
const channelsBegun = new Map<string, number>();
/** Each boss's read of its channels under way, and whether it was asked
 *  for again meanwhile: one more read then, however many asked. */
const channelsReading = new Map<string, { again: boolean; done: Promise<void> }>();

/** Runs `read` for `key` once at a time: asked while it runs, it runs once
 *  more after, and the asker waits for that. */
const oneAtATime = (key: string, read: () => Promise<void>): Promise<void> => {
  const running = channelsReading.get(key);
  if (running) {
    running.again = true;
    return running.done;
  }
  const reading = { again: false, done: Promise.resolve() };
  reading.done = (async () => {
    try {
      do {
        reading.again = false;
        await read();
      } while (reading.again);
    } finally {
      if (channelsReading.get(key) === reading) channelsReading.delete(key);
    }
  })();
  channelsReading.set(key, reading);
  return reading.done;
};
const readShown = new Map<string, number>();

/** Each hub's count of pictures you've set there, so a read of you that
 *  began before one doesn't put the old picture back. */
const mySets = new Map<string, number>();

/** The agent a conversation key is with, on its hub: a thread's key
 *  (`<agent>#<parent>`) and a boss conversation's are with the agent of the
 *  DM they are beside, and `channel` is where on the hub each is kept. */
const whereIs = (
  s: Pick<ChatStore, "roster" | "hubs">,
  key: string,
): { agent: Agent; hub: HubAccount; channel?: string; parent?: string } | null => {
  const { agent: base, parent } = splitKey(key);
  const agent = s.roster.find((a) => agentKey(a) === base);
  const hub = agent && s.hubs.find((h) => h.id === agent.hubId);
  const channel = channelOf(key);
  return agent && hub ? { agent, hub, ...(parent ? { parent } : {}), ...(channel ? { channel } : {}) } : null;
};

/** Whether the thread on `parent` in DM `base` was started by its parent
 *  message: its own conversation holds that message as its first question. */
export const startedByParent = (s: Pick<ChatStore, "histories" | "starting">, base: string, parent: string): boolean =>
  !!s.starting[base]?.some((m) => m.id === parent) || !!s.histories[base]?.messages.some((m) => m.id === parent && m.startsThread);

/** The stretch of the DM that holds `parent`, the message thread `key` is
 *  on: what's loaded of it, else what's shown around a match, else the
 *  thread's own read of it; what an edit or a delete set aside left out. */
const leadOf = (s: Pick<ChatStore, "histories" | "conversations" | "around" | "leads" | "setAside">, key: string, parent: string): ChatMessage[] | undefined => {
  const base = mainKey(key);
  const seen = new Set<string>();
  const loaded = [...(s.histories[base]?.messages ?? []), ...(s.conversations[base]?.messages ?? [])].filter((m) => !seen.has(m.id) && !!seen.add(m.id));
  const read = s.leads[key];
  const aside = new Set(s.setAside[base]);
  return [loaded, s.around[base]?.messages, Array.isArray(read) ? read : undefined]
    .find((chat) => chat?.some((m) => m.id === parent))
    ?.filter((m) => !aside.has(m.id) && !(m.clientId && aside.has(m.clientId)));
};

/** Whether what's sent to `key` now waits in its queue whatever the agent
 *  is doing: behind what's queued there, or for a thread's read of its DM. */
export const waitsHere = (s: Pick<ChatStore, "queues" | "leads">, key: string): boolean =>
  (!!s.queues[key]?.items.length && !s.queues[key]!.paused) || s.leads[key] === "reading";

/** What agent `a`'s DM is offered: as its own connection said, else as its
 *  hub said on another while this one connects. */
export const offersOf = (s: Pick<ChatStore, "conversations" | "hubFeatures">, a: Pick<Agent, "hubId" | "id">): ReadonlySet<string> | undefined =>
  s.conversations[agentKey(a)]?.features ?? s.hubFeatures[a.hubId];

/** The turn `key`'s conversation sends: a DM turn, or in a thread one placed
 *  there, carrying the chat up to the thread's first message. A thread its
 *  parent started carries none: its own conversation began with it. */
export const turnOf = (key: string, voice?: DeskVoice): DeskTurn => {
  const { agent, parent } = splitKey(key);
  const turn = dmTurn(voice);
  if (!parent) return turn;
  const s = useChat.getState();
  const place = { kind: "dm", thread: parent } as const;
  const chat = leadOf(s, key, parent) ?? [];
  if (startedByParent(s, mainKey(key), parent) || chat.some((m) => m.id === parent && m.startsThread)) return { ...turn, place };
  const name = s.roster.find((a) => agentKey(a) === agent)?.name;
  return { ...turn, place, context: contextBefore(chat, parent, "You", name ?? "The agent") };
};

/** Reads the DM around the message thread `key` is on, for its turns'
 *  context, where Desk hasn't that message loaded: a thread opened from the
 *  Threads view or a search, or on a message older than the DM's page. What
 *  is sent to the thread waits for it, and goes once it is read or failed.
 *  A thread its own message started needs none. */
const readLead = async (key: string): Promise<void> => {
  const { parent, boss } = splitKey(key);
  const s = useChat.getState();
  const at = whereIs(s, key);
  const convo = live.get(key);
  if (!parent || boss || !at || !convo || s.leads[key] === "reading" || leadOf(s, key, parent) || startedByParent(s, mainKey(key), parent)) return;
  const put = (lead?: ChatStore["leads"][string]) =>
    useChat.setState(({ leads: { [key]: _was, ...leads } }) => ({ leads: lead ? { ...leads, [key]: lead } : leads }));
  put("reading");
  const page = await readAround(at.hub, at.agent.id, parent, 2 * CONTEXT_LINES).catch(() => null);
  // The thread forgotten meanwhile, or opened again: this read isn't its.
  if (live.get(key) !== convo) return;
  put(page?.messages.some((m) => m.id === parent) ? page.messages : undefined);
  drain(key);
};

/** A live conversation with the agent, opened if it isn't yet; false for
 *  an agent Desk doesn't know. */
const ensure = (key: string): boolean => {
  if (live.has(key)) return true;
  const { roster, hubs } = useChat.getState();
  const { agent: of, parent, boss } = splitKey(key);
  const base = mainKey(key);
  const agent = roster.find((a) => agentKey(a) === of);
  const hub = agent && hubs.find((h) => h.id === agent.hubId);
  if (!agent || !hub) return false;
  const kept = useChat.getState().queues[key] ? null : readQueue(key);
  // Desk's file read after the window opened: what it kept joins the queue.
  if (!deskState.fileRead)
    void deskState.loaded?.then((held) => {
      if (!live.has(key)) return;
      const late = keptItems(held[draftKey.queue(key)]?.value);
      if (late.length) putQueue(key, (q) => withKept(q, late));
    });
  if (!unwatch.has(key)) unwatch.set(key, deskState.watch(draftKey.queue(key), (v) => adopt(key, v)));
  useChat.setState((s) => ({
    conversations: { ...s.conversations, [key]: s.conversations[key] ?? emptyConversation() },
    ...(kept ? { queues: { ...s.queues, [key]: kept } } : {}),
  }));
  let everConnected = false;
  const settling = new Set<string>();
  // A boss's DM ends its own turns, and so does each thread of it on a hub
  // where the thread is a conversation of its own.
  const ownTurns = (states: Record<string, BossState | null>) =>
    conversing(states[base]) && (!parent || !!useChat.getState().conversations[key]?.features?.has(FEATURES.workChannels));
  const convo = new Conversation(hub, agent.id, (c) => {
    const was = useChat.getState().conversations[key];
    useChat.setState((s) => ({ conversations: { ...s.conversations, [key]: c } }));
    if (parent && c.features !== was?.features) live.get(key)?.endsOwnTurns(ownTurns(useBossStates.getState()));
    // A boss conversation is offered less than its hub's DMs are.
    if (c.features && c.features !== was?.features && !boss) useChat.getState().learnFeatures(hub.id, c.features);
    if (!parent && c.features?.has(FEATURES.dmThreads) && !was?.features?.has(FEATURES.dmThreads)) void useChat.getState().loadThreads(key);
    // Back after the hub restarted, or told frames were missed: what was
    // said meanwhile is only in its copy.
    const rejoined = c.connected && !was?.connected;
    if ((rejoined && everConnected) || (c.resyncs ?? 0) !== (was?.resyncs ?? 0)) {
      void useChat.getState().refreshHistory(key);
      if (!parent) void useChat.getState().loadThreads(key);
    } else if ((c.pushed ?? 0) !== (was?.pushed ?? 0)) {
      // A pushed message's cards and buttons are in the hub's copy only.
      void useChat.getState().refreshHistory(key);
    }
    if (rejoined) everConnected = true;
    // A thread's turns wait on its read of the DM, each time it connects
    // until one is had.
    if (rejoined && parent) void readLead(key);
    settleEdits(key, c);
    // Free again: what's queued goes next.
    queueMicrotask(() => drain(key));
    // A turn whose prompt never came live: only the hub's copy has it.
    if (was?.unprompted && !c.unprompted && !c.working && c.connected) void useChat.getState().refreshHistory(key);
    // A thread's count and who's working in it are the DM's to show; a
    // message that started it is in the DM's copy once its turn is under way.
    if (parent && !!c.working !== !!was?.working) {
      void useChat.getState().loadThreads(base);
      if (useChat.getState().starting[base]?.some((m) => m.id === parent))
        void useChat
          .getState()
          .refreshHistory(base)
          .then(() => pruneStarting(base));
    }
    // A turn that ended is in the hub's copy, by the id it was saved under.
    const settled = Object.values(c.turns).filter((t) => (t.state === "ended" || t.state === "failed") && !settling.has(t.ref));
    if (!settled.length) return;
    settled.forEach((t) => {
      settling.add(t.ref);
      stopped.delete(t.ref);
    });
    void useChat
      .getState()
      .refreshHistory(key)
      .finally(() => {
        // Its turn over and read, a message the hub kept no copy of (a
        // refusal, a command on a hub that doesn't say so) is settled here.
        live.get(key)?.unkeep(settled.flatMap((t) => (t.clientId ? [t.clientId] : [])));
        settled.forEach((t) => {
          settling.delete(t.ref);
          live.get(key)?.forget(t.ref);
        });
      });
  }, channelOf(key));
  convo.onQueued = (ticket, outcome) => settleQueued(key, ticket, outcome);
  live.set(key, convo);
  let was = false;
  // A boss found to run as one conversation has its channels read.
  const follow = (states: Record<string, BossState | null>) => {
    const on = ownTurns(states);
    convo.endsOwnTurns(on);
    if (on && !was && !parent) void useChat.getState().loadChannels(key);
    was = on;
  };
  follow(useBossStates.getState());
  bossWatch.set(key, useBossStates.subscribe(follow));
  // A thread opened while its DM isn't on screen still learns how its boss runs.
  if (parent && !(base in useBossStates.getState())) void readBossState(base, hub, agent.id);
  return true;
};

/** Gives way, in `key`'s live conversation, to what the hub's page just read
 *  (`kept`) shows, and places what it passed. */
const settleLive = (key: string, kept: ChatMessage[], read: Reading) => {
  const convo = useChat.getState().conversations[key];
  if (!convo?.messages.length) return;
  // A hub with client ids says which live message each kept row is.
  if (convo.features?.has(FEATURES.clientIds)) {
    live.get(key)?.drop(keptOf(kept, convo.messages));
    return;
  }
  // An older hub's copies are matched by what they say and when.
  const now = new Date().toISOString();
  const { ids, anchors, twins } = settle(kept, convo.messages, now, !!convo.features?.has(FEATURES.stream), read);
  live.get(key)?.place(anchors, twins);
  live.get(key)?.drop(ids);
};

/** Each agent's name as its hub last listed it: an optimistic rename in
 *  Desk isn't one until the hub lists it. */
const lastRead = new Map<string, string>();
let renamedTo: (key: string, was: string, now: string) => void = () => {};
/** Calls `f` when the hub lists an agent under a new name. */
export const onRenamed = (f: (key: string, was: string, now: string) => void): void => {
  renamedTo = f;
};

/** The newest `showAround` ask for each DM, by key. */
const arounds = new Map<string, number>();

export const useChat = create<ChatStore>((set, get) => ({
  hubs: [],
  roster: [],
  rosterErrors: {},
  rosterTrouble: {},
  me: {},
  refreshMe: async (hubId) => {
    const hub = get().hubs.find((h) => h.id === hubId);
    if (!hub) return;
    const sets = mySets.get(hubId) ?? 0;
    const me = await fetchMe(hub);
    if (me === undefined || (mySets.get(hubId) ?? 0) !== sets || !get().hubs.some((h) => h.id === hubId)) return;
    set((s) => {
      const { [hubId]: _was, ...others } = s.me;
      return { me: me ? { ...others, [hubId]: me } : others };
    });
  },
  setPicture: (who, picture) => {
    if ("me" in who) mySets.set(who.me, (mySets.get(who.me) ?? 0) + 1);
    set((s) =>
      "agent" in who
        ? { roster: s.roster.map((a) => (agentKey(a) === who.agent ? { ...a, picture } : a)) }
        : s.me[who.me]
          ? { me: { ...s.me, [who.me]: { ...s.me[who.me]!, picture } } }
          : s,
    );
  },
  conversations: {},
  histories: {},
  activeAgent: null,
  panelAgent: null,
  hubFeatures: {},
  learnFeatures: (hubId, features) =>
    set((s) => {
      const had = s.hubFeatures[hubId];
      const same = had && had.size === features.size && [...features].every((f) => had.has(f));
      return same ? s : { hubFeatures: { ...s.hubFeatures, [hubId]: features } };
    }),
  rosterRead: false,
  hubsRead: false,
  setHubs: (hubs) => {
    const before = get().hubs;
    /** Conversations on a hub Desk now reaches with another token (paired
     *  again, as you): reopened with it, under the same keys. */
    const reopen: string[] = [];
    for (const [key, c] of live) {
      const hub = hubs.find((h) => key.startsWith(`${h.id}/`));
      const was = hub && before.find((h) => h.id === hub.id);
      if (!hub || (was && (was.revision !== hub.revision || was.url !== hub.url))) {
        c.close();
        live.delete(key);
        if (hub) reopen.push(key);
      }
    }
    set((s) => ({
      hubs,
      hubsRead: true,
      histories: Object.fromEntries(Object.entries(s.histories).filter(([key]) => hubs.some((h) => key.startsWith(`${h.id}/`)))),
      // On a hub that isn't paired any more, the side panel's agent is gone.
      panelAgent: hubs.some((h) => s.panelAgent?.startsWith(`${h.id}/`)) ? s.panelAgent : null,
      // Who you are on a hub reached with another token is read again.
      me: Object.fromEntries(
        Object.entries(s.me).filter(([id]) => {
          const now = hubs.find((h) => h.id === id);
          const was = before.find((h) => h.id === id);
          return now && was && now.revision === was.revision && now.url === was.url;
        }),
      ),
    }));
    for (const key of reopen) ensure(key);
    void get().refreshRoster();
    for (const hub of hubs.filter((h) => !(h.id in get().me))) void get().refreshMe(hub.id);
  },
  refreshRoster: async () => {
    const nth = ++rosterReads;
    const asked = get().hubs;
    const results = await Promise.allSettled(asked.map((h) => (h.machine ? machineAgents() : fetchAgents(h))));
    // One asked later has answered already: what this one says is older.
    if (nth < rosterShown) return;
    rosterShown = nth;
    const roster: Agent[] = [];
    const rosterErrors: Record<string, string> = {};
    const rosterTrouble: Record<string, "signedOut" | "unreachable" | "other"> = {};
    const read = new Set<string>();
    get().hubs.forEach((hub) => {
      const r = results[asked.findIndex((h) => h.id === hub.id && h.revision === hub.revision && h.url === hub.url)];
      if (!r) {
        // Paired, or signed in to again, since: as it was until it is read.
        const { roster: was, rosterErrors: errors, rosterTrouble: trouble } = get();
        roster.push(...was.filter((a) => a.hubId === hub.id));
        if (errors[hub.id] !== undefined) rosterErrors[hub.id] = errors[hub.id]!;
        if (trouble[hub.id]) rosterTrouble[hub.id] = trouble[hub.id]!;
        return;
      }
      if (r.status === "fulfilled") {
        // An agent being built again is kept, where it was, until it serves.
        const settling = get().settling;
        const listed = new Set(r.value.map(agentKey));
        const fresh = [...r.value];
        get()
          .roster.filter((a) => a.hubId === hub.id)
          .forEach((a, at) => {
            if (settling[agentKey(a)] && !listed.has(agentKey(a))) fresh.splice(Math.min(at, fresh.length), 0, a);
          });
        roster.push(...fresh);
        for (const a of r.value) {
          const key = agentKey(a);
          const was = lastRead.get(key);
          if (was !== undefined && was !== a.name) renamedTo(key, was, a.name);
          lastRead.set(key, a.name);
        }
        read.add(hub.id);
      } else {
        // This computer's hub being down doesn't make its agents vanish: the
        // last list stays (Desk marks it stale) until the hub answers.
        if (hub.local) roster.push(...get().roster.filter((a) => a.hubId === hub.id));
        rosterErrors[hub.id] = r.reason instanceof Error ? r.reason.message : String(r.reason);
        rosterTrouble[hub.id] =
          r.reason instanceof HubError ? (r.reason.status === 401 ? "signedOut" : "other") : r.reason instanceof TypeError || /reach/i.test(rosterErrors[hub.id]!) ? "unreachable" : "other";
      }
    });
    // The side panel's agent goes once its hub has been read without it.
    const panel = get().panelAgent;
    const gone = !!panel && read.has(hubOf(panel)) && !roster.some((a) => agentKey(a) === panel);
    set({ roster, rosterErrors, rosterTrouble, rosterRead: true, ...(gone ? { panelAgent: null } : {}) });
    get().reopenDm();
  },
  reopenDm: () => {
    const key = get().activeAgent;
    if (key && !live.has(key) && get().roster.some((a) => agentKey(a) === splitKey(key).agent)) get().openDm(key);
  },
  setPanelAgent: (key) => {
    set((s) => (s.panelAgent === key ? s : { panelAgent: key }));
  },
  openDm: (key) => {
    if (!ensure(key)) return;
    set({ activeAgent: key });
    get().watchDm(key);
  },
  watchDm: (key) => {
    if (!ensure(key)) return;
    if (!get().histories[key] || get().histories[key]!.state === "failed") void get().loadHistory(key);
  },
  loadHistory: async (key) => {
    const target = whereIs(get(), key);
    if (!target) return;
    const putHistory = (h: Partial<History>) =>
      set((s) => ({ histories: { ...s.histories, [key]: { ...(s.histories[key] ?? blankHistory()), ...h } } }));
    putHistory({ state: "loading" });
    // What's sent from here on, the read may not have seen.
    const started = new Date().toISOString();
    try {
      const page = await fetchHistory(target.hub, target.agent.id, undefined, target.channel);
      if (!get().histories[key]) return; // forgotten meanwhile
      putHistory(
        page
          ? { state: "ready", messages: page.messages, more: page.more, earlier: "idle", loadedAt: started }
          : { state: "absent", messages: [], more: false },
      );
      if (page) settleLive(key, page.messages, { began: started, seen: new Set() });
    } catch {
      if (get().histories[key]) putHistory({ state: "failed" });
    }
  },
  loadEarlier: async (key) => {
    const history = get().histories[key];
    const target = whereIs(get(), key);
    const first = history && cursorIn(history.messages, "first");
    if (!target || !history || history.state !== "ready" || !history.more || history.earlier === "loading" || !first) return;
    const put = (f: (h: History) => Partial<History>) =>
      set((s) => (s.histories[key] ? { histories: { ...s.histories, [key]: { ...s.histories[key]!, ...f(s.histories[key]!) } } } : {}));
    put(() => ({ earlier: "loading" }));
    try {
      const page = await fetchHistory(target.hub, target.agent.id, first, target.channel);
      put((h) => ({
        earlier: "idle",
        messages: page ? prepend(page.messages, h.messages) : h.messages,
        more: page ? page.more && page.messages.length > 0 : false,
      }));
    } catch {
      put(() => ({ earlier: "failed" }));
    }
  },
  refreshHistory: async (key) => {
    const target = whereIs(get(), key);
    if (!target || get().histories[key]?.state !== "ready") return;
    const started = new Date().toISOString();
    const read = (readsBegun.get(key) ?? 0) + 1;
    readsBegun.set(key, read);
    let page;
    try {
      page = await fetchHistory(target.hub, target.agent.id, undefined, target.channel);
    } catch {
      return; // What's shown stays; the next open reads it again.
    }
    const was = get().histories[key];
    if (!page || was?.state !== "ready") return;
    // One begun before the read shown came back after it: it has nothing newer.
    if (read < (readShown.get(key) ?? 0)) return;
    readShown.set(key, read);
    const first = cursorIn(was.messages, "first");
    // Earlier pages already read stay above it.
    const reachesBack = !first || page.messages.some((m) => m.id === first);
    set((s) => ({
      histories: {
        ...s.histories,
        [key]: {
          ...was,
          messages: prepend(was.messages, keepingSame(was.messages, page.messages)),
          more: reachesBack ? page.more : was.more,
          loadedAt: started,
        },
      },
    }));
    settleLive(key, page.messages, { began: started, seen: new Set(was.messages.map((m) => m.id)) });
  },
  send: (key, content, opts = {}) => {
    unpause(key);
    const { parent } = splitKey(key);
    const base = mainKey(key);
    // The message a thread was started by, sent (again) under its parent's
    // id: it starts the thread, which the hub does once.
    const starts = !!parent && opts.message === parent && !!get().starting[base]?.some((m) => m.id === parent);
    return (
      (live.get(key)?.send(content, {
        turn: { ...turnOf(key, opts.voice), ...(opts.message ? { message: opts.message } : {}), ...(starts ? { starts_thread: true } : {}) },
        attachments: opts.attachments,
      }) ?? false) !== false
    );
  },
  retry: (key, id) => {
    const m = get().conversations[key]?.messages.find((x) => x.id === id && x.undelivered);
    if (!m) return false;
    // Taken away first: the message sent again is the same one, by its id.
    live.get(key)?.remove(id);
    const again = { ...(m.attachments?.length ? { attachments: m.attachments } : {}), ...(m.clientId ? { message: m.clientId } : {}) };
    if (get().send(key, m.content, again)) return true;
    live.get(key)?.restore(m);
    return false;
    return true;
  },
  discard: (key, id) => live.get(key)?.remove(id),
  answerPrompt: (key, requestId, choice) => live.get(key)?.answer(requestId, choice) ?? false,
  sendTo: (key, content, opts) =>
    new Promise((resolve) => {
      if (!ensure(key)) return resolve(false);
      // The connection opens asynchronously; send once it is up.
      let tries = 0;
      const attempt = () => {
        if (get().send(key, content, opts)) resolve(true);
        else if (++tries < 40) setTimeout(attempt, 150);
        else resolve(false);
      };
      attempt();
    }),
  cancel: (key) => {
    // Paused first, so the turn ending doesn't send the queue on.
    putQueue(key, (q) => (q.items.length && !q.paused ? { ...q, paused: true } : q));
    const c = get().conversations[key];
    for (const t of Object.values(c?.turns ?? {})) if (t.state === "live") stopped.add(t.ref);
    live.get(key)?.cancel();
  },
  paused: {},
  pause: (key) => {
    const c = get().conversations[key];
    if (!c?.working) return;
    const now = Date.now();
    const turn = currentTurn(c);
    const card = turn?.progress?.card;
    const steps = card ? card.earlier + card.steps.length : (turn?.tools.length ?? 0);
    get().cancel(key);
    set((s) => ({ paused: { ...s.paused, [key]: { since: turn?.since ?? c.working!.since, at: now, steps } } }));
  },
  resume: (key) => {
    unpause(key);
    askNext(key, CARRY_ON);
  },
  nudge: (key) => {
    get().send(key, NUDGE);
  },
  restartStep: (key) => {
    get().cancel(key);
    askNext(key, RESTART_STEP);
  },
  queues: {},
  threads: {},
  channels: {},
  starting: {},
  release: (key) => {
    if (!splitKey(key).parent || !live.has(key)) return;
    const s = get();
    const c = s.conversations[key];
    if (isRunning(c) || s.queues[key]?.items.length || c?.messages.some((m) => m.undelivered)) return;
    // A turn not yet over, or a thread its message is still starting (not
    // in the hub's copy of the DM yet), stays.
    if (Object.values(c?.turns ?? {}).some((t) => t.state !== "ended" && t.state !== "failed")) return;
    const { parent } = splitKey(key);
    if (s.starting[mainKey(key)]?.some((m) => m.id === parent)) return;
    get().forget(key);
  },
  startThread: (key, content, opts = {}) => {
    const id = opts.message ?? crypto.randomUUID();
    const thread = threadKey(key, id);
    if (splitKey(key).parent || !ensure(thread)) return Promise.resolve(null);
    const top: ChatMessage = {
      id,
      clientId: id,
      role: "user",
      content,
      at: new Date().toISOString(),
      status: "complete",
      tools: [],
      startsThread: true,
      ...(opts.attachments?.length ? { attachments: opts.attachments } : {}),
    };
    set((s) => ({ starting: { ...s.starting, [key]: [...(s.starting[key] ?? []).filter((m) => m.id !== id), top] } }));
    // The thread's connection opens asynchronously: sent once it is up.
    return new Promise((resolve) => {
      let tries = 0;
      const attempt = () => {
        if (get().send(thread, content, { message: id, ...(opts.attachments?.length ? { attachments: opts.attachments } : {}) })) return resolve(id);
        if (++tries < START_TRIES) return void setTimeout(attempt, START_RETRY_MS);
        set((s) => ({ starting: { ...s.starting, [key]: (s.starting[key] ?? []).filter((m) => m.id !== id) } }));
        resolve(null);
      };
      attempt();
    });
  },
  loadThreads: async (key) => {
    void get().loadChannels(key);
    const target = whereIs(get(), key);
    if (!target || target.parent || !get().conversations[key]?.features?.has(FEATURES.dmThreads)) return;
    const read = (threadsBegun.get(key) ?? 0) + 1;
    threadsBegun.set(key, read);
    try {
      const threads = await fetchThreads(target.hub, target.agent.id);
      // A later read, or the DM forgotten, meanwhile: this one is stale.
      if (threadsBegun.get(key) !== read || !get().conversations[key]) return;
      set((s) => ({ threads: { ...s.threads, [key]: threads } }));
    } catch {
      // What's shown stays; the next change reads it again.
    }
  },
  loadChannels: async (key) => {
    const kept = () => !!get().conversations[key]?.features?.has(FEATURES.workChannels) && conversing(useBossStates.getState()[key]);
    if (splitKey(key).parent !== undefined || !kept()) return;
    return oneAtATime(key, async () => {
      const target = whereIs(get(), key);
      if (!target || !kept()) return;
      const read = (channelsBegun.get(key) ?? 0) + 1;
      channelsBegun.set(key, read);
      try {
        // Ended helpers are archived: their chips still say how they ended.
        const archived = !!get().conversations[key]?.features?.has(FEATURES.threadsAreHelpers);
        const channels = await fetchChannels(target.hub, target.agent.id, { scope: splitKey(key).boss?.scope, archived });
        if (channelsBegun.get(key) !== read || !get().conversations[key]) return;
        set((s) => {
          const { [key]: _was, ...rest } = s.channels;
          return { channels: channels ? { ...rest, [key]: channels } : rest };
        });
      } catch {
        // What's shown stays; the next change reads it again.
      }
    });
  },
  copyReply: async (key, text) => {
    const target = whereIs(get(), key);
    if (!target?.parent) return false;
    try {
      await copyToChat(target.hub, target.agent.id, target.parent, text);
    } catch {
      return false;
    }
    // The DM shows it from the hub's copy.
    void get().refreshHistory(mainKey(key));
    return true;
  },
  setAside: {},
  orphans: {},
  around: {},
  leads: {},
  showAround: async (key, id) => {
    const target = whereIs(get(), key);
    if (!target) return;
    const n = (arounds.get(key) ?? 0) + 1;
    arounds.set(key, n);
    // Only the newest ask is shown, or answers for: a slower, older one
    // resolving (or failing) last would put up a stretch that doesn't hold
    // the match chosen, or say the newer one failed.
    let page;
    try {
      page = await readAround(target.hub, target.agent.id, id);
    } catch (e) {
      if (arounds.get(key) === n) throw e;
      return;
    }
    if (arounds.get(key) !== n) return;
    set((s) => ({ around: { ...s.around, [key]: page } }));
  },
  leaveAround: (key) => {
    arounds.set(key, (arounds.get(key) ?? 0) + 1);
    set((s) => {
      if (!s.around[key]) return {};
      const { [key]: _gone, ...around } = s.around;
      return { around };
    });
  },
  deleteMine: async (key, id, ids, replies, forget) => {
    const target = whereIs(get(), key);
    if (!target) throw new Error("This agent isn’t on a hub Desk is paired with right now.");
    await deleteMessage(target.hub, target.agent.id, id, forget);
    set((s) => ({
      setAside: { ...s.setAside, [key]: [...(s.setAside[key] ?? []), ...ids] },
      orphans: { ...s.orphans, [key]: [...(s.orphans[key] ?? []), ...replies] },
    }));
    // Once the hub's read is in, it says which replies answered it: what
    // was guessed here goes.
    void get()
      .refreshHistory(key)
      .then(() => {
        const kept = new Set((get().histories[key]?.messages ?? []).map((m) => m.id));
        set((s) => ({ orphans: { ...s.orphans, [key]: (s.orphans[key] ?? []).filter((id) => !kept.has(id)) } }));
      });
  },
  editLast: (key, replaces, aside, text) => {
    // Checked again as it goes: the editor may have been open a while.
    if (isRunning(get().conversations[key])) return "busy";
    if (get().queues[key]?.items.length) return "queued";
    const convo = live.get(key);
    const clientId = crypto.randomUUID();
    const sent = text.trim() ? convo?.send(text, { turn: { ...turnOf(key), edit: { replaces }, message: clientId } }) : false;
    if (!sent || !convo) return "offline";
    if (sent.turnRef) edits.set(key, [...(edits.get(key) ?? []), { ref: sent.turnRef, clientId, text, aside }]);
    // The live copies of what's set aside go too: once the hub's read
    // leaves the kept ones out, nothing would hide them.
    const gone = new Set(aside);
    convo.drop(new Set((get().conversations[key]?.messages ?? []).filter((m) => m.clientId !== clientId && (gone.has(m.id) || (m.clientId && gone.has(m.clientId)) || (m.replyTo && gone.has(m.replyTo)))).map((m) => m.id)));
    set((s) => ({ setAside: { ...s.setAside, [key]: [...(s.setAside[key] ?? []), ...aside] } }));
    return null;
  },
  editBack: {},
  tookEditBack: (key) =>
    set((s) => {
      const { [key]: _took, ...editBack } = s.editBack;
      return { editBack };
    }),
  editingQueued: (key, id) => {
    putQueue(key, (q) => {
      if ((q.editing ?? null) === id) return q;
      const { editing: _was, ...rest } = q;
      return id ? { ...rest, editing: id } : rest;
    });
    // The edit is in: what was held for it goes, if it may.
    if (!id) drain(key);
  },
  enqueue: (key, text, attachments) => {
    if (!text.trim() && !attachments?.length) return;
    const item = { id: crypto.randomUUID(), text, ...(attachments?.length ? { attachments } : {}) };
    putQueue(key, (q) => ({ ...q, items: [...q.items, item] }));
    drain(key);
  },
  editQueued: (key, id, text) =>
    putQueue(key, (q) => ({
      ...q,
      items: q.items.flatMap((i) => (i.id !== id ? [i] : text.trim() || i.attachments?.length ? [{ ...i, text }] : [])),
    })),
  removeQueued: (key, id) => putQueue(key, (q) => ({ ...q, items: q.items.filter((i) => i.id !== id) })),
  sendQueuedNow: (key, id) => {
    const item = get().queues[key]?.items.find((i) => i.id === id);
    const files = item?.attachments ?? [];
    // Files can't join a turn under way; with none running they go now.
    if (!item || item.sending || (files.length && isRunning(get().conversations[key]))) return false;
    if (!get().send(key, item.text, files.length ? { attachments: files } : {})) return false;
    get().removeQueued(key, id);
    return true;
  },
  resumeQueue: (key) => {
    held.delete(key);
    putQueue(key, (q) => (q.paused ? { ...q, paused: false } : q));
    drain(key);
  },
  rename: (key, name) => set((s) => ({ roster: s.roster.map((a) => (agentKey(a) === key ? { ...a, name } : a)) })),
  settling: {},
  settle: (key, on) =>
    set((s) => {
      if (!!s.settling[key] === on) return s;
      const { [key]: _done, ...rest } = s.settling;
      return { settling: on ? { ...rest, [key]: true } : rest };
    }),
  forget: (key) => {
    // A DM's threads go with it.
    if (!splitKey(key).parent) {
      const s = get();
      const kept = [...live.keys(), ...Object.keys(s.conversations), ...Object.keys(s.histories), ...Object.keys(s.queues)];
      for (const k of new Set(kept)) if (k.startsWith(`${key}#`)) get().forget(k);
    }
    live.get(key)?.close();
    // A read of its threads or channels still out is stale once it is
    // forgotten, even if it is opened again.
    threadsBegun.set(key, (threadsBegun.get(key) ?? 0) + 1);
    channelsBegun.set(key, (channelsBegun.get(key) ?? 0) + 1);
    channelsReading.delete(key);
    keepQueue(key, emptyQueue());
    held.delete(key);
    edits.delete(key);
    clearTimeout(later.get(key));
    later.delete(key);
    unwatch.get(key)?.();
    unwatch.delete(key);
    bossWatch.get(key)?.();
    bossWatch.delete(key);
    live.delete(key);
    set((s) => {
      const { [key]: _gone, ...conversations } = s.conversations;
      const { [key]: _kept, ...histories } = s.histories;
      const { [key]: _queued, ...queues } = s.queues;
      const { [key]: _aside, ...setAside } = s.setAside;
      const { [key]: _orphans, ...orphans } = s.orphans;
      const { [key]: _around, ...around } = s.around;
      const { [key]: _lead, ...leads } = s.leads;
      const { [key]: _back, ...editBack } = s.editBack;
      const { [key]: _threads, ...threads } = s.threads;
      const { [key]: _channels, ...channels } = s.channels;
      const { [key]: _starting, ...starting } = s.starting;
      return {
        threads,
        channels,
        starting,
        conversations,
        histories,
        queues,
        setAside,
        orphans,
        around,
        leads,
        editBack,
        activeAgent: s.activeAgent === key ? null : s.activeAgent,
        panelAgent: s.panelAgent === key ? null : s.panelAgent,
      };
    });
  },
}));
