import type { ChatMessage } from "../chat/types";

/** A conversation as shown: its messages without the boss's reactions,
 *  and those reactions by the message each is on, in the order made. */
export function withReactions(messages: readonly ChatMessage[]): {
  messages: ChatMessage[];
  on: ReadonlyMap<string, readonly string[]>;
} {
  const on = new Map<string, string[]>();
  for (const m of messages) {
    if (!m.reactsTo) continue;
    const emoji = m.content.trim();
    const was = on.get(m.reactsTo) ?? [];
    if (emoji && !was.includes(emoji)) on.set(m.reactsTo, [...was, emoji]);
  }
  return { messages: messages.filter((m) => !m.reactsTo), on };
}

/** The boss's reactions on one of your messages, when it has any. */
export function Reactions({ emoji }: { emoji: readonly string[] | undefined }) {
  if (!emoji) return null;
  return (
    <span className="msg-reactions" role="group" aria-label="Reactions">
      {emoji.map((e) => (
        <span key={e} className="msg-reaction">
          {e}
        </span>
      ))}
    </span>
  );
}
