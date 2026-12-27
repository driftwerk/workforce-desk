import { BUSY, foldTurn, newTurn, RICH_KINDS, type Turn } from "../../src/chat/conversation";
import { DESK_DM, FEATURES, threadChannel, type ChatMessage, type DeskLine, type DeskTurn, type ServerMessage } from "../../src/chat/types";
import { without } from "./keys";
import type { Carried } from "./outbox";

// What is said over a conversation's own connection to a workspace: the
// rules alone, which hold no connection and no screen.

/** What a turn that names none goes by: one the agent began by itself. */
const OWN = "";

/** What an agent asked that this phone can't take the answer to. */
export type Asked = "approval" | "signIn";

/** A turn, as this phone hears it. */
export interface Heard extends Turn {
  /** Whether its agent was at work on it: then what it was asked is kept. */
  isBegun: boolean;
}

/** What a workspace has said of a conversation since it was connected. */
export interface Line {
  session: string | null;
  /** What it offers there; null while it isn't connected. */
  features: ReadonlySet<string> | null;
  /** Whether a turn that still ran would have said so by now. */
  isSettled: boolean;
  /** Whether this phone has just begun to connect it anew of its own accord:
   *  what ran then is taken to run still. */
  isRenewing: boolean;
  /** The turns under way, whoever began each, and those over that the
   *  conversation wasn't read since. */
  turns: Record<string, Heard>;
  asked: Asked | null;
}

export const SILENT: Line = { session: null, features: null, isSettled: false, isRenewing: false, turns: {}, asked: null };

/** What came of a message that was sent:
 *  - `unsent`: it never left this phone;
 *  - `lost`: the connection went before the workspace said;
 *  - `busy`: it wasn't taken, as the agent works on something else;
 *  - `refused`: it wasn't taken, or its turn failed;
 *  - `begun`: its agent is at work on it;
 *  - `ended`: its turn is over;
 *  - `command`: the workspace answered it itself, and keeps neither;
 *  - `stopped`: the person stopped it. */
export type Word = { type: "unsent" | "lost" | "busy" | "begun" | "ended" | "stopped" } | { type: "command"; answer: string } | { type: "refused"; why: string };

/** What a workspace says of a turn begun while another of the same
 *  conversation runs: of one that another of its copies ran, after a few
 *  words of its own. */
const STILL_RUNNING = /^(?:failed to process message: )?a turn for this conversation is still running\b/i;
/** What it says as it restarts: it took nothing. */
const LEAVING = /^(?:failed to process message: )?(?:server|hub) is shutting down\b/i;

const channelOf = (thread: string | null): string => (thread ? threadChannel(thread) : DESK_DM);

/** The connection to agent `agent`'s conversation: its DM, or the `thread`
 *  of it on that message. */
export const linePath = (agent: string, thread: string | null = null): string =>
  `/ws?${new URLSearchParams({ agent_id: agent, channel: channelOf(thread), rich: RICH_KINDS.join(","), desk: "1", resync: "1", accept: "*/*" })}`;

/** What goes with a message: its files, and in a thread the thread and
 *  the lines of the chat it carries. */
export interface Sending {
  id: string;
  text: string;
  files?: readonly Carried[];
  thread?: string | null;
  context?: readonly DeskLine[];
}

/** The message `id` as it goes to a workspace, to wait for a turn that runs
 *  rather than join it. Its frames come back under `ref`. */
export const sentAs = (line: Line, agent: string, { id, text, files = [], thread = null, context = [], ref }: Sending & { ref: string }): object => {
  const desk: DeskTurn = { place: thread ? { kind: "dm", thread } : { kind: "dm" }, speaker: { kind: "person" }, hop: 0, context: [...context], message: id, spoken: false };
  const attachments = files.map((f) => ({ filename: f.filename, mime_type: f.media_type, artifact_id: f.artifact_id }));
  return { type: "chat", content: text, session_id: line.session, channel: channelOf(thread), agent_id: agent, desk, turn_ref: ref, mode: "queue", ...(attachments.length > 0 && { attachments }) };
};

const NEEDED = [FEATURES.place, FEATURES.stream, FEATURES.queue, FEATURES.clientIds];

/** Whether the workspace can say of each message whether it has it. Without
 *  that none is sent: it could be lost, or go twice. */
export const confirms = ({ features }: Line): boolean => !!features && NEEDED.every((f) => features.has(f));

/** Whether the workspace may answer `text` itself, keeping none of it: then
 *  its conversation can't say whether it came. */
export const mayBeCommand = (text: string): boolean => /^\s*(?:\/|cmd:)/i.test(text);

/** Whether `text` reads as a command, rather than as words about a path. */
export const readsAsCommand = (text: string): boolean => /^\s*(?:\/[^\s/]+(?!\S)|\/config\S*\s+save|cmd:)/i.test(text);

/** What `said` of a message's own turn means for the message; null for
 *  what comes before the workspace has kept it. `answer` is what its turn
 *  has written. */
export const wordOf = (said: ServerMessage, answer: string): Word | null => {
  if (said.type === "typing") return null;
  if (said.type === "turn_end") return said.command ? { type: "command", answer } : { type: "ended" };
  if (said.type !== "error") return { type: "begun" };
  const why = said.error || said.content || "It couldn’t be taken.";
  if (why === BUSY || STILL_RUNNING.test(why)) return { type: "busy" };
  return LEAVING.test(why) ? { type: "lost" } : { type: "refused", why };
};

/** The frames that show a turn. */
const SHOWS = new Set([
  "typing",
  "tool_start",
  "tool_end",
  "stream_start",
  "stream_delta",
  "stream_discard",
  "stream_end",
  "message",
  "turn_snapshot",
  "turn_alive",
  "compact_start",
  "compact_end",
  "rate_limited",
  "slow_model_failover",
  "slow_model_retry",
]);
/** Those of them that may come before what was asked is kept. */
const SAYS_LITTLE = new Set(["typing", "turn_alive"]);
const ENDS = new Set(["turn_end", "error"]);
export const isEnd = ({ type }: ServerMessage): boolean => ENDS.has(type);
/** The frames that end what an agent said by itself: one that goes on after
 *  begins again. */
const ENDS_OWN = new Set([...ENDS, "stream_end", "message"]);

const isLive = ({ state }: Turn): boolean => state === "live";

export const liveIn = ({ turns }: Line): Heard[] => Object.values(turns).filter(isLive);

/** The turns to show as under way. */
export const atWorkIn = ({ turns, isRenewing }: Line): Heard[] => Object.values(turns).filter((t) => isLive(t) || (isRenewing && t.state === "stalled"));

/** `turns` as far as can be told while nothing is heard of them. */
const unheard = (turns: Line["turns"]): Line["turns"] =>
  Object.fromEntries(Object.entries(turns).map(([ref, t]) => [ref, isLive(t) ? { ...t, state: "stalled" as const } : t]));

const askedIn = ({ type }: ServerMessage): Asked | null =>
  type === "permission_prompt" ? "approval" : type === "connect_prompt" ? "signIn" : null;

/** `line` once it has `said` something of a turn. */
const turned = (line: Line, said: ServerMessage, now: number): Line => {
  const ref = said.turn_ref ?? OWN;
  const isOwn = ref === OWN;
  const was = line.turns[ref];
  const isOver = (isOwn ? ENDS_OWN : ENDS).has(said.type);
  if (isOver ? !was : !SHOWS.has(said.type)) return line;
  const begins = !was || (isOwn && !isLive(was) && was.state !== "stalled");
  const turns = begins ? without(line.turns, (r) => r === ref) : line.turns;
  const frame = begins && said.type === "turn_alive" ? { ...said, type: "typing" } : said;
  const { [ref]: turn, ...others } = foldTurn(turns, ref, frame, now);
  const state = isOver ? (said.type === "error" ? "failed" : "ended") : "live";
  const isBegun = !SAYS_LITTLE.has(said.type) || (!begins && was.isBegun);
  return { ...line, turns: { ...(others as Line["turns"]), [ref]: { ...turn!, state, isBegun } }, asked: begins ? null : line.asked };
};

/** Whether `said` only adds words to those a turn already shows. */
export const isPiece = ({ session, turns }: Line, { type, session_id, turn_ref }: ServerMessage): boolean => {
  const turn = turns[turn_ref ?? OWN];
  return type === "stream_delta" && session_id === session && !!turn && isLive(turn) && turn.text !== "";
};

/** `line` once the workspace `said` something over it. */
export const heardOn = (line: Line, said: ServerMessage, now: number): Line => {
  if (said.type === "connected") return { ...line, session: said.session_id ?? null, features: new Set(said.features ?? []) };
  // What names neither a turn nor a conversation is said to everyone.
  if (!said.session_id && !said.turn_ref) return line;
  const next = said.session_id && said.session_id !== line.session ? { ...line, session: said.session_id } : line;
  if (said.type === "resync") return { ...next, isSettled: false, turns: unheard(next.turns) };
  const asked = askedIn(said);
  return asked ? { ...next, asked } : turned(next, said, now);
};

/** The frames that say the conversation has something new. */
const READS = new Set(["connected", "resync", "session_rollover", "user_message", "injected", "image"]);

/** Whether `said` ends a turn of this conversation that `line` never heard of:
 *  the words given to a boss elsewhere have no other sign. */
export const isForeignEnd = ({ turns }: Line, { type, session_id, turn_ref }: ServerMessage): boolean =>
  type === "turn_end" && !!session_id && !!turn_ref && !(turn_ref in turns);

/** Whether the conversation is to be read again, once what the workspace
 *  `said` made `was` into `line`. */
export const isToRead = (was: Line, line: Line, said: ServerMessage): boolean => {
  if (!said.session_id && !said.turn_ref && said.type !== "connected") return false;
  if (READS.has(said.type)) return true;
  if (isForeignEnd(was, said)) return true;
  const ref = said.turn_ref ?? OWN;
  if (said.turn_ref ? isEnd(said) && ref in was.turns : ENDS_OWN.has(said.type)) return true;
  return !!line.turns[ref]?.isBegun && !was.turns[ref]?.isBegun;
};

/** `line` as its connection is lost. */
export const lostLine = (line: Line): Line => ({ ...line, features: null, isSettled: false, turns: unheard(line.turns) });

/** `line` once a turn that still ran would have said so: one that didn't is
 *  over. */
export const settledLine = (line: Line): Line => ({
  ...line,
  isSettled: true,
  turns: Object.fromEntries(Object.entries(line.turns).map(([ref, t]) => [ref, t.state === "stalled" ? { ...t, working: null, state: "ended" as const } : t])),
});

export const withNothingAsked = (line: Line): Line => (line.asked ? { ...line, asked: null } : line);

export const begunOn = (line: Line, ref: string, now: number): Line => ({ ...line, asked: null, turns: { ...line.turns, [ref]: { ...newTurn(ref, now), isBegun: false } } });

export const withoutTurns = (line: Line, refs: readonly string[]): Line =>
  refs.some((ref) => ref in line.turns) ? { ...line, turns: without(line.turns, (ref) => refs.includes(ref)) } : line;

/** The turns that are over. */
export const overIn = ({ turns }: Line): string[] => Object.values(turns).flatMap((t) => (t.state === "ended" || t.state === "failed" ? [t.ref] : []));

/** A message the workspace kept that nobody answers. */
export interface Unanswered {
  message: ChatMessage;
  /** Whether its turn failed, as the workspace keeps: then it's over, and only
   *  a new one is answered. */
  failed: boolean;
  /** Whether its workspace kept it as it was written: it takes secrets and
   *  bank details out. */
  isWhole: boolean;
}

/** What a workspace puts in place of what it takes out. */
const TAKEN_OUT = /\[REDACTED[^\]]*\]|<redacted>|••/;

/** What the person's own turns go by. Words that a boss took into work of its
 *  own have a mark before that: it comes to them, and says when it has. */
const IS_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Whether it's known that no turn runs. */
export const isIdle = (line: Line): boolean => confirms(line) && line.isSettled && Object.keys(line.turns).length === 0;

/** The person's last message in `messages`, when it's shown without an answer
 *  and would show one: not one answered in a thread or a channel of its own. */
export const lastUnanswered = (messages: readonly ChatMessage[]): Unanswered | null => {
  const at = messages.findLastIndex((m) => m.role === "user");
  const message = messages[at];
  if (!message?.clientId || !IS_ID.test(message.clientId) || message.startsThread || message.moved || (message.author && message.author.kind !== "you")) return null;
  const after = messages.slice(at + 1);
  const isAnswered = after.some((m) => m.role === "assistant" && !m.note && !m.notice && !m.reactsTo);
  return isAnswered ? null : { message, failed: after.some((m) => m.role === "system" && m.status === "error"), isWhole: !TAKEN_OUT.test(message.content) };
};

/** Whether the person said something else before the message `id` was
 *  answered. */
export const hasGoneOn = (messages: readonly ChatMessage[], id: string): boolean => {
  const at = messages.findIndex((m) => m.id === id);
  const next = messages.findIndex((m, i) => i > at && m.role === "user");
  return at < 0 || (next >= 0 && lastUnanswered(messages.slice(0, next)) !== null);
};

/** The person's last message, as `line` knows that nobody is at work on it
 *  and `messages` show no answer; null when one is, or that can't be told. */
export const unansweredIn = (messages: readonly ChatMessage[], line: Line): Unanswered | null => (isIdle(line) ? lastUnanswered(messages) : null);
