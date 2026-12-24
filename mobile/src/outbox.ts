/** A message to a boss that the conversation doesn't show yet. */
export interface Outgoing {
  id: string;
  agent: string;
  text: string;
  at: string;
  /** `waiting` to be sent; `held` by the computer until its boss is free;
   *  `kept`, until the conversation shows it; or `refused`. */
  state: "waiting" | "sending" | "held" | "kept" | "refused";
  /** It has left the phone at least once, so it may have arrived. */
  tried: boolean;
  why?: string;
}

export type Outbox = readonly Outgoing[];

export const outgoing = (agent: string, text: string, id: string, at: string): Outgoing => ({ id, agent, text, at, state: "waiting", tried: false });

/** The message to send now, one at a time and in order: none while one is
 *  on its way, or once one was refused. */
export const nextOf = (box: Outbox): Outgoing | null => {
  const first = box.find((m) => m.state !== "kept");
  return first && (first.state === "waiting" || first.state === "held") ? first : null;
};

export const changed = (box: Outbox, id: string, change: Partial<Outgoing>): Outbox =>
  box.map((m) => (m.id === id ? { ...m, ...change } : m));

export const without = (box: Outbox, id: string): Outbox => box.filter((m) => m.id !== id);

/** Whether it can be taken back: the computer can't have it. */
export const canTakeBack = (m: Outgoing): boolean => m.state === "refused" || (m.state === "waiting" && !m.tried);

/** `box` as the app finds it when it opens: what was on its way may not
 *  have arrived, so it goes again under the same id. */
export const reopened = (box: Outbox): Outbox => box.map((m) => (m.state === "sending" ? { ...m, state: "waiting" } : m));

/** Whether a kept message known as `clientId` is the one sent as `id`: a
 *  computer keeps it under the id with a mark of its own before it. */
const isCopy = (clientId: string | undefined, id: string): boolean => !!clientId && (clientId === id || clientId.endsWith(`:${id}`));

export const keptOf = (box: Outbox): ReadonlySet<string> => new Set(box.filter((m) => m.state === "kept").map((m) => m.id));

/** `box` without what the conversation holds: what it shows under
 *  `clientIds`, and what the computer had (`kept`) before it was read, which
 *  may have gone past the part that was. */
export const settled = (box: Outbox, clientIds: readonly (string | undefined)[], kept: ReadonlySet<string>): Outbox => {
  const left = box.filter((m) => !kept.has(m.id) && !clientIds.some((c) => isCopy(c, m.id)));
  return left.length === box.length ? box : left;
};
