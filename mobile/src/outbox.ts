import type { Attachment } from "../../src/chat/types";

/** A file a message carries, which its place has already. */
export interface Carried extends Attachment {
  /** What this phone gave its place the file as, which a computer goes by. */
  id?: string;
}

/** A message to an agent, or to a session, that the conversation doesn't show
 *  yet. */
export interface Outgoing {
  id: string;
  /** Whom it is for, by id. */
  agent: string;
  text: string;
  /** When the person wrote it, or had it sent again to a workspace. */
  at: string;
  /** `waiting` to be sent; `held` by the computer until its agent is free;
   *  `kept`, until the conversation shows it; `refused`; or `unsure`, which
   *  nobody can tell the fate of: it was sent before its computer was paired
   *  again (the native side marks it so), or its workspace never said; or
   *  `stopped` before it was kept: its computer never takes that id again. */
  state: "waiting" | "sending" | "held" | "kept" | "refused" | "unsure" | "stopped";
  /** It has left the phone at least once, so it may have arrived. */
  tried: boolean;
  /** When it last did. */
  triedAt?: string;
  /** What the conversation ended with before it was written or, for a
   *  workspace, before it first left the phone: it can only be after that. */
  after?: string | null;
  why?: string;
  /** The message a workspace kept and never answered that this is sent for
   *  again, only while nothing answers it. */
  again?: string;
  /** The messages in the same words that a session had of the person's before
   *  this first left the phone: it is none of those. */
  before?: readonly string[];
  /** When this first left the phone, by its session's computer's clock: a
   *  message from before then isn't it. */
  left?: string;
  /** Whether it left with its id, for a session's computer that keeps it: it
   *  may go again. */
  named?: boolean;
  /** What a session asked that this answers. */
  answers?: string;
  files?: readonly Carried[];
}

export type Outbox = readonly Outgoing[];

export const outgoing = (agent: string, text: string, id: string, at: string): Outgoing => ({ id, agent, text, at, state: "waiting", tried: false });

/** Whether nothing more becomes of it by itself, and none waits for it. */
export const isOver = (m: Outgoing): boolean => m.state === "kept" || m.state === "stopped";

/** The message to send now, one at a time and in order: none while one is
 *  on its way, or while one is the person's to settle. */
export const nextOf = (box: Outbox): Outgoing | null => {
  const first = box.find((m) => !isOver(m));
  return first && (first.state === "waiting" || first.state === "held") ? first : null;
};

export const changed = (box: Outbox, id: string, change: Partial<Outgoing>): Outbox =>
  box.map((m) => (m.id === id ? { ...m, ...change } : m));

export const without = (box: Outbox, id: string): Outbox => box.filter((m) => m.id !== id);

/** Whether it's for the person to say what becomes of it. */
export const isTheirs = (m: Outgoing): boolean => m.state === "refused" || m.state === "unsure";

/** Whether `m` waits for the person to settle one before it. */
export const isBehind = (box: Outbox, m: Outgoing): boolean =>
  (m.state === "waiting" || m.state === "held") && box.slice(0, box.indexOf(m)).some((o) => o.agent === m.agent && isTheirs(o));

/** Whether it can be let go of: where it goes can't have it, or can't say. */
export const canTakeBack = (m: Outgoing): boolean => isTheirs(m) || m.state === "stopped" || ((m.state === "waiting" || m.state === "held") && !m.tried);

/** How long a message may wait to go to a workspace: the person may have said
 *  it elsewhere by then. */
const WAITS_MS = 86_400_000;

/** How far ahead of the clock a message may be dated. */
const AHEAD_MS = 300_000;

/** Whether it has waited too long to go unasked; so has one of which it isn't
 *  known since when, as by a clock that was wrong. */
export const isOld = (m: Pick<Outgoing, "at">, now: number): boolean => {
  const age = now - Date.parse(m.at);
  return !(age < WAITS_MS && age > -AHEAD_MS);
};

/** `box` with what is old given back for `why`: `unsure`, if it may have left
 *  the phone. */
export const aged = (box: Outbox, now: number, why: string): Outbox => {
  const isDue = (m: Outgoing): boolean => (m.state === "waiting" || m.state === "held") && isOld(m, now);
  return box.some(isDue) ? box.map((m) => (isDue(m) ? { ...m, state: m.tried ? "unsure" : "refused", why } : m)) : box;
};

/** `box` as the app finds it when it opens: what was on its way may not
 *  have arrived, so it goes again under the same id. */
export const reopened = (box: Outbox): Outbox => box.map((m) => (m.state === "sending" ? { ...m, state: "waiting" } : m));

/** Whether a kept message known as `clientId` is the one sent as `id`: a
 *  computer keeps it under the id with a mark of its own before it. */
export const isCopy = (clientId: string | undefined, id: string): boolean => !!clientId && (clientId === id || clientId.endsWith(`:${id}`));

/** How many `box` holds that never left the phone, and how many were sent
 *  without an answer. */
export const leftIn = (box: Outbox): { unsent: number; unsure: number } => {
  const left = box.filter((m) => !isOver(m));
  const unsure = left.filter((m) => m.tried).length;
  return { unsent: left.length - unsure, unsure };
};

export const keptOf = (box: Outbox): ReadonlySet<string> => new Set(box.filter((m) => m.state === "kept").map((m) => m.id));

/** `box` with what each of it comes after, by order alone, as the phone's
 *  clock may differ from the computer's: one that the conversation now holds
 *  goes before those written after it. One that was written when nothing of
 *  it was known comes before the next that it holds, or after all of it. */
export const following = (box: Outbox, messages: readonly { id: string; clientId?: string }[]): Outbox => {
  const at = box.map((m) => messages.findIndex((o) => isCopy(o.clientId, m.id)));
  const next = at.find((found) => found >= 0) ?? messages.length;
  let own: string | undefined;
  const now = box.map((m, i) => {
    const after = own ?? (m.after === undefined ? (messages[next - 1]?.id ?? null) : m.after);
    own = messages[at[i]!]?.id ?? own;
    return after === m.after ? m : { ...m, after };
  });
  return now.some((m, i) => m !== box[i]) ? now : box;
};

/** `box` without what the conversation holds: what it shows under
 *  `clientIds`, and what the computer had (`kept`) before it was read, which
 *  may have gone past the part that was. */
export const settled = (box: Outbox, clientIds: readonly (string | undefined)[], kept: ReadonlySet<string>): Outbox => {
  const left = box.filter((m) => !kept.has(m.id) && !clientIds.some((c) => isCopy(c, m.id)));
  return left.length === box.length ? box : left;
};
