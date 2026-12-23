// How much of an agent's work its chat shows, as chosen in Settings → Chat.

export type ChatActivity = "quiet" | "normal" | "everything";

export const ACTIVITY_CHOICES: readonly { key: ChatActivity; title: string; about: string }[] = [
  { key: "quiet", title: "Quiet", about: "Just the activity line above the message box. Answers arrive with nothing extra on them." },
  { key: "normal", title: "Normal", about: "The activity line, plus a small “Thought for 12s ›” chip on each answer to see what it did." },
  { key: "everything", title: "Everything", about: "Today’s full card with every step, in the chat. Kept in a reserved space so it doesn’t bounce." },
];

/** A kept choice, as far as it can be read: anything else is Normal. */
export const activityOf = (raw: unknown): ChatActivity => ACTIVITY_CHOICES.find((c) => c.key === raw)?.key ?? "normal";
