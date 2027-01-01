import { UUID } from "../../src/shell/hubLinks";

/** Something of a place's, such as an agent or a session, under one key: a
 *  place is a computer by its id, which holds no slash. */
export const keyOf = (place: string, id: string): string => `${place}/${id}`;

export const partsOf = (key: string): { place: string; id: string } => {
  const at = key.indexOf("/");
  return { place: key.slice(0, at), id: key.slice(at + 1) };
};

/** The key of the thread on message `parent` of the conversation `key`. */
export const threadKeyOf = (key: string, parent: string): string => `${key}#${parent}`;

const THREAD = new RegExp(`#(${UUID})$`);

/** Whose conversation `key` is, and the thread of it it is, if one: only a
 *  message's id is taken for a thread's, as an agent's own id may hold a `#`. */
export const conversationOf = (key: string): { place: string; agent: string; thread: string | null } => {
  const { place, id } = partsOf(key);
  const thread = THREAD.exec(id);
  return thread ? { place, agent: id.slice(0, thread.index), thread: thread[1]! } : { place, agent: id, thread: null };
};

export const without = <T>(all: Record<string, T>, gone: (key: string) => boolean): Record<string, T> =>
  Object.fromEntries(Object.entries(all).filter(([key]) => !gone(key)));

/** `all` without what is of `place`. */
export const withoutPlace = <T>(all: Record<string, T>, place: string): Record<string, T> => without(all, (key) => partsOf(key).place === place);
