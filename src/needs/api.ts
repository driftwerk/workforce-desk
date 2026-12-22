import { hubCall } from "../hub/client";
import type { HubRef } from "../hub/net";

// What waits on you, as the hub that keeps your boss's items lists it
// (Needs you): each item its card, its state and its channel. A hub that
// keeps them says `desk.needs_you` on its link, and `notices_changed`
// whenever one is added, popped up or settled.

/** What a hub that keeps your Needs you list says on its link. */
export const NEEDS_FEATURE = "desk.needs_you";

/** What kind of thing waits on you. */
export type NeedKind = "decision" | "approval" | "followup" | "promise" | "stalled" | "email";

/** Where it stands: waiting, put off, or settled and how. */
export type NeedState = "open" | "snoozed" | "answered" | "dismissed" | "delegated" | "done" | "resolved";

/** How long a snooze puts it off. */
export type Snooze = "hour" | "tomorrow" | "week";

/** One answer it offers, what happens if you pick it, and whether Desk
 *  suggests it. */
export interface Choice {
  label: string;
  then?: string;
  suggested: boolean;
}

/** One item of your Needs you list, as its hub shows it. */
export interface Need {
  id: string;
  /** The boss that keeps it, by agent id. */
  boss: string;
  kind: NeedKind;
  state: NeedState;
  /** Work waits on it. */
  blocking: boolean;
  title: string;
  what: string;
  why?: string;
  holdingUp?: string;
  /** Who it is from, in words. */
  source?: string;
  since: string;
  choices: Choice[];
  /** Something only you can do: Done settles it, not an answer. */
  forYou: boolean;
  snoozedUntil?: string;
  settledAt?: string;
  /** What came of it, once settled. */
  result?: string;
  /** How it was settled can be taken back. */
  undo: boolean;
  /** The row of its boss's DM its channel is the thread on, once its card
   *  is there. */
  anchor?: string;
  /** Its channel's name. */
  channel: string;
}

/** What can be done with an item. */
export type NeedAct = { act: "answer"; answer: string } | { act: "snooze"; until: Snooze } | { act: "wake" | "dismiss" | "delegate" | "done" | "undo" };

/** Your Needs you list on hub `hub`. */
export const needsOf = (hub: HubRef) => ({
  /** Every item waiting on you, and those settled lately, in the hub's
   *  order: blocking first, then follow-ups, snoozed last. */
  list: async (): Promise<Need[]> => (await hubCall<{ items: Need[] }>(hub, "GET", "/api/desk/needs-you")).items,
  /** Does `act` with item `id`: the item as it stands after. */
  act: async (id: string, act: NeedAct): Promise<Need> => {
    const { act: name, ...body } = act;
    return (await hubCall<{ item: Need }>(hub, "POST", `/api/desk/needs-you/${encodeURIComponent(id)}/${name}`, body)).item;
  },
});
