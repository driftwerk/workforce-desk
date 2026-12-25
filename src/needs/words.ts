import type { Loudness, NeedKind, NeedsFrom, Snooze } from "./api";

/** What each kind of item is called on its card, its popup and its row. */
export const KIND_LABEL: Record<NeedKind, string> = {
  decision: "Decision",
  approval: "Approval",
  followup: "Follow-up",
  promise: "Your promise",
  stalled: "Left unfinished",
  email: "Email",
  message: "Slack message",
  invite: "Invitation",
  ticket: "Ticket",
};

/** `v` when it names a kind of item. */
export const needKindOf = (v: unknown): NeedKind | undefined => (typeof v === "string" && Object.hasOwn(KIND_LABEL, v) ? (v as NeedKind) : undefined);

/** How long each snooze puts an item off, as its menu says it. */
export const SNOOZES: { until: Snooze; label: string }[] = [
  { until: "hour", label: "1 hour" },
  { until: "tomorrow", label: "Until tomorrow" },
  { until: "week", label: "Next week" },
];

/** When a snoozed item is back: its weekday and time. */
export const backAt = (iso: string): string => new Date(iso).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" });

/** What each source is called in Settings → Needs you, and what it is. */
export const SOURCE_WORDS: Record<NeedsFrom, { name: string; what: string }> = {
  sessions: { name: "Sessions", what: "Questions your sessions ask, approvals they wait on, and work they leave unfinished." },
  agents: { name: "Agents", what: "What your boss and other agents ask you." },
  email: { name: "Email", what: "Only mail that asks something of you, never newsletters or receipts." },
  slack: { name: "Slack", what: "Messages that ask something of you." },
  calendar: { name: "Calendar", what: "Invitations that wait on your answer." },
  promises: { name: "Promises", what: "What you said you would do, once it is due." },
  tickets: { name: "Tickets", what: "Tickets that wait on you." },
};

/** What each loudness is called. */
export const LOUDNESS_WORDS: Record<Loudness, string> = {
  right_away: "Pop up now",
  roundup: "Morning roundup only",
  ask: "Only in the list",
};
