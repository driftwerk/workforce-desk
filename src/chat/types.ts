import type { DeskAlarm } from "../alarms/alarm";
import type { DeskExtras, Step } from "../hub/types";
import type { Picture } from "../pictures/pictures";
import type { OnItsOwnKind } from "../hub/client";

/** A hub Desk talks to: the local one, or a remote hub paired as a device. */
export interface HubAccount {
  id: string;
  label: string;
  url: string;
  local: boolean;
  /** The machine whose engine this is (see hub/machines.ts), reached with
   *  its device token for chat, the floor and its link; none for every
   *  other hub. Only its boss is shown of its agents. */
  machine?: string;
  /** Changes whenever Desk's token for the hub does (paired again, or
   *  renewed): an opaque value, never the token, which only Desk's native
   *  side holds. */
  revision: string;
  /** The address Desk signed in at, when it isn't `url`: Settings then
   *  offers only to disconnect it. */
  movedFrom?: string;
}

const onlyWorkspaces = new WeakMap<readonly HubAccount[], readonly HubAccount[]>();

/** The hubs that are workspaces (this computer's among them): every hub
 *  account but a machine's engine, whose boss alone Desk shows, by its own
 *  path. The same list for the same hubs, so it is safe in a selector. */
export const workspaces = (hubs: readonly HubAccount[]): readonly HubAccount[] => {
  let out = onlyWorkspaces.get(hubs);
  if (!out) {
    out = hubs.some((h) => h.machine) ? hubs.filter((h) => !h.machine) : hubs;
    onlyWorkspaces.set(hubs, out);
  }
  return out;
};

export interface Agent {
  hubId: string;
  id: string;
  name: string;
  model: string | null;
  /** What it runs on, as the hub names it: `claude-code`, `chatgpt`, … */
  provider: string | null;
  /** Its hub's default agent. */
  isDefault: boolean;
  /** Its picture, where its hub keeps one. */
  picture?: Picture | null;
  /** What your own conversations with it run on, when that is your own
   *  subscription rather than the hub's (`provider`, `model`). Absent: the
   *  hub's, or a hub from before it said. */
  personalRoute?: PersonalRouteShown | null;
}

/** Your own route on an agent, as its hub lists it to you. */
export interface PersonalRouteShown {
  /** `claude-code` or `codex`. */
  kind: string;
  /** How the subscription reads: "Claude". */
  title: string;
  /** The model your conversation turns run on. */
  model: string;
  /** `wait`: a turn your login can't take stops and says why. `hub`: it
   *  runs on the hub's models instead. */
  fallback: "wait" | "hub";
  /** Whether you have a working login of your own for it now. */
  connected: boolean;
  /** Why it can't take this agent's turns here at all (they stop and say
   *  so); none when it can. */
  refused?: string | null;
}

/** You, as a hub knows you: your account there, your name and picture. */
export interface Me {
  id: string;
  name: string | null;
  picture: Picture | null;
}

const PROVIDERS: Record<string, string> = {
  "claude-code": "Claude plan",
  chatgpt: "ChatGPT plan",
  codex: "ChatGPT plan (Codex)",
  anthropic: "Anthropic API",
  bedrock: "AWS Bedrock",
  "vertex-anthropic": "Google Vertex",
  openrouter: "OpenRouter",
  gemini: "Gemini API",
  grok: "Grok API",
  ollama: "Ollama",
  vllm: "Self-hosted",
  cerebras: "Cerebras",
  zai: "Z.ai",
};

export const providerLabel = (p: string | null): string | null => (p ? (PROVIDERS[p] ?? p) : null);

/** What your own turns with `a` run on, when that is your own route: its
 *  label, the model, and what it says beside them. `null` when they run on
 *  the hub's models, as a route whose login is missing and that falls back
 *  to the hub's does. */
export const yourRoute = (a: Pick<Agent, "provider" | "personalRoute">): { label: string; model: string; note: string | null } | null => {
  const r = a.personalRoute;
  if (!r || (!r.connected && r.fallback === "hub")) return null;
  const plan = PROVIDERS[r.kind] ?? `${r.title} plan`;
  // Nothing runs on its model here, so none is named.
  if (r.refused) return { label: `Your ${plan}, which can’t run here`, model: "", note: r.refused };
  const label = `Your ${plan}${r.connected ? "" : " (not connected)"}`;
  const note =
    r.fallback === "hub"
      ? `falls back to ${providerLabel(a.provider) ?? "the hub’s models"}`
      : r.connected
        ? "stops if your plan can’t take a turn"
        : "waits until you connect it";
  return { label, model: r.model, note };
};

/** "Local · Claude plan · claude-sonnet-5-5", or what your own route runs:
 *  "Patchwork · Your Claude plan · opus · falls back to AWS Bedrock". */
export const describeAgent = (a: Agent, hubLabel: string): string => {
  const mine = yourRoute(a);
  return mine
    ? [hubLabel, mine.label, mine.model, mine.note].filter(Boolean).join(" · ")
    : [hubLabel, providerLabel(a.provider), a.model].filter(Boolean).join(" · ");
};

export const agentKey = (a: Pick<Agent, "hubId" | "id">): string => `${a.hubId}/${a.id}`;

/** The hub an agent on `hubId` is on, by name, where it isn't plain which:
 *  a workspace elsewhere, while you have more than one. */
export const hubShown = (hubs: readonly HubAccount[], hubId: string): string | undefined => {
  const hub = hubs.find((h) => h.id === hubId);
  return hub && !hub.local && !hub.machine && workspaces(hubs).length > 1 ? hub.label : undefined;
};

/** Who sent something, as a pop-up names them: the
 *  agent, and its hub where `hubShown` says. */
export const sender = (agent: string, hub?: string): string => (hub ? `${agent} · ${hub}` : agent);

export interface ToolCall {
  name: string;
  done: boolean;
  /** When its start and end frames came (ms, this computer's clock). */
  startedAt?: number;
  endedAt?: number;
}

/** Who said a DM message, as a hub that says so tells it: you (typed, or
 *  a suggestion you said yes to), the overseer (a nudge or task it sent
 *  on), or the agent. */
export interface Author {
  kind: "you" | "overseer" | "agent";
  id: string;
  name: string;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  /** How a spoken answer is said, voice directions and all, where that differs
   *  from `content`, which never has them. Only for the voice: nothing shows,
   *  copies or searches it. */
  speech?: string;
  at: string;
  status: "complete" | "streaming" | "error";
  tools: ToolCall[];
  /** What an overseer's message mentions to act on in place. */
  desk?: DeskExtras;
  /** Who said it, where the hub says. */
  author?: Author;
  /** A message of yours you didn't type here: sent on by the overseer,
   *  as the hub delivered it live. */
  sentOn?: boolean;
  /** Why the hub delivered it outside a turn: a reminder, a job's answer, … */
  delivery?: DeliveryKind;
  /** The routed approval it asks you to decide. */
  requestId?: string;
  /** The batch of routed approvals its card asks, read live from its hub. */
  batch?: DeskBatch;
  /** The talk between agents it stands for, read live from its hub. */
  talk?: string;
  /** Its files. */
  attachments?: Attachment[];
  /** The kept message it goes before: a live message the hub has passed
   *  without keeping it as it is (an older hub keeps no image of its own). */
  placedBefore?: string;
  /** The kept message that says its words without its files: a live message
   *  whose files show on that one (an older hub keeps no person's files). */
  keptAs?: string;
  /** The Desk turn it answers, where the hub said. */
  turnRef?: string;
  /** An answer the hub's turn end said it didn't keep under the id it
   *  streamed with: its kept copy is known by what it says, as on a hub
   *  that doesn't stream by id. */
  byWords?: boolean;
  /** Desk's own id for a message you sent, which the hub keeps it under: on
   *  a hub with client ids, the kept copy is known by it alone. */
  clientId?: string;
  /** Changed after it was sent: a newer version replaced it, and the turn
   *  that answered the old one was set aside. */
  edited?: boolean;
  /** An answer to a message you deleted since. */
  answeredDeleted?: boolean;
  /** Your message in the DM that started the thread on itself, where the
   *  agent answered it. */
  startsThread?: boolean;
  /** Where a kept message is in the hub's archive: higher was kept later. */
  seq?: number;
  /** The client id of the message whose turn said this: an answer, the
   *  tools it ran, or what it failed with. */
  replyTo?: string;
  /** The tools the turn that said it ran, as the hub kept them. */
  steps?: Step[];
  /** A boss's working note in its conversation: shown muted, never for
   *  you. */
  note?: boolean;
  /** The turn of a boss's conversation that said it, where the hub said:
   *  its words to you and its working note share it. */
  turn?: string;
  /** A boss's own words to you in its conversation: a message, whatever it
   *  was delivered as. */
  told?: boolean;
  /** A notice the boss's conversation was given, by its kind: one compact
   *  row of its DM, never for you. */
  notice?: string;
  /** How much a boss's working note or notice row matters, as its hub
   *  weighed it: unsaid on everything else, and by an older hub. */
  weight?: Weight;
  /** A boss's reaction (its content, an emoji) on your message of this id:
   *  shown on that message, never as one of its own. */
  reactsTo?: string;
  /** A turn's failure that a later answer has replaced: shown folded away. */
  superseded?: boolean;
  /** A line pointing to what a work channel said or asks. */
  pointer?: ChannelPointer;
  /** Your words, moved to the work channel of this conversation. */
  moved?: string;
  /** The Slack draft it carries the card of, for you to send or not. */
  slackDraft?: string;
  /** A command the hub answered itself (`/status`, `cmd: help`, an unknown
   *  `/word`), or its answer: shown as a command, kept nowhere, and so
   *  shown only here, settled. */
  command?: boolean;
  /** A live message whose turn is over and that the hub kept no copy of (a
   *  command, a refusal): it goes by its place among what was kept, never
   *  waiting on a copy that won't come. */
  unkept?: boolean;
  /** A message you sent that the hub never said it had: not confirmed in
   *  time, or lost with the connection. Offered again or taken away. */
  undelivered?: boolean;
  /** The client id of the next message sent from here after it: a live
   *  message no read will name goes before that one once it is kept,
   *  whatever the clocks say. */
  before?: string;
}

// ── Desk as a surface of the hub (mirrors the hub's `workforce_core::desk`) ──

/** The channel of your DM with an agent; each room is `desk:<id>`. */
export const DESK_DM = "desk";

/** What the channel of a thread of the DM starts with. */
const THREAD_CHANNEL = "desk:thread:";

/** The Desk channel of the thread on `parent`. */
export const threadChannel = (parent: string): string => `${THREAD_CHANNEL}${parent}`;

/** The message the thread kept on `channel` is on, when it is a thread's. */
export const threadParent = (channel: string): string | undefined =>
  (channel.startsWith(THREAD_CHANNEL) && channel.slice(THREAD_CHANNEL.length)) || undefined;

/** What a hub offers Desk, as its `connected` or hub link's `hello` says. */
export const FEATURES = {
  /** Structured turns: a place, a speaker and thread lines. */
  place: "desk.place",
  /** Turn refs, reply ids, snapshots and `turn_end`. */
  stream: "desk.stream",
  /** The hub link and draining conversations by cursor. */
  deliveries: "desk.deliveries",
  /** The hub link says when the person's floor changes. */
  floor: "desk.floor",
  /** The hub link says when the person's plan usage changes. */
  usage: "desk.usage",
  /** A message may be sent to wait for the running turn: refused as busy
   *  while it works, rather than steering it. */
  queue: "desk.queue",
  /** The DM's read names Desk's own id for each message sent under one, and
   *  each kept row's place in the archive: a live message is known by its
   *  id alone. A hub without it is matched by words (./legacy.ts). */
  clientIds: "desk.client_ids",
  /** A DM turn may replace your latest message (`edit`): the hub sets the
   *  old one and everything after it aside, and tells the agent what the
   *  set-aside reply did. */
  edit: "desk.edit",
  /** Your own DM messages can be deleted, with the memories saved from
   *  them (./remove.ts); the replies to one are marked `answered_deleted`. */
  delete: "desk.delete",
  /** A DM's whole history can be searched on the hub, and read around a
   *  match (./search.ts). */
  search: "desk.search",
  /** A DM has threads: a conversation of its own on a message, listed by the
   *  hub, a reply in one optionally also sent to the DM (./thread.ts). */
  dmThreads: "desk.dm_threads",
  /** A DM's threads list a page at a time, each with its name, newest
   *  reply, mark, where it lives and what's unread in it (../threads/list.ts),
   *  and the link says when one changes (`threads_changed`). */
  threads: "desk.threads",
  /** Every thread of yours with every agent on the hub, and the messages
   *  they hang on, are searched at once, grouped by thread
   *  (../threads/search.ts). */
  threadsSearch: "desk.threads_search",
  /** Each thread of a conversing boss's DM is a conversation of its own,
   *  with its own turns, and the boss keeps work channels, listed by the
   *  hub (./channels.ts). */
  workChannels: "boss.work_channels",
  /** A stopped work channel can be let run again on its own. */
  channelResume: "boss.channel_resume",
  /** A reply in a thread of a boss's DM goes to the helper on its row, a
   *  helper's answers are rows of the DM replying to the message it is on,
   *  and a helper stops and resumes on its own routes (./channels.ts). */
  threadsAreHelpers: "boss.threads_are_helpers",
  /** The hub lists the work channels it retired, read-only, when asked
   *  (`/channels?retired=1`), each by its work's title with what's unread
   *  in it (./channels.ts). */
  retiredChannels: "boss.retired_channels",
  /** The hub link says when a boss's work channel or thread begins a turn
   *  you didn't start there (`channels_changed`). */
  channelsPushed: "desk.channels",
  /** A message in the DM may start the thread on itself (`starts_thread`):
   *  the hub keeps it in the DM, as the thread's parent, and the agent
   *  answers it in the thread from the first reply (./threadReplies.ts). */
  threadStarts: "desk.thread_starts",
  /** A room turn may name the room's members (`members`), which the hub
   *  tells the agent in its own words. A hub without it is told them as a
   *  line of the room's, from Desk. */
  roster: "desk.roster",
  /** Routed approvals are asked a batch to a card, read live and decided
   *  together; what needs you shows each batch as one need, its ask the action
   *  in words. */
  approvalBatches: "desk.approval_batches",
  /** A quick reply to what was said aloud while the agent works is said
   *  at once, and its answer after it only for what it adds. */
  quickVoice: "desk_quick_voice",
  /** It keeps the theme Desk is drawn in, for the person's phones
   *  (../theme/handOver.ts). */
  appearance: "desk.appearance",
} as const;

export type DeliveryKind =
  | "reminder"
  | "job"
  | "workflow"
  | "check_in"
  | "approval"
  | "file"
  | "resumed"
  | "notice"
  /** What a boss asks of you: a session's question, or its own. */
  | "question"
  | "plan"
  /** A boss's update on its crew. */
  | "update"
  /** A boss's catch-up on your return. */
  | "away"
  /** What one of your monitors saw, in its agent's DM. */
  | "monitor"
  /** An agent's quick reply to what you wrote while it works: its turn
   *  carries on and still takes your words in. */
  | "quick_reply"
  /** What an agent's `notify` pops up for you, now (`DeskMark.notification`). */
  | "notification"
  | "other";

export type DeskPlace =
  | { kind: "dm"; thread?: string }
  | { kind: "room"; room: string; name: string; thread?: string }
  | { kind: "call" }
  | { kind: "legacy_room"; slug: string };

/** A batch of routed approvals as one card asks it: the batch, since when
 *  the card stands, and the card's own message. */
export interface DeskBatch {
  id: string;
  since: string;
  card: string;
}

export type DeskSpeaker = { kind: "person" } | { kind: "agent"; name: string };

export interface DeskLine {
  from: string;
  text: string;
}

/** One turn as Desk sends it. */
export interface DeskTurn {
  place: DeskPlace;
  speaker: DeskSpeaker;
  hop: number;
  context: DeskLine[];
  /** The room message it answers. */
  message?: string;
  /** Its answer is heard. Kept in step with `voice` for hubs that predate it. */
  spoken: boolean;
  /** Said rather than typed: how the answer comes back, and the voice that
   *  reads it when it's heard. The hub turns this into how the agent talks. */
  voice?: DeskVoice;
  /** Who is in the room, for a hub that takes them (`desk.roster`). */
  members?: DeskMember[];
  /** In a DM, on a hub with `desk.edit`: this replaces your latest message,
   *  `replaces` (the id the hub keeps it under). */
  edit?: { replaces: string };
  /** In a DM thread, on a hub with `desk.thread_starts`: this message starts
   *  the thread on itself, `message` being the thread's parent. */
  starts_thread?: boolean;
}

/** A room's member, as a room turn names them. */
export interface DeskMember {
  name: string;
  /** The workspace it is on, by the name Desk shows. */
  hub: string;
  /** The room's lead: who answers what names no one. */
  lead: boolean;
  /** Asked the same message, answering alongside: its answer to it isn't
   *  there to read yet. */
  asked?: boolean;
}

/** How a spoken turn is answered: aloud, in `speech` (the voice Desk will
 *  read it in, so the agent can use what that voice performs), or in
 *  writing (dictation). */
export interface DeskVoice {
  reply: "spoken" | "written";
  speech?: { provider: string; model?: string };
}

/** How much a row of a boss's conversation beside its words to you
 *  matters: something went wrong, waits on you, or it acted; or sessions
 *  doing their work. */
export type Weight = "important" | "routine";

/** What a saved message is in a Desk conversation, beyond its text. */
export interface DeskMark {
  room?: string;
  thread?: string;
  speaker?: DeskSpeaker;
  delivery?: DeliveryKind;
  request_id?: string;
  /** The batch of routed approvals the message asks. */
  batch?: DeskBatch;
  /** The talk between agents the message stands for. */
  talk?: string;
  /** The room message the turn was asked with, which this answers. */
  in_reply_to?: string;
  /** The tools the turn ran. */
  steps?: Step[];
  /** What the turn asked with `in_reply_to` failed with, said instead of an
   *  answer. */
  failed?: boolean;
  /** A newer version of the message, which replaced it. */
  edited?: boolean;
  /** An answer to a message the person deleted since. */
  answered_deleted?: boolean;
  /** Your message in the DM that started the thread on itself: its answer
   *  is in the thread. */
  starts_thread?: boolean;
  /** What a boss that runs its DM as one conversation was given as a
   *  notice: your message, or a notice of its own (`notice`). */
  noticed?: boolean;
  /** A boss's working note in its conversation, said between what it tells
   *  you: shown muted, never for you. */
  note?: boolean;
  /** A boss's own words to you in its conversation (`crew.tell_person`):
   *  a message for you, which notifies. */
  told?: boolean;
  /** What kind of report a boss's own words to you are, as your update
   *  settings weighed them (`problem`, `finished`, `progress`, `routine`,
   *  `stopped`, `needs_you`, `decision`, `roundup`): none on its answer to
   *  your words, and from a hub that doesn't weigh them. */
  said?: string;
  /** Whether a boss's word to you notifies, as your update settings
   *  weighed it: unsaid by a hub that doesn't weigh them. */
  notify?: boolean;
  /** The kind of notice a boss's conversation was given (`turn_end`,
   *  `watch_end`, …), with `noticed`: one row of its DM, its whole text. */
  notice?: string;
  /** How much a boss's working note or notice row matters: under your
   *  `working_notes = important` a routine one is hidden. Never on its
   *  words to you, its cards or yours; unsaid by an older hub. */
  weight?: Weight;
  /** A boss's reaction, an emoji, on your message of this id
   *  (`crew.react`): shown on it, never as a message, and never notifies. */
  reacts_to?: string;
  /** The turn of a boss's conversation that said it: its words to you
   *  (`told`) and its working note (`note`) share it. */
  turn?: string;
  /** The reminder or job whose firing it is, and how it rings. */
  alarm?: DeskAlarm;
  /** What an agent's `notify` pops up, as it sent it. */
  notification?: DeskNotification;
  /** A row of a boss's main DM pointing to what one of its work channels
   *  said or asks, standing for `updates` of them. */
  pointer?: ChannelPointer;
  /** Your words in a boss's main DM, moved to the work channel of this
   *  conversation: the row is now a line pointing there. */
  moved?: string;
  /** The Slack draft an agent asked to post, whose card this row carries. */
  draft?: string;
}

/** Where a row of a boss's main DM points: the work channel's
 *  conversation, how many of its updates the row stands for, and the
 *  needs-you card its latest asked on, whose buttons it carries. */
export interface ChannelPointer {
  conversation: string;
  updates: number;
  itemId?: string;
}

/** Where a notification's Open goes: an `https` or `http` address, a Desk
 *  session, or a Desk room. */
export type NoticeOpen = { url: string } | { session: string } | { room: string };

/** How much a notification matters: an important one looks it. */
export type Importance = "normal" | "important";

/** A notification an agent sent you with `notify`: its row in its hub's
 *  ledger, what it says, and where Open goes (its conversation when
 *  unsaid). */
export interface DeskNotification {
  id: string;
  title: string;
  body?: string;
  open?: NoticeOpen;
  importance?: Importance;
  /** The item of your Needs you list it pops up, and what kind it is. */
  needs?: string;
  needs_kind?: string;
}

/** What a live turn is doing, as a snapshot says. */
export type TurnPhase = "thinking" | "writing" | "working" | "tidying" | "waiting";

/** What a live turn has done and is doing, as its card shows it. Every time
 *  is an age in milliseconds when the hub sent it. */
export interface TurnProgress {
  steps: TurnStep[];
  earlier: number;
  earlier_ms: number;
  session?: SessionFeed;
  plan?: PlanItem[];
  resumes_in_ms?: number;
  usage?: TurnUsage;
  /** What's left today of the tightest daily dollar budget it counts
   *  against, where one applies. */
  budget_left_usd?: number;
  /** Since the turn, or the session it drives, last did anything. */
  quiet_ms: number;
}

/** One of the agent's tool calls. */
export interface TurnStep {
  tool: string;
  detail?: string;
  age_ms: number;
  took_ms?: number;
  ok?: boolean;
}

/** What the coding session the running step drives did lately. */
export interface SessionFeed {
  actions: SessionAction[];
  total: number;
  quiet_ms: number;
}

/** One thing a coding session did: "Edited src/app.ts (+12 −3)". */
export interface SessionAction {
  text: string;
  age_ms: number;
  took_ms?: number;
  ok?: boolean;
}

export interface PlanItem {
  label: string;
  state: "todo" | "active" | "done";
  took_ms?: number;
}

export interface TurnUsage {
  input_tokens: number;
  output_tokens: number;
  /** None when a plan paid for any of it. */
  cost_usd?: number;
}

/** A file in a conversation, as the hub describes it. Its bytes are on the
 *  hub, in the store of the agent whose conversation it is in, or of the
 *  `hub` and `agent` a room message's file names. */
export interface Attachment {
  artifact_id: string;
  media_type: string;
  filename: string;
  size: number;
  width?: number;
  height?: number;
  /** Seconds, for audio and video. */
  duration?: number;
  /** A small picture of it (a PDF's first page), on the same hub. */
  thumbnail_url?: string | null;
  hub?: string;
  agent?: string;
}

/** A file on a live `image` frame. */
export interface FrameAttachment {
  filename: string;
  mime_type: string;
  artifact_id?: string;
  size?: number;
  width?: number;
  height?: number;
  duration?: number;
}

/** What a call on this computer would do, as the hub resolved it: the card
 *  shows these, never the agent's own summary. */
export interface ComputerFacts {
  /** read | write | delete | exec | session | connector | unknown */
  effect: string;
  /** Real paths, as you read them (`~/…`). */
  paths?: string[];
  command?: string;
  cwd?: string;
  connector?: string;
  /** Why it asks: "Outside its folder", "Can't be undone", … */
  why: string;
}

/** The buttons a permission prompt offers. A hub before Desk's grants sends
 *  only the first four, and its card offers Allow once and Deny. */
export interface PromptOptions {
  allow_once: boolean;
  deny_once: boolean;
  allow_always: boolean;
  deny_always: boolean;
  /** "Allow for this session" (a call on this computer). */
  allow_session?: boolean;
  /** "Always allow in …": the folder as you read it, or the connector. */
  allow_in_folder?: string | null;
  /** Set when that answer lets the agent do a kind of action on its own
   *  there: `allow_in_folder` is then the folder, host or site. */
  allow_scope?: OnItsOwnKind | null;
  /** On a call on this computer: what it would do. */
  facts?: ComputerFacts | null;
}

export type PermissionChoice = "allow_once" | "deny_once" | "allow_always" | "deny_always" | "allow_session" | "allow_in_folder";

/** What a boss's turn that has said nothing for a while is doing, as its
 *  hub says: running a tool, its model at work, or nothing heard of it. */
export type TurnDoing = { kind: "tool"; tool: string; since: string } | { kind: "thinking"; since: string } | { kind: "quiet"; since: string };

/** What the hub's `/ws` and hub link send (the subset Desk renders). */
export interface ServerMessage {
  type: string;
  content?: string;
  error?: string;
  session_id?: string;
  desk?: DeskExtras;
  /** A `user_message`'s id, as the DM's history gives it; on a Desk
   *  connection, the id a turn's answer is saved under. */
  id?: string;
  /** Who said a `user_message`. */
  author?: Author;
  speakable?: boolean;
  /** On `connected` and `hello`: what the hub offers. */
  features?: string[];
  /** The client's own id for the turn a frame belongs to. */
  turn_ref?: string;
  /** On a spoken turn's `stream_delta` and `message`: what to say for this
   *  frame, where that differs from `content`. */
  speech?: string;
  /** On `turn_snapshot`; `since` on `turn_alive` too. */
  status?: TurnPhase;
  since?: string;
  text?: string;
  /** On a boss's own turn's `turn_alive`: the thread of the DM it answers
   *  you in. */
  thread?: string;
  /** On a boss's own turn's `turn_alive`, once it has said nothing for a
   *  while: what it is doing, and since when. */
  doing?: TurnDoing;
  /** On `image`. */
  attachments?: FrameAttachment[];
  /** On `permission_prompt`. */
  request_id?: string;
  tool_name?: string;
  prompt_options?: PromptOptions;
  /** On the hub link's `desk_delivered`. */
  agent_id?: string;
  channel?: string;
  message_id?: string;
  kind?: DeliveryKind;
  place?: DeskPlace;
  spoken?: boolean;
  /** On `turn_end`: the turn was a command the hub answered itself, and
   *  neither its message nor its answer is kept. */
  command?: boolean;
  /** On `turn_progress`, and a `turn_snapshot` from a hub that sends them. */
  progress?: TurnProgress;
}
