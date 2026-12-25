import { keepingSame, prepend } from "../../src/chat/history";

/** What was read of a conversation, oldest first, and where the page before
 *  it is asked for from; none at its start. */
export interface Read<M extends { id: string }> {
  messages: M[];
  before: string | null;
}

const isSame = <M extends { id: string }>(a: Read<M>, b: Read<M>): boolean =>
  a.before === b.before && a.messages.length === b.messages.length && a.messages.every((m, i) => m === b.messages[i]);

/** The newest page with what was read before it: older messages stay while
 *  the two meet, and go when more was said between them than a page holds.
 *  `was` itself when the page says nothing new. */
export const joined = <M extends { id: string }>(was: Read<M>, page: Read<M>): Read<M> => {
  if (page.messages.length === 0 && page.before) return was.messages.length > 0 ? was : page;
  const first = page.messages[0];
  const meets = first ? was.messages.findIndex((m) => m.id === first.id) : -1;
  const now =
    meets < 0 ? page : { messages: keepingSame(was.messages, [...was.messages.slice(0, meets), ...page.messages]), before: was.before };
  return isSame(was, now) ? was : now;
};

/** The last `most` messages of what was read. */
export const endOf = <M extends { id: string }>(read: Read<M>, most: number): Read<M> => {
  const messages = read.messages.slice(-most);
  return messages.length < read.messages.length ? { messages, before: messages[0]!.id } : read;
};

/** How much of a conversation is held as more is said in it. */
const MOST_HELD = 1_000;

/** `was` as its newest page now has it. What the person went back further
 *  for isn't taken from under them. */
export const refreshed = <M extends { id: string }>(was: Read<M>, page: Read<M>): Read<M> =>
  endOf(joined(was, page), Math.max(MOST_HELD, was.messages.length));

/** `was` with the page before it. */
export const withEarlier = <M extends { id: string }>(was: Read<M>, page: Read<M>): Read<M> => ({
  messages: prepend(page.messages, was.messages),
  before: page.before,
});
