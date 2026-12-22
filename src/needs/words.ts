import type { NeedKind } from "./api";

/** What each kind of item is called on its card, its popup and its row. */
export const KIND_LABEL: Record<NeedKind, string> = {
  decision: "Decision",
  approval: "Approval",
  followup: "Follow-up",
  promise: "Your promise",
  stalled: "Left unfinished",
  email: "Email",
};

/** `v` when it names a kind of item. */
export const needKindOf = (v: unknown): NeedKind | undefined => (typeof v === "string" && Object.hasOwn(KIND_LABEL, v) ? (v as NeedKind) : undefined);

/** When a snoozed item is back: its weekday and time. */
export const backAt = (iso: string): string => new Date(iso).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" });
