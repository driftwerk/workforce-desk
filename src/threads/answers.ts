import type { ChatMessage } from "../chat/types";

// A helper's answers are rows of main replying to the message its thread is
// on: main quotes what each answers, and the thread holds them among its
// replies.

/** Whether `m` is a helper's answer in main: its words to you, replying to
 *  the message its thread is on. */
export const isAnswerRow = (m: ChatMessage): boolean => m.role === "assistant" && !!m.told && !!m.replyTo;

/** The answer rows among `messages`, oldest first, by the message each
 *  replies to. */
export const answersByAnchor = (messages: readonly ChatMessage[]): ReadonlyMap<string, readonly ChatMessage[]> =>
  messages.filter(isAnswerRow).reduce((by, m) => by.set(m.replyTo!, [...(by.get(m.replyTo!) ?? []), m]), new Map<string, ChatMessage[]>());

/** The answers to `anchor`, kept under its id or Desk's own. */
export const answersTo = (by: ReadonlyMap<string, readonly ChatMessage[]>, anchor: Pick<ChatMessage, "id" | "clientId">): readonly ChatMessage[] => [
  ...(by.get(anchor.id) ?? []),
  ...((anchor.clientId && anchor.clientId !== anchor.id && by.get(anchor.clientId)) || []),
];

/** `replies` with main's `answers` among them, each once, in time order. */
export const withAnswers = (replies: readonly ChatMessage[], answers: readonly ChatMessage[]): ChatMessage[] => {
  const had = new Set(replies.map((m) => m.id));
  const extra = answers.filter((m) => !had.has(m.id));
  if (!extra.length) return [...replies];
  const at = (m: ChatMessage) => Date.parse(m.at) || 0;
  return extra.reduce(
    (all, m) => {
      const i = all.findIndex((r) => at(r) > at(m));
      return i < 0 ? [...all, m] : [...all.slice(0, i), m, ...all.slice(i)];
    },
    [...replies],
  );
};
