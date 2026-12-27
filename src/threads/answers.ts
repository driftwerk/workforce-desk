import type { ChatMessage } from "../chat/types";

// A helper's answers are rows of main replying to the message its thread is
// on: main quotes what each answers, and the thread holds them among its
// replies. What they reply to is named by its hub's id or by Desk's own.

type Known = Pick<ChatMessage, "id" | "clientId">;

/** Whether `m` is the message named `id`, by its hub's id or Desk's own. */
export const isNamed = (m: Known, id: string): boolean => m.id === id || m.clientId === id;

/** `messages` by each name they go by: their hub's id, else Desk's own. */
export const byName = <M extends Known>(messages: readonly M[]): ReadonlyMap<string, M> =>
  new Map(messages.flatMap((m) => [...(m.clientId && m.clientId !== m.id ? [[m.clientId, m] as const] : []), [m.id, m] as const]));

/** Whether `m` is a helper's answer in main: its words to you, replying to
 *  the message its thread is on. */
export const isAnswerRow = (m: ChatMessage): boolean => m.role === "assistant" && !!m.told && !!m.replyTo;

/** The answer rows among `messages`, oldest first, by the message each
 *  replies to. */
export const answersByAnchor = (messages: readonly ChatMessage[]): ReadonlyMap<string, readonly ChatMessage[]> =>
  messages.filter(isAnswerRow).reduce((by, m) => by.set(m.replyTo!, [...(by.get(m.replyTo!) ?? []), m]), new Map<string, ChatMessage[]>());

/** The answers to `anchor`, kept under its id or Desk's own. */
export const answersTo = (by: ReadonlyMap<string, readonly ChatMessage[]>, anchor: Known): readonly ChatMessage[] => [
  ...(by.get(anchor.id) ?? []),
  ...((anchor.clientId && anchor.clientId !== anchor.id && by.get(anchor.clientId)) || []),
];

/** `replies` with main's `answers` among them, each once, in time order. */
export const withAnswers = (replies: readonly ChatMessage[], answers: readonly ChatMessage[]): ChatMessage[] => {
  const had = new Set(replies.map((m) => m.id));
  const extra = [...new Map(answers.filter((m) => !had.has(m.id)).map((m) => [m.id, m])).values()];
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

/** How many replies a thread has, its hub having listed `listed`: that
 *  count where its listing counts main's `answers` with the replies
 *  (`repliesOnly`), else those answers too. */
export const repliesOf = (listed: number, answers: number, repliesOnly: boolean): number => (repliesOnly ? listed : listed + answers);
