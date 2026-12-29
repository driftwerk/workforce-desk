import { authorOf, LOCAL_ID } from "./history";
import {
  FEATURES,
  type Attachment,
  type ChatMessage,
  type DeskTurn,
  type FrameAttachment,
  type HubAccount,
  type PermissionChoice,
  type PromptOptions,
  type ServerMessage,
  type ToolCall,
  type TurnPhase,
  type TurnDoing,
  type TurnProgress,
} from "./types";
import { pairedHub } from "../hub/net";
import { backoff, detach, keepAlive, OPEN } from "../hub/socket";
import type { DeskSocket } from "../hub/transport";
import { clip } from "../ui/graphemes";
import { sameCall } from "./toolLine";
import { isWorkingNote } from "./notes";

/** What a turn is doing: sending, waiting on the model, writing, running a
 *  tool, tidying its context, or held by a rate limit or a model switch. */
export type Phase = "sending" | TurnPhase;

/** A turn in progress: from the moment you send until the answer is in. */
export interface Working {
  since: number;
  phase: Phase;
  /** What the agent is doing right now, in plain words. */
  step: string;
  /** When it started doing it. */
  at: number;
  /** Seconds it is waiting, for a rate limit. */
  wait?: number;
}

/** A turn of a Desk connection, by the ref Desk gave it: what it has said so
 *  far and what it is doing, until the hub says it ended. `stalled` while
 *  the socket is down, until a snapshot says it is still going. */
export interface Turn {
  ref: string;
  /** The id its answer is saved under, once the hub says. */
  replyId: string | null;
  text: string;
  working: Working | null;
  tools: ToolCall[];
  attachments: Attachment[];
  state: "live" | "stalled" | "ended" | "failed";
  error?: string;
  /** The hub has sent a frame of it: it is a turn of its own, not one
   *  taken into a live turn. */
  acked: boolean;
  /** When its last frame came. */
  heardAt?: number;
  /** The client id of the message it was asked with. */
  clientId?: string;
  /** When it started. */
  since?: number;
  /** Its card as the hub last sent it, and when that came. */
  progress?: HeardProgress;
}

/** A turn's card, and when it came: its ages count on from then. */
export interface HeardProgress {
  card: TurnProgress;
  at: number;
}

/** What a finished turn came to, beside its answer. */
export interface TurnDone {
  ms: number;
  steps: number;
  tokens?: number;
  cost?: number;
}

/** A tool call waiting for you to allow or deny it. */
export interface Prompt {
  requestId: string;
  /** What it would do, in the hub's words. */
  content: string;
  tool: string;
  options: PromptOptions;
  /** The turn asking, on a Desk connection. */
  turnRef: string | null;
}

export interface ConversationState {
  connected: boolean;
  sessionId: string | null;
  /** What the hub offers this connection; null until it says. */
  features: ReadonlySet<string> | null;
  messages: ChatMessage[];
  typing: boolean;
  streaming: boolean;
  working: Working | null;
  /** A turn the person didn't start (a schedule's, or one the overseer
   *  asked for on a hub that doesn't send it live) is running; its prompt
   *  isn't sent live, only kept. */
  unprompted: boolean;
  /** When that turn was last heard of, while it runs between its answers. */
  heardAt?: number;
  /** A boss's DM, whose own turns the hub ends with a `turn_end` of no
   *  ref: such a turn runs until it does, or a grace after its last frame. */
  endsOwn?: boolean;
  /** The hub says on a beat that its turn nothing you sent started still
   *  runs (`turn_alive`): it works until it ends, between its answers too. */
  beats?: boolean;
  /** When that turn began, as Desk heard it: its answer is among what came
   *  since. */
  ownSince?: number;
  /** The thread of the DM a boss's own turn answers you in, as its last
   *  beat said: it shows working there, not in the DM. */
  ownThread?: string;
  /** What a boss's own turn that has said nothing for a while is doing, as
   *  its last beat said: since when, on this computer's clock. */
  ownDoing?: OwnDoing;
  /** The id a boss's own turn that ended last kept its closing words under. */
  closedWith?: string;
  /** When a boss's own turn last ended, as Desk heard it, and the row it
   *  ended on: what it ran is done with, and a later call is another's. */
  ownEnded?: { at: number; last?: string };
  /** The turns Desk asked for, by ref, on a hub that streams them. */
  turns: Record<string, Turn>;
  prompts: Prompt[];
  /** Messages the hub has taken into a live turn instead of starting one. */
  absorbed: number;
  /** The ids of live messages given up for the hub's kept copy: a frame
   *  that comes for one later is for what the kept copy already shows. */
  settled?: ReadonlySet<string>;
  /** The turns the hub took into a running turn, by ref: they got there. */
  taken?: readonly string[];
  /** What each finished turn with a card came to, by the id its answer is
   *  kept under. */
  done?: Readonly<Record<string, TurnDone>>;
  /** How many times the hub said this socket missed frames and kept it. */
  resyncs?: number;
  /** How many messages the hub pushed outside any turn: each comes with
   *  its text only, its cards in the hub's kept copy. */
  pushed?: number;
}

export const emptyConversation = (): ConversationState => ({
  connected: false,
  sessionId: null,
  features: null,
  messages: [],
  typing: false,
  streaming: false,
  working: null,
  unprompted: false,
  turns: {},
  prompts: [],
  absorbed: 0,
});

/** `memory.recall: token refresh` → `memory.recall — token refresh`. */
export const toolStep = (raw: string): string => {
  const [name, ...rest] = raw.split(": ");
  const detail = rest.join(": ").trim();
  return detail ? `${name} — ${clip(detail, 80)}` : (name ?? raw);
};

const STEPS: Record<TurnPhase, string> = {
  thinking: "Thinking",
  writing: "Writing",
  working: "Working",
  tidying: "Tidying its context",
  waiting: "Waiting",
};

/** `pacing under provider rate limit, ~30s wait` / `rate-limited, retry #2 in 30s` → 30. */
const waitOf = (line: string): number | undefined => {
  const s = /(\d+)s\b/.exec(line)?.[1];
  return s === undefined ? undefined : Number(s);
};

/** `gpt-x is slow to answer, trying again` → `gpt-x`. */
const slowModel = (line: string): string => line.split(" is slow")[0]?.trim() || "the model";

/** `gpt-x produced nothing for 45s — switching model` → `gpt-x`. */
const silentModel = (line: string): string => line.split(" produced nothing")[0]?.trim() || "the model";

/** What `msg` says the turn is doing now, if it says. */
const doing = (msg: ServerMessage): Pick<Working, "phase" | "step" | "wait"> | null => {
  switch (msg.type) {
    case "typing":
      return { phase: "thinking", step: STEPS.thinking };
    case "tool_start":
      return { phase: "working", step: toolStep(msg.content ?? "tool") };
    case "tool_end":
    case "compact_end":
      return { phase: "thinking", step: STEPS.thinking };
    case "compact_start":
      return { phase: "tidying", step: STEPS.tidying };
    case "stream_start":
      return { phase: "writing", step: STEPS.writing };
    case "rate_limited":
      return { phase: "waiting", step: "Retrying (rate limited)", wait: waitOf(msg.content ?? "") };
    case "slow_model_failover":
      return { phase: "waiting", step: `Switching model (${silentModel(msg.content ?? "")} was silent)` };
    case "slow_model_retry":
      return { phase: "waiting", step: `Trying again (${slowModel(msg.content ?? "")} is slow to answer)` };
    default:
      return null;
  }
};

/** `w` moved on to `next`, timed from now unless it is still doing the same. */
const moved = (w: Working | null, next: Pick<Working, "phase" | "step" | "wait">, now: number): Working =>
  w && w.step === next.step && w.phase === next.phase
    ? { ...w, wait: next.wait }
    : { since: w?.since ?? now, at: now, ...next };

/** What a turn the hub says still runs is doing, while nothing says more. */
const stillWorking = (w: Working | null, msg: ServerMessage, now: number): Working => {
  if (w) return w;
  const since = Date.parse(msg.since ?? "");
  return { since: Number.isNaN(since) ? now : since, at: now, phase: "thinking", step: STEPS.thinking };
};

/** What a turn that has said nothing for a while is doing, its start on
 *  this computer's clock. */
export type OwnDoing = { kind: "tool"; tool: string; since: number } | { kind: "thinking" | "quiet"; since: number };

/** `d`, as a beat said it at `now`: none when it says nothing, or nothing
 *  Desk knows. */
const doingOf = (d: TurnDoing | undefined, now: number): OwnDoing | undefined => {
  if (!d) return undefined;
  const at = Date.parse(d.since);
  const since = Number.isNaN(at) ? now : Math.min(at, now);
  if (d.kind === "tool") return typeof d.tool === "string" ? { kind: "tool", tool: d.tool, since } : undefined;
  return d.kind === "thinking" || d.kind === "quiet" ? { kind: d.kind, since } : undefined;
};

/** A snapshot's view of what the turn is doing, since `since`. */
const snapshotWorking = (msg: ServerMessage, now: number): Working => {
  const since = Date.parse(msg.since ?? "");
  const start = Number.isNaN(since) ? now : since;
  const phase = msg.status ?? "thinking";
  return { since: start, at: start, phase, step: STEPS[phase] };
};

const elapsed = (s: number): string => (s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`);

/** How long before a step's time is worth showing. */
const SHOW_TIMER_AFTER_S = 3;

/** The status line of `w` at `now`: "Thinking · 12s", a tool's line, a
 *  rate limit's countdown. */
export const statusOf = (w: Working, now: number): string => {
  const secs = Math.max(0, Math.floor((now - w.at) / 1000));
  if (w.wait !== undefined) return `${w.step} · ${Math.max(0, w.wait - secs)}s`;
  const timed = w.phase === "thinking" || w.phase === "working" || w.phase === "sending";
  return timed && secs >= SHOW_TIMER_AFTER_S ? `${w.step} · ${elapsed(secs)}` : w.step;
};

let counter = 0;
const nextId = () => `${LOCAL_ID}${Date.now()}-${++counter}`;

const message = (role: ChatMessage["role"], content: string, status: ChatMessage["status"] = "complete"): ChatMessage => ({
  id: nextId(),
  role,
  content,
  at: new Date().toISOString(),
  status,
  tools: [],
});

/** A live frame's file as a conversation's message carries it. */
export const fromFrame = (a: FrameAttachment): Attachment | null =>
  a.artifact_id
    ? {
        artifact_id: a.artifact_id,
        media_type: a.mime_type,
        filename: a.filename,
        size: a.size ?? 0,
        ...(a.width !== undefined ? { width: a.width } : {}),
        ...(a.height !== undefined ? { height: a.height } : {}),
        ...(a.duration !== undefined ? { duration: a.duration } : {}),
      }
    : null;

const framed = (msg: ServerMessage): Attachment[] => (msg.attachments ?? []).flatMap((a) => fromFrame(a) ?? []);

/** `files` added to `have`, each once. */
const withFiles = (have: Attachment[] | undefined, files: Attachment[]): Attachment[] => [
  ...(have ?? []),
  ...files.filter((f) => !have?.some((h) => h.artifact_id === f.artifact_id)),
];

const closed = (m: ChatMessage): ChatMessage => (m.status === "streaming" ? { ...m, status: "complete" } : m);

const closeStreaming = (msgs: ChatMessage[]): ChatMessage[] => msgs.map(closed);

/** `m` with no call of it still running, each ended at `end` of it: its
 *  turn is over, the end frame lost to a stop or a fault. */
const callsOver = (m: ChatMessage, end: (t: ToolCall) => number): ChatMessage =>
  m.tools.some((t) => !t.done) ? { ...m, tools: m.tools.map((t) => (t.done ? t : { ...t, done: true, endedAt: end(t) })) } : m;

/** `tools` once the first still running ends at `now`. */
const firstEnded = (tools: ToolCall[], now: number): ToolCall[] => {
  const i = tools.findIndex((t) => !t.done);
  return i < 0 ? tools : tools.map((t, j) => (j === i ? { ...t, done: true, endedAt: now } : t));
};

/** `msgs` once their turn is over at `now`: none still being said, and no
 *  call of theirs still running. */
const turnOver = (msgs: ChatMessage[], now: number): ChatMessage[] => closeStreaming(msgs).map((m) => callsOver(m, () => now));

/** `msgs` once a call ends at `now`: the first still running on the last
 *  answer that has one. */
const callEnded = (msgs: ChatMessage[], now: number): ChatMessage[] => {
  const on = msgs.findLastIndex((m) => m.role === "assistant" && m.tools.some((t) => !t.done));
  return msgs.map((m, n) => (n === on ? { ...m, tools: firstEnded(m.tools, now) } : m));
};

/** `s` once a boss's own turn is heard of no more at `now`, its end lost
 *  with the socket that carried it, or lapsed: its calls end where they
 *  began, so none looks newer than what comes after, and its next call
 *  starts a note. */
const ownLost = (s: ConversationState, now: number): ConversationState =>
  s.endsOwn
    ? { ...s, messages: s.messages.map((m) => callsOver(m, (t) => t.startedAt ?? now)), ownEnded: { at: now, last: s.messages.at(-1)?.id } }
    : s;

/** `s` once its turn is over at `now` with no end heard: one nothing you
 *  sent started went quiet between its answers, or you stopped a turn. */
export const ownOver = (s: ConversationState, now: number): ConversationState => ({
  ...ownLost(s, now),
  unprompted: false,
  heardAt: undefined,
  working: null,
  beats: undefined,
  ownSince: undefined,
  ownThread: undefined,
  ownDoing: undefined,
});

/** `msgs` once a turn ends with `msg` at `now`: none of the turn that
 *  ended still being said, nor a call of it still running. One naming no
 *  turn ends the agent's own. One naming a send of yours that was refused,
 *  or handed to a boss whose own turn runs on, ends nothing of a boss's
 *  own; elsewhere it ends whatever is still being said, as it always has. */
const endedBy = (s: ConversationState, msg: ServerMessage, now: number): ChatMessage[] => {
  if (!msg.turn_ref) return turnOver(s.messages, now);
  const asked = s.turns[msg.turn_ref]?.clientId;
  const theirs = (m: ChatMessage) => m.turnRef === msg.turn_ref || (!!asked && m.replyTo === asked);
  return s.messages.map((m) => (theirs(m) ? callsOver(closed(m), () => now) : s.endsOwn && m.note ? m : closed(m)));
};

/** Where a call that starts in `s` goes: in a boss's DM, the live working
 *  note of its own turn, begun since the last ended (never a row the hub
 *  keeps, nor one a page it reads would take its place); elsewhere, the
 *  answer said last. -1: a new note. */
const callsOn = (s: ConversationState): number => {
  if (!s.endsOwn) return s.messages.at(-1)?.role === "assistant" ? s.messages.length - 1 : -1;
  return s.messages.findLastIndex((m) => ownNow(s, m));
};

/** Whether `m` was begun since a boss's own turn last ended, or was lost. */
export const sinceOwnEnd = (s: ConversationState, m: ChatMessage): boolean =>
  m.id !== s.ownEnded?.last && Date.parse(m.at) >= (s.ownEnded?.at ?? -Infinity);

/** Whether `m` is a boss's live working note of the turn it runs now. */
const ownNow = (s: ConversationState, m: ChatMessage): boolean =>
  m.role === "assistant" && !!m.note && m.id.startsWith(LOCAL_ID) && sinceOwnEnd(s, m);

/** A boss's live working notes of the turn it runs now in `s`. */
export const ownNotes = (s: ConversationState): ChatMessage[] => (s.endsOwn ? s.messages.filter((m) => ownNow(s, m)) : []);

const updateLast = (msgs: ChatMessage[], f: (m: ChatMessage) => ChatMessage): ChatMessage[] => {
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i]!;
    if (m.role === "assistant") return [...msgs.slice(0, i), f(m), ...msgs.slice(i + 1)];
  }
  return msgs;
};

const update = (msgs: ChatMessage[], id: string, f: (m: ChatMessage) => ChatMessage): ChatMessage[] =>
  msgs.map((m) => (m.id === id ? f(m) : m));

/** Whether the hub streams this connection's turns by ref and id. */
const streams = (s: ConversationState): boolean => !!s.features?.has(FEATURES.stream);

/** Folds one server message into the conversation. Pure, so it is tested
 *  without a socket. */
export const reduce = (s: ConversationState, msg: ServerMessage): ConversationState => {
  // A follow-up the hub took into the running turn got there, though its
  // own turn says nothing more (rooms and voice count it as absorbed, never
  // heard). An older hub doesn't say whose; it is the oldest unheard.
  if (msg.type === "injected") {
    const taken = s.taken ?? [];
    const ref = msg.turn_ref ?? Object.values(s.turns).find((t) => t.state === "live" && !t.acked && !taken.includes(t.ref))?.ref;
    const { turn_ref: _named, ...frame } = msg;
    const folded = fold(s, frame, Date.now());
    const clientId = ref ? s.turns[ref]?.clientId : undefined;
    return ref
      ? { ...folded, taken: [...taken, ref].slice(-SETTLED_KEPT), messages: heard(folded.messages, clientId, frame) }
      : folded;
  }
  // A late frame of an answer the hub's kept copy already shows: what it
  // would write is there, and an answer made of it would show it twice.
  if (msg.id && s.settled?.has(msg.id) && INTO_ANSWER.has(msg.type)) return s;
  const now = Date.now();
  const folded = fold(s, msg, now);
  const clientId = msg.turn_ref ? s.turns[msg.turn_ref]?.clientId : undefined;
  const next = {
    ...folded,
    messages: msg.turn_ref
      ? heard(ofTurn(asked(s.messages, folded.messages, clientId), msg.turn_ref, msg, clientId), clientId, msg)
      : s.endsOwn && streams(s) && OWN_NOTES.has(msg.type)
        ? noted(s.messages, folded.messages)
        : folded.messages,
    turns: msg.turn_ref ? foldTurn(folded.turns, msg.turn_ref, msg, now) : folded.turns,
    prompts: foldPrompts(folded.prompts, msg),
    ...doneWith(folded, msg, now),
  };
  // A turn that starts while nothing was sent isn't the person's, and its
  // prompt is only kept, unless the hub sends it on live. A boss's own runs
  // on between its answers until it ends.
  const between = !!s.endsOwn && streams(s) && !msg.turn_ref && s.unprompted && !OWN_TURN_ENDS.has(msg.type);
  // What you sent it meanwhile is given to it, and that message's own turn
  // ends at once: its turn works on.
  const given = !!s.endsOwn && s.unprompted && !!msg.turn_ref && msg.type === "turn_end";
  // One the hub says on a beat still runs works on between its answers.
  const working = given
    ? s.working
    : between && next.beats && !next.working && s.working
      ? moved(s.working, doing({ type: "typing" })!, now)
      : next.working;
  const unprompted = msg.type === USER_MESSAGE ? false : working ? (s.working ? s.unprompted : true) : between;
  const heardAt = unprompted ? now : undefined;
  const ended = !msg.turn_ref && OWN_TURN_ENDS.has(msg.type);
  const ownSince = ended ? undefined : (s.ownSince ?? (unprompted ? now : undefined));
  const beats = ended ? undefined : next.beats;
  const ownThread = ended ? undefined : next.ownThread;
  const ownDoing = ended ? undefined : next.ownDoing;
  const closedWith = s.endsOwn && ended ? (msg.type === "turn_end" ? msg.id : undefined) : next.closedWith;
  // Its closing words were said since it began, and since the last ended.
  const since = s.ownSince === undefined ? undefined : Math.max(s.ownSince, s.ownEnded?.at ?? -Infinity);
  const messages =
    s.endsOwn && ended && msg.type === "turn_end" && msg.id ? closedOwn(next.messages, msg.id, since, now) : next.messages;
  const ownEnded = s.endsOwn && ended ? { at: now, last: messages.at(-1)?.id } : next.ownEnded;
  const same =
    next.unprompted === unprompted &&
    next.heardAt === heardAt &&
    next.working === working &&
    next.messages === messages &&
    next.ownSince === ownSince &&
    next.ownEnded === ownEnded &&
    next.beats === beats &&
    next.ownThread === ownThread &&
    next.ownDoing === ownDoing &&
    next.closedWith === closedWith;
  return same ? next : { ...next, working, unprompted, heardAt, ownSince, ownEnded, beats, ownThread, ownDoing, closedWith, messages };
};

/** The frames of a boss's own turn that start what it says live: a working
 *  note, as the hub keeps it, until the hub tells it you. */
const OWN_NOTES: ReadonlySet<string> = new Set(["stream_start", "turn_snapshot", "tool_start"]);

/** `after`'s messages with the ones new since `before` passed through `f`. */
const withNew = (before: ChatMessage[], after: ChatMessage[], f: (m: ChatMessage) => ChatMessage): ChatMessage[] => {
  if (after === before) return after;
  const had = new Set(before.map((m) => m.id));
  return after.map((m) => (had.has(m.id) ? m : f(m)));
};

/** `m`, told you: no working note. */
const unnoted = ({ note: _note, ...m }: ChatMessage): ChatMessage => m;

/** `after`'s messages with the answers new since `before` marked as working
 *  notes. */
const noted = (before: ChatMessage[], after: ChatMessage[]): ChatMessage[] =>
  withNew(before, after, (m) => (m.role === "assistant" ? { ...m, note: true } : m));

/** `messages` once a boss's own turn begun at `since` ended, its closing
 *  words kept as `id`: the live working note of that turn that said them is
 *  that one, last, as of its end. */
const closedOwn = (messages: ChatMessage[], id: string, since: number | undefined, now: number): ChatMessage[] => {
  if (since === undefined || messages.some((m) => m.id === id)) return messages;
  const i = messages.findLastIndex(
    (m) => !!m.note && m.id.startsWith(LOCAL_ID) && m.content.trim() !== "" && Date.parse(m.at) >= since,
  );
  const m = messages[i];
  if (!m) return messages;
  return [...messages.slice(0, i), ...messages.slice(i + 1), { ...m, id, at: new Date(now).toISOString(), status: "complete" }];
};

/** The frames that end a turn nothing you sent started. */
const OWN_TURN_ENDS: ReadonlySet<string> = new Set(["turn_end", "error"]);

/** `after`'s messages with the ones a turn's frame made (an answer, a
 *  tool's bubble, an error) said to be in reply to the message the turn was
 *  asked with, `clientId`: what the hub keeps of the turn names it, and
 *  they give way to that. */
const asked = (before: ChatMessage[], after: ChatMessage[], clientId: string | undefined): ChatMessage[] =>
  clientId ? withNew(before, after, (m) => (m.role !== "user" && !m.replyTo ? { ...m, replyTo: clientId } : m)) : after;

/** `messages` with the message asked as `clientId` marked as the hub's
 *  latest frame of its turn says: refused as busy, it didn't get there;
 *  any other frame of it means it did, however late. */
const heard = (messages: ChatMessage[], clientId: string | undefined, msg: ServerMessage): ChatMessage[] => {
  if (!clientId) return messages;
  const refused = msg.type === "error" && (msg.error ?? msg.content) === BUSY;
  const i = messages.findIndex((m) => m.role === "user" && m.clientId === clientId);
  const m = messages[i];
  if (!m || !!m.undelivered === refused) return messages;
  const { undelivered: _was, ...rest } = m;
  return [...messages.slice(0, i), refused ? { ...m, undelivered: true } : rest, ...messages.slice(i + 1)];
};

/** `s`'s finished turns with turn `msg` ends, when it had a card and its
 *  answer was kept. */
const doneWith = (s: ConversationState, msg: ServerMessage, now: number): Pick<ConversationState, "done"> => {
  const t = msg.type === "turn_end" && msg.turn_ref ? s.turns[msg.turn_ref] : undefined;
  const done = t && msg.id ? doneOf(t, now) : null;
  return done && msg.id ? { done: { ...s.done, [msg.id]: done } } : {};
};

/** The frames that write into an answer. */
const INTO_ANSWER: ReadonlySet<string> = new Set([
  "stream_start",
  "stream_delta",
  "stream_end",
  "stream_discard",
  "turn_snapshot",
  "message",
  "image",
  "tool_start",
  "tool_end",
]);

/** `messages` with the answer of turn `ref` known as its: the message a frame
 *  of it names by id says which turn it answers; and at the turn's end, the id
 *  it was kept under is the answer's, or, kept under none the hub said, it is
 *  known by its words. */
const ofTurn = (messages: ChatMessage[], ref: string, msg: ServerMessage, clientId?: string): ChatMessage[] => {
  // A command the hub answered itself: it and what it said are kept
  // nowhere, so they are settled here, as a command.
  if (msg.type === "turn_end" && msg.command)
    return messages.map((m) =>
      (m.role === "user" ? !!clientId && m.clientId === clientId : m.turnRef === ref || (!!clientId && m.replyTo === clientId))
        ? { ...m, command: true, unkept: true, ...(m.role === "user" ? {} : { byWords: false }) }
        : m,
    );
  if (msg.type !== "turn_end")
    return msg.id && messages.some((m) => m.id === msg.id && m.role === "assistant" && m.turnRef !== ref)
      ? update(messages, msg.id, (m) => ({ ...m, turnRef: ref }))
      : messages;
  const answers = messages.filter((m) => m.turnRef === ref && m.role === "assistant");
  if (answers.length === 0) return messages;
  const keptId = msg.id;
  if (keptId) {
    // Kept under an id other than the one it streamed with: it's that one.
    if (answers.length !== 1 || answers[0]!.id === keptId || messages.some((m) => m.id === keptId)) return messages;
    return update(messages, answers[0]!.id, (m) => ({ ...m, id: keptId }));
  }
  return messages.map((m) => (m.turnRef === ref && m.role === "assistant" && !m.byWords ? { ...m, byWords: true } : m));
};

/** The frame a message of the DM you didn't type here comes as: the
 *  overseer's nudge or task, or a suggestion of its you said yes to. */
export const USER_MESSAGE = "user_message";

/** What the hub refuses a turn with when one is running elsewhere in Desk. */
export const BUSY = "busy";

const foldPrompts = (prompts: Prompt[], msg: ServerMessage): Prompt[] => {
  if (msg.type === "permission_prompt" && msg.request_id && !prompts.some((p) => p.requestId === msg.request_id))
    return [
      ...prompts,
      {
        requestId: msg.request_id,
        content: msg.content ?? "",
        tool: msg.tool_name ?? "",
        options: msg.prompt_options ?? { allow_once: true, deny_once: true, allow_always: false, deny_always: false },
        turnRef: msg.turn_ref ?? null,
      },
    ];
  if ((msg.type === "turn_end" || msg.type === "error") && msg.turn_ref) return prompts.filter((p) => p.turnRef !== msg.turn_ref);
  return prompts;
};

/** `tools` once the tool `name` has started at `now`: one more, unless it
 *  is the hub's heartbeat saying again the one still running. */
const started = (tools: ToolCall[], name: string, now: number): ToolCall[] => {
  const last = tools.at(-1);
  if (last && !last.done && sameCall(last.name, name)) return tools;
  return [...tools, { name, done: false, startedAt: now }];
};

/** Turn `ref` from the moment it is sent, before the hub says a word of it. */
export const newTurn = (ref: string, now: number): Turn => ({
  ref,
  replyId: null,
  text: "",
  working: { since: now, at: now, phase: "sending", step: "Sending" },
  tools: [],
  attachments: [],
  state: "live",
  acked: false,
  heardAt: now,
  since: now,
});

/** What a frame says of its turn's card, if anything. */
const progressOf = (msg: ServerMessage, now: number): Pick<Turn, "progress"> =>
  msg.progress ? { progress: { card: msg.progress, at: now } } : {};

/** What turn `t`, ending at `now`, came to: its time, its steps and what it spent. */
export const doneOf = (t: Turn, now: number): TurnDone | null => {
  const card = t.progress?.card;
  if (!card) return null;
  const tokens = card.usage ? card.usage.input_tokens + card.usage.output_tokens : undefined;
  return {
    ms: Math.max(0, now - (t.since ?? now)),
    steps: card.earlier + card.steps.length,
    ...(tokens !== undefined ? { tokens } : {}),
    ...(card.usage?.cost_usd !== undefined ? { cost: card.usage.cost_usd } : {}),
  };
};

/** One frame of turn `ref` folded into its draft. */
export const foldTurn = (turns: Record<string, Turn>, ref: string, msg: ServerMessage, now: number): Record<string, Turn> => {
  const t = turns[ref] ?? newTurn(ref, now);
  const step = doing(msg);
  const working = step ? moved(t.working, step, now) : t.working;
  const next = ((): Turn => {
    switch (msg.type) {
      case "tool_start":
        return { ...t, working, tools: started(t.tools, msg.content ?? "tool", now) };
      case "tool_end":
        return { ...t, working, tools: firstEnded(t.tools, now) };
      case "stream_start":
        return { ...t, working };
      case "stream_delta":
        return { ...t, text: t.text + (msg.content ?? "") };
      case "stream_discard":
        return { ...t, text: "", working: moved(t.working, doing({ type: "typing" })!, now) };
      case "stream_end":
        return { ...t, working: null };
      case "message":
        return { ...t, text: msg.content ?? t.text, working: null };
      case "image":
        return { ...t, attachments: withFiles(t.attachments, framed(msg)) };
      case "turn_snapshot": {
        const working = snapshotWorking(msg, now);
        return { ...t, text: msg.text ?? "", working, state: "live", since: working.since, ...progressOf(msg, now) };
      }
      case "turn_progress":
        return { ...t, ...progressOf(msg, now) };
      case "turn_end":
        return { ...t, working: null, state: "ended" };
      case "error":
        return { ...t, working: null, state: "failed", error: msg.error ?? msg.content ?? "Something went wrong" };
      default:
        return step ? { ...t, working } : t;
    }
  })();
  // A turn's end says what it saved, null for nothing; every other frame
  // may name the message its answer is.
  return { ...turns, [ref]: { ...next, replyId: msg.type === "turn_end" ? (msg.id ?? null) : (msg.id ?? t.replyId), acked: true, heardAt: now } };
};

const step = (s: ConversationState, msg: ServerMessage, now: number): Working | null => {
  const next = doing(msg);
  return next ? moved(s.working, next, now) : s.working;
};

const fold = (s: ConversationState, msg: ServerMessage, now: number): ConversationState => {
  const sessionId = msg.session_id ?? s.sessionId;
  // On a hub that streams by ref, a frame of none is no turn's: a delivery
  // pushed to the conversation, which leaves a live turn as it is.
  const outOfBand = streams(s) && !msg.turn_ref;
  switch (msg.type) {
    case USER_MESSAGE: {
      const content = msg.content ?? "";
      // Its answer follows: the turn is under way.
      const working = s.working ?? { since: now, at: now, phase: "thinking", step: STEPS.thinking };
      if (!content.trim() || (msg.id && s.messages.some((m) => m.id === msg.id))) return { ...s, working };
      const author = authorOf(msg.author);
      const said: ChatMessage = {
        ...message("user", content),
        ...(msg.id ? { id: msg.id } : {}),
        ...(author ? { author } : {}),
        sentOn: true,
      };
      // Before an answer that started without it.
      const last = s.messages.at(-1);
      const messages =
        last?.role === "assistant" && last.status === "streaming"
          ? [...s.messages.slice(0, -1), said, last]
          : [...s.messages, said];
      return { ...s, working, messages };
    }
    case "connected":
      return { ...s, sessionId, features: new Set(msg.features ?? []) };
    case "resync":
      return resynced(s, now);
    case "injected":
      return { ...s, absorbed: s.absorbed + 1 };
    case "typing":
      return { ...s, typing: true, working: step(s, msg, now) };
    case "compact_start":
    case "compact_end":
    case "rate_limited":
    case "slow_model_failover":
    case "slow_model_retry":
      return { ...s, working: s.working && step(s, msg, now) };
    case "stream_start": {
      const last = s.messages.at(-1);
      if (msg.id && s.messages.some((m) => m.id === msg.id))
        return { ...s, sessionId, typing: false, streaming: true, working: step(s, msg, now) };
      // Tools ran ahead of the answer: it streams into that same message,
      // in a boss's DM only where its own turn ran them.
      const toolsOnly =
        last?.role === "assistant" && last.status === "streaming" && last.content === "" && (!s.endsOwn || !!msg.turn_ref || ownNow(s, last));
      const answer = { ...message("assistant", "", "streaming"), ...(msg.id ? { id: msg.id } : {}) };
      return {
        ...s,
        sessionId,
        typing: false,
        streaming: true,
        working: step(s, msg, now),
        messages: toolsOnly
          ? msg.id
            ? [...s.messages.slice(0, -1), { ...last, id: msg.id }]
            : s.messages
          : [...closeStreaming(s.messages), answer],
      };
    }
    case "stream_delta": {
      const last = s.messages.at(-1);
      if (!last || last.status !== "streaming") return s;
      const speech =
        msg.speech === undefined && last.speech === undefined
          ? {}
          : { speech: (last.speech ?? last.content) + (msg.speech ?? msg.content ?? "") };
      return { ...s, messages: [...s.messages.slice(0, -1), { ...last, content: last.content + (msg.content ?? ""), ...speech }] };
    }
    case "stream_discard":
      return { ...s, streaming: false, typing: true, messages: s.messages.filter((m) => m.status !== "streaming") };
    case "stream_end": {
      const messages = closeStreaming(s.messages);
      return { ...s, streaming: false, working: null, messages: msg.desk ? updateLast(messages, (m) => ({ ...m, desk: msg.desk })) : messages };
    }
    case "turn_snapshot": {
      const id = msg.id ?? nextId();
      const answer = { ...message("assistant", msg.text ?? "", "streaming"), id };
      return {
        ...s,
        sessionId,
        streaming: true,
        working: snapshotWorking(msg, now),
        messages: s.messages.some((m) => m.id === id)
          ? update(s.messages, id, (m) => ({ ...m, content: msg.text ?? "", status: "streaming" }))
          : [...s.messages, answer],
      };
    }
    case "turn_end":
      return { ...s, typing: false, streaming: false, working: null, messages: endedBy(s, msg, now) };
    case "turn_alive":
      return {
        ...s,
        beats: true,
        working: stillWorking(s.working, msg, now),
        ownThread: s.endsOwn ? msg.thread : undefined,
        ownDoing: doingOf(msg.doing, now),
      };
    case "image": {
      const files = framed(msg);
      if (!files.length) return s;
      const caption = msg.content ?? "";
      if (msg.id && s.messages.some((m) => m.id === msg.id))
        return { ...s, messages: update(s.messages, msg.id, (m) => ({ ...m, attachments: withFiles(m.attachments, files) })) };
      const last = s.messages.at(-1);
      // The turn's answer is under way (its tools ran): the files are its.
      if (msg.turn_ref && last?.role === "assistant" && last.status === "streaming")
        return {
          ...s,
          messages: [...s.messages.slice(0, -1), { ...last, id: msg.id ?? last.id, attachments: withFiles(last.attachments, files) }],
        };
      if (msg.id && msg.turn_ref) {
        // Before its turn's answer: the answer streams into it.
        const pending = { ...message("assistant", "", "streaming"), id: msg.id, attachments: files };
        return { ...s, messages: [...s.messages, pending] };
      }
      return { ...s, messages: [...s.messages, { ...message("assistant", caption), attachments: files }] };
    }
    case "message": {
      const content = msg.content ?? "";
      const desk = { ...(msg.desk ? { desk: msg.desk } : {}), ...(msg.speech ? { speech: msg.speech } : {}) };
      if (msg.id && s.messages.some((m) => m.id === msg.id)) {
        // One pushed outside a turn is delivered to you: the closing words a
        // boss's turn's end kept under its id first are told, no note.
        const merged = update(s.messages, msg.id, (m) => ({
          ...(outOfBand ? unnoted(m) : m),
          content: content || m.content,
          status: "complete",
          ...desk,
        }));
        return outOfBand ? { ...s, messages: merged } : { ...s, typing: false, streaming: false, working: null, messages: merged };
      }
      if (outOfBand) return { ...s, pushed: (s.pushed ?? 0) + 1, messages: [...s.messages, { ...message("assistant", content), ...(msg.id ? { id: msg.id } : {}), ...desk }] };
      const last = s.messages.at(-1);
      // On a hub without ids: a non-streamed answer that repeats what just
      // streamed is the same answer (what it mentions to act on may come
      // only with this copy).
      if (!msg.id && last?.role === "assistant" && last.content === content)
        return {
          ...s,
          typing: false,
          streaming: false,
          working: null,
          messages: msg.desk || msg.speech ? [...s.messages.slice(0, -1), { ...last, ...desk }] : s.messages,
        };
      // Tools ran ahead of the answer: the answer belongs to that message.
      if (last?.role === "assistant" && last.status === "streaming" && last.content === "")
        return {
          ...s,
          sessionId,
          typing: false,
          streaming: false,
          working: null,
          messages: [...s.messages.slice(0, -1), { ...last, ...(msg.id ? { id: msg.id } : {}), content, status: "complete", ...desk }],
        };
      return {
        ...s,
        sessionId,
        typing: false,
        streaming: false,
        working: null,
        messages: [...closeStreaming(s.messages), { ...message("assistant", content), ...(msg.id ? { id: msg.id } : {}), ...desk }],
      };
    }
    case "tool_start": {
      const name = msg.content ?? "tool";
      const on = callsOn(s);
      const messages =
        on >= 0
          ? s.messages.map((m, i) => (i === on ? { ...m, tools: started(m.tools, name, now) } : m))
          : [...s.messages, { ...message("assistant", "", "streaming"), tools: started([], name, now) }];
      return { ...s, messages, working: step(s, msg, now) };
    }
    case "tool_end":
      return {
        ...s,
        working: s.working && step(s, msg, now),
        messages: callEnded(s.messages, now),
      };
    case "error": {
      const said = msg.error ?? msg.content ?? "Something went wrong";
      const text = said === BUSY ? "It’s still answering something else here. Send this again once that’s done." : said;
      return {
        ...s,
        typing: false,
        streaming: false,
        working: null,
        messages: [...endedBy(s, msg, now), message("system", text, "error")],
      };
    }
    default:
      return s;
  }
};

/** Whether turn `t` got there, whatever came after: its answer came, or it
 *  was a command the hub answered. */
const answered = (s: ConversationState, t: Turn): boolean =>
  !!t.text.trim() ||
  !!s.taken?.includes(t.ref) ||
  s.messages.some(
    (m) => (m.role === "assistant" && m.turnRef === t.ref && !!m.content.trim()) || (!!m.command && !!t.clientId && m.clientId === t.clientId),
  );

/** `s` with the messages turns `refs` were asked with not delivered: the
 *  hub never said it had them. Their turns wait, stalled, in case a frame of
 *  one comes late after all; nothing shows as sending for them. */
export const undelivered = (s: ConversationState, refs: readonly string[]): ConversationState => {
  const turns = refs.flatMap((r) => (s.turns[r] && !answered(s, s.turns[r]!) ? [s.turns[r]!] : []));
  if (!turns.length) return s;
  const asked = new Set(turns.flatMap((t) => (t.clientId ? [t.clientId] : [])));
  const stalled = Object.fromEntries(turns.map((t) => [t.ref, { ...t, working: null, state: "stalled" as const }]));
  const nextTurns = { ...s.turns, ...stalled };
  const going = Object.values(nextTurns).some((t) => t.state === "live");
  return {
    ...s,
    messages: s.messages.map((m) => (m.role === "user" && m.clientId && asked.has(m.clientId) ? { ...m, undelivered: true } : m)),
    turns: nextTurns,
    ...(s.working?.phase === "sending" && !going ? { working: null } : {}),
  };
};

/** How long a message sent may go with no word of it from the hub before
 *  it shows as not delivered. */
export const UNCONFIRMED_MS = 60_000;

/** How long after the socket is back a turn it left running may take to say
 *  it still is (a snapshot) before it's taken as lost with the hub. */
export const RECONNECT_GRACE_MS = 15_000;

/** The conversation once its socket has dropped: nothing is running that
 *  Desk can see, and its turns wait to hear whether they still are. */
export const disconnected = (s: ConversationState, now = Date.now()): ConversationState => ({
  ...ownLost(s, now),
  connected: false,
  typing: false,
  streaming: false,
  working: null,
  unprompted: false,
  heardAt: undefined,
  ownThread: undefined,
  ownDoing: undefined,
  turns: Object.fromEntries(
    Object.entries(s.turns).map(([ref, t]) => [ref, t.state === "live" ? { ...t, state: "stalled" as const } : t]),
  ),
});

/** The conversation once the hub says its socket missed frames and kept it:
 *  as after a reconnect, its turns wait to hear whether they still run, and
 *  what was said meanwhile is read again from the hub's copy. */
export const resynced = (s: ConversationState, now = Date.now()): ConversationState => ({
  ...disconnected(s, now),
  connected: s.connected,
  resyncs: (s.resyncs ?? 0) + 1,
});

/** Every block @workforce/rich renders; the hub teaches an agent only the
 *  ones it has enabled. */
export const RICH_KINDS = ["tables", "charts", "forms", "maps", "diagrams", "images", "learning"] as const;

/** What Desk draws besides the blocks: a chart an agent's chart tool made,
 *  from its spec, in place of its picture. */
const DRAWN = ["chart_specs"] as const;

/** A conversation's socket on its hub, with what it asks for. It names no
 *  token: the native side puts the hub's in the handshake's header. A DM
 *  shows its turn's card, which takes the place of the turn's check-ins,
 *  and a boss's work channels, which its hub opens only for a Desk that
 *  says so; a room keeps the check-ins. */
export const wsPath = (agentId: string, channel = "desk"): string =>
  `/ws?${new URLSearchParams({
    agent_id: agentId,
    channel,
    rich: [...RICH_KINDS, ...DRAWN].join(","),
    desk: "1",
    ...(channel === "desk" ? { card: "1", channels: "1" } : {}),
    resync: "1",
    accept: "*/*",
  })}`;

/** `s` without the live messages `ids`, which the hub's kept copy now shows:
 *  a frame of theirs that comes later changes nothing. */
/** How many settled ids a conversation remembers. */
const SETTLED_KEPT = 1000;

export const dropped = (s: ConversationState, ids: ReadonlySet<string>): ConversationState => ({
  ...s,
  messages: s.messages.filter((m) => !ids.has(m.id)),
  settled: new Set([...(s.settled ?? []), ...ids].slice(-SETTLED_KEPT)),
});

/** Answers that finished in this step: assistant messages that became
 *  complete with something to say, by id. */
export const finishedAnswers = (before: ConversationState, after: ConversationState): ChatMessage[] =>
  finished(before, after).filter((m) => m.content.trim() !== "");

/** Answers that finished in this step with something to say out loud, which may
 *  be nothing to read: a reply that was only `(laughing)`. A boss's working
 *  note is never said. */
export const finishedSpeech = (before: ConversationState, after: ConversationState): ChatMessage[] =>
  finished(before, after).filter((m) => !isWorkingNote(m) && (m.speech ?? m.content).trim() !== "");

const finished = (before: ConversationState, after: ConversationState): ChatMessage[] => {
  const was = new Map(before.messages.map((m) => [m.id, m.status]));
  return after.messages.filter((m) => m.role === "assistant" && m.status === "complete" && was.get(m.id) !== "complete");
};

/** `messages` as a conversation shows them: an answer with nothing to read, only
 *  to hear or nothing at all, leaves no empty bubble. */
export const toShow = (messages: ChatMessage[]): ChatMessage[] =>
  messages.filter(
    (m) => !(m.role === "assistant" && m.status === "complete" && !m.content.trim() && !m.tools.length && !m.attachments?.length && !m.desk),
  );

/** What Desk sends with a message: where it was asked (on a hub that takes
 *  structured turns), what to say instead to a hub that doesn't, and its
 *  files, uploaded already. */
export interface Ask {
  turn?: DeskTurn;
  legacy?: string;
  attachments?: Attachment[];
  /** Sent from the queue under this ticket (its turn's ref, on a hub that
   *  takes structured turns): it waits for a running turn rather than
   *  steering it, and what became of it is told to
   *  [`Conversation.onQueued`]. */
  queued?: string;
}

/** What became of a queued send: the hub took it, held it back because a
 *  turn is still running, or it didn't get there (refused, or the
 *  connection went before the hub said). */
export type QueuedOutcome = "taken" | "busy" | "lost";

/** Frames that say a turn is under way: on a hub that names no turns, the
 *  first after a queued send means the hub took it. */
const UNDER_WAY = new Set(["typing", "stream_start", "stream_delta", "message", "tool_start", USER_MESSAGE]);

/** The longest what a socket says waits to be shown: a window out of sight
 *  draws no frames, and what it hears still has to be told. */
export const FRAME_MS = 50;

/** The frames a turn says how it's getting on with, as often as it likes. */
const BEATS = new Set(["stream_delta", "turn_progress", "turn_alive", "tool_start", "tool_end", "typing", "context_update"]);

/** Whether frame `msg`, taking `was` to `now`, only says how a turn is
 *  getting on: told once a frame. One that starts or ends the work, or
 *  brings a message, is told at once, as is every other kind. */
const onlyBeat = (msg: ServerMessage, was: ConversationState, now: ConversationState): boolean =>
  BEATS.has(msg.type) && !was.working === !now.working && was.messages.length === now.messages.length;

/** Calls `f` once, as the next frame is drawn or `FRAME_MS` on, whichever
 *  comes first; what's returned calls it off. */
const atNextFrame = (f: () => void): (() => void) => {
  const frame = typeof requestAnimationFrame === "function" ? requestAnimationFrame(() => go()) : undefined;
  const timer = setTimeout(() => go(), FRAME_MS);
  const off = () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    clearTimeout(timer);
  };
  const go = () => {
    off();
    f();
  };
  return off;
};

/** One conversation with an agent: a `/ws` connection on a Desk channel,
 *  reconnecting until closed. A turn's beats are told at most once a frame,
 *  however fast they come; anything else is told at once, with what was
 *  heard before it. */
export class Conversation {
  private ws: DeskSocket | null = null;
  private state: ConversationState = emptyConversation();
  private closed = false;
  private retry = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private alive: ReturnType<typeof keepAlive> | undefined;
  /** Queued sends the hub hasn't answered yet, by ticket: the ref their
   *  frames carry (none on a hub that names no turns), and the id of the
   *  message shown for each. */
  private waiting = new Map<string, { ref: string | null; shown: string }>();
  /** Told what became of each queued send, by its ticket. One that didn't
   *  get there is no longer shown as said. */
  onQueued?: (ticket: string, outcome: QueuedOutcome) => void;
  /** Each sent turn's wait for the hub's first word of it, by ref. */
  private unconfirmed = new Map<string, ReturnType<typeof setTimeout>>();
  /** The look, after a reconnect, for turns the hub no longer runs. */
  private recheck: ReturnType<typeof setTimeout> | undefined;
  private opened = false;

  constructor(
    readonly hub: HubAccount,
    private readonly agentId: string,
    private readonly onChange: (s: ConversationState) => void,
    readonly channel = "desk",
    private readonly onAnswer?: (content: string) => void,
  ) {
    this.open();
  }

  /** What `onChange` was last told. */
  private told: ConversationState = this.state;
  /** Calls off telling what was heard at the next frame, while it waits. */
  private telling: (() => void) | undefined;

  private set(s: ConversationState, soon = false) {
    this.state = s;
    if (!soon) this.tell();
    else this.telling ??= atNextFrame(() => this.tell());
  }

  private tell() {
    this.telling?.();
    this.telling = undefined;
    const before = this.told;
    if (before === this.state) return;
    this.told = this.state;
    this.onChange(this.state);
    if (this.onAnswer) for (const m of finishedAnswers(before, this.state)) this.onAnswer(m.content);
  }

  get connected(): boolean {
    return this.state.connected;
  }

  get current(): ConversationState {
    return this.state;
  }

  private open() {
    const ws = pairedHub(this.hub).socket(wsPath(this.agentId, this.channel));
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      this.set({ ...this.state, connected: true });
      this.alive = keepAlive(ws);
      // Back after a drop: a turn left running says so in a snapshot, or
      // the hub has lost it (it restarted).
      if (this.opened) this.awaitSnapshots();
      this.opened = true;
    };
    ws.onmessage = (e) => {
      this.alive?.heard();
      try {
        const msg = JSON.parse(e.data as string) as ServerMessage;
        if (this.settleQueued(msg)) return;
        const next = reduce(this.state, msg);
        this.set(next, onlyBeat(msg, this.state, next));
        if (msg.type === "resync") this.awaitSnapshots();
      } catch {
        /* not a message Desk renders */
      }
    };
    ws.onclose = () => {
      this.alive?.stop();
      // Whether the hub took what was still on its way can't be known now:
      // it goes back to the queue rather than be lost.
      this.unsend([...this.waiting.keys()], "lost");
      // What the hub never said it had is not delivered: it may come yet.
      const unheard = Object.values(this.state.turns).filter((t) => t.state === "live" && !t.acked).map((t) => t.ref);
      this.set(disconnected(undelivered(this.state, unheard)));
      if (!this.closed) this.timer = setTimeout(() => this.open(), backoff(this.retry++));
    };
  }

  /** Sends `content`, as a structured turn where the hub takes them; the
   *  ref its frames will carry, or null for a hub that sends none. False
   *  until the hub has said what it offers. */
  send(content: string, ask: Ask = {}): { turnRef: string | null } | false {
    const files = ask.attachments ?? [];
    const features = this.state.features;
    if (!this.ws || this.ws.readyState !== OPEN || !features || (!content.trim() && !files.length)) return false;
    const structured = !!ask.turn && features.has(FEATURES.place);
    const turnRef = structured ? (ask.queued ?? crypto.randomUUID()) : null;
    // The id the hub keeps the message under, Send now included: a room's
    // turn names its room message, and anything else gets one of its own.
    const clientId = structured ? (ask.turn?.message ?? crypto.randomUUID()) : undefined;
    const queued = !!ask.queued && structured && features.has(FEATURES.queue);
    this.ws.send(
      JSON.stringify({
        type: "chat",
        content: structured ? content : (ask.legacy ?? content),
        session_id: this.state.sessionId,
        channel: this.channel,
        agent_id: this.agentId,
        ...(structured ? { desk: { ...ask.turn, message: clientId }, turn_ref: turnRef, answers_approvals: true } : {}),
        ...(queued ? { mode: "queue" } : {}),
        ...(files.length
          ? { attachments: files.map((f) => ({ filename: f.filename, mime_type: f.media_type, artifact_id: f.artifact_id })) }
          : {}),
      }),
    );
    const now = Date.now();
    const said = {
      ...message("user", content),
      ...(files.length ? { attachments: files } : {}),
      ...(clientId ? { clientId } : {}),
      ...(ask.turn?.edit ? { edited: true } : {}),
    };
    if (ask.queued) this.waiting.set(ask.queued, { ref: turnRef, shown: said.id });
    // Unheard of a minute on, it isn't delivered. A queued send is the
    // queue's to take back.
    else if (turnRef) this.unconfirmed.set(turnRef, setTimeout(() => this.expire(turnRef), UNCONFIRMED_MS));
    // What was said before it goes before it, once it's kept.
    const earlier = clientId
      ? this.state.messages.map((m) => (m.status !== "streaming" && !m.before ? { ...m, before: clientId } : m))
      : this.state.messages;
    // A boss's own turn running takes it in, and works on as it was.
    const own = this.state.endsOwn && this.state.unprompted ? this.state.working : null;
    this.set({
      ...this.state,
      messages: [...earlier, said],
      working: own ?? { since: now, at: now, phase: "sending", step: "Sending" },
      turns: turnRef ? { ...this.state.turns, [turnRef]: { ...newTurn(turnRef, now), ...(clientId ? { clientId } : {}) } } : this.state.turns,
    });
    return { turnRef };
  }

  /** Settles the queued sends `msg` answers: a frame of one's turn (or, on
   *  a hub that names no turns, the turn starting) means the hub took it;
   *  an error means it didn't, and it's taken back, as if never said. True
   *  when the frame is only the hub holding a send back as busy, which
   *  shows nothing. */
  private settleQueued(msg: ServerMessage): boolean {
    if (!this.waiting.size) return false;
    const error = msg.type === "error";
    const answered = [...this.waiting].filter(([, w]) =>
      msg.turn_ref ? w.ref === msg.turn_ref : error || (w.ref === null && UNDER_WAY.has(msg.type)),
    );
    if (!answered.length) return false;
    const tickets = answered.map(([ticket]) => ticket);
    if (!error) {
      for (const t of tickets) {
        this.waiting.delete(t);
        this.onQueued?.(t, "taken");
      }
      return false;
    }
    const busy = (msg.error ?? msg.content) === BUSY;
    this.unsend(tickets, busy ? "busy" : "lost");
    // Held back as busy, it says nothing; any other refusal says why.
    return busy;
  }

  /** Takes back queued sends that didn't get there: their messages aren't
   *  shown as said, nor their turns as under way. */
  private unsend(tickets: string[], outcome: QueuedOutcome) {
    const gone = tickets.flatMap((t) => {
      const w = this.waiting.get(t);
      this.waiting.delete(t);
      return w ? [{ ...w, ticket: t }] : [];
    });
    if (!gone.length) return;
    const shown = new Set(gone.map((w) => w.shown));
    const refs = new Set(gone.flatMap((w) => (w.ref ? [w.ref] : [])));
    const placeholder = this.state.working?.phase === "sending";
    this.set({
      ...this.state,
      messages: this.state.messages.filter((m) => !shown.has(m.id)),
      turns: Object.fromEntries(Object.entries(this.state.turns).filter(([ref]) => !refs.has(ref))),
      ...(placeholder ? { working: null } : {}),
    });
    for (const w of gone) this.onQueued?.(w.ticket, outcome);
  }

  /** Turn `ref`'s minute is up: unheard of, its message isn't delivered. */
  private expire(ref: string) {
    this.unconfirmed.delete(ref);
    const t = this.state.turns[ref];
    if (t && t.state === "live" && !t.acked) this.set(undelivered(this.state, [ref]));
  }

  /** Gives the turns left stalled the grace to be picked up by a snapshot. */
  private awaitSnapshots() {
    clearTimeout(this.recheck);
    this.recheck = setTimeout(() => this.lostWithHub(), RECONNECT_GRACE_MS);
  }

  /** After a reconnect's grace: a turn still stalled that no snapshot picked
   *  up is gone with the hub. Its message, kept, gives way to what the hub
   *  kept (the turn is taken as ended); not kept, it wasn't delivered. */
  private lostWithHub() {
    if (!this.state.connected) return;
    const stalled = Object.values(this.state.turns).filter((t) => t.state === "stalled" && t.acked);
    if (!stalled.length) return;
    const shown = new Set(this.state.messages.flatMap((m) => (m.role === "user" && m.clientId ? [m.clientId] : [])));
    const lost = stalled.filter((t) => t.clientId && shown.has(t.clientId) && !answered(this.state, t)).map((t) => t.ref);
    const over = stalled.filter((t) => !lost.includes(t.ref));
    const s = undelivered(this.state, lost);
    this.set({ ...s, turns: { ...s.turns, ...Object.fromEntries(over.map((t) => [t.ref, { ...t, working: null, state: "ended" as const }])) } });
  }

  /** Marks the messages asked as `clientIds`, their turns over and no copy
   *  of them kept, as kept nowhere: they go by their place, settled. */
  unkeep(clientIds: readonly string[]) {
    const ids = new Set(clientIds);
    if (!this.state.messages.some((m) => m.role === "user" && m.clientId && ids.has(m.clientId) && !m.unkept && !m.undelivered)) return;
    this.set({
      ...this.state,
      messages: this.state.messages.map((m) =>
        m.role === "user" && m.clientId && ids.has(m.clientId) && !m.undelivered ? { ...m, unkept: true } : m,
      ),
    });
  }

  /** Puts back a message taken away (one that couldn't be sent again). */
  restore(m: ChatMessage) {
    if (this.state.messages.some((x) => x.id === m.id)) return;
    this.set({ ...this.state, messages: [...this.state.messages, m] });
  }

  /** Takes a live message away (one not delivered, which you removed). */
  remove(id: string) {
    if (!this.state.messages.some((m) => m.id === id)) return;
    this.set({ ...this.state, messages: this.state.messages.filter((m) => m.id !== id) });
  }

  /** Takes turn `ref` as ended: its answer finished and the hub never said
   *  the turn did. */
  lapse(ref: string) {
    const t = this.state.turns[ref];
    if (!t || t.state !== "live") return;
    this.set({ ...this.state, turns: { ...this.state.turns, [ref]: { ...t, working: null, state: "ended" } } });
  }

  /** Says whether this is a boss's DM, whose own turns end by saying so. */
  endsOwnTurns(on: boolean) {
    if (!!this.state.endsOwn !== on) this.set({ ...this.state, endsOwn: on });
  }

  /** Takes the turn nothing you sent started as ended: it went quiet
   *  between its answers and the hub never said it ended. */
  lapseOwn() {
    if (!this.state.unprompted || (this.state.working && !this.state.beats)) return;
    this.set(ownOver(this.state, Date.now()));
  }

  /** Answers a permission prompt. */
  answer(requestId: string, choice: PermissionChoice): boolean {
    if (!this.ws || this.ws.readyState !== OPEN) return false;
    this.ws.send(JSON.stringify({ type: "permission_response", request_id: requestId, choice }));
    this.set({ ...this.state, prompts: this.state.prompts.filter((p) => p.requestId !== requestId) });
    return true;
  }

  cancel() {
    if (this.ws?.readyState === OPEN && this.state.sessionId)
      this.ws.send(JSON.stringify({ type: "cancel", session_id: this.state.sessionId }));
    const now = Date.now();
    this.set({ ...ownOver({ ...this.state, messages: turnOver(this.state.messages, now) }, now), typing: false, streaming: false });
  }

  /** Forgets live messages the hub's kept copy now shows. */
  drop(ids: ReadonlySet<string>) {
    if (ids.size === 0) return;
    this.set(dropped(this.state, ids));
  }

  /** Says which kept message each of these live messages goes before, and
   *  which kept message says the words of each of these. */
  place(anchors: ReadonlyMap<string, string>, twins: ReadonlyMap<string, string>) {
    if (anchors.size === 0 && twins.size === 0) return;
    this.set({
      ...this.state,
      messages: this.state.messages.map((m) => {
        const placedBefore = anchors.get(m.id);
        const keptAs = twins.get(m.id);
        return placedBefore || keptAs ? { ...m, ...(placedBefore ? { placedBefore } : {}), ...(keptAs ? { keptAs } : {}) } : m;
      }),
    });
  }

  /** Forgets a turn Desk has settled. */
  forget(turnRef: string) {
    if (!(turnRef in this.state.turns)) return;
    const { [turnRef]: _gone, ...turns } = this.state.turns;
    this.set({ ...this.state, turns, prompts: this.state.prompts.filter((p) => p.turnRef !== turnRef) });
  }

  close() {
    this.closed = true;
    this.telling?.();
    this.telling = undefined;
    clearTimeout(this.timer);
    clearTimeout(this.recheck);
    for (const t of this.unconfirmed.values()) clearTimeout(t);
    this.unconfirmed.clear();
    this.alive?.stop();
    detach(this.ws);
  }
}
