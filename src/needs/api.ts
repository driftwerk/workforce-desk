import { hubCall } from "../hub/client";
import type { HubRef } from "../hub/net";
import type { FormGiven, FormQuestion } from "../hub/types";

// What waits on you, as the hub that keeps your boss's items lists it
// (Needs you): each item its card, its state and its channel. A hub that
// keeps them says `desk.needs_you` on its link, and `notices_changed`
// whenever one is added, popped up or settled.

/** What a hub that keeps your Needs you list says on its link. */
export const NEEDS_FEATURE = "desk.needs_you";

/** What kind of thing waits on you. */
export type NeedKind = "decision" | "approval" | "followup" | "promise" | "stalled" | "email" | "message" | "invite" | "ticket";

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
  /** The session it is about, when one waits on it: what Open shows;
   *  absent otherwise, and from older hubs. */
  session?: string;
  /** The card of an agent's grouped asks it is: deciding them settles it. */
  approval?: { batch: string; card: string; since: string };
  /** The plan revision waiting on your go-ahead it is: deciding it settles it. */
  plan?: { id: string; revision: number };
  /** The agent's request to talk to another it is: deciding it settles it. */
  talk?: { id: string };
  /** The Slack message an agent drafted for you it is: sending it or not
   *  settles it. */
  draft?: { id: string };
  /** Moves when what it asks does; absent from older hubs. */
  revision?: string;
  /** A form: the questions it asks, answered together. */
  questions?: FormQuestion[];
}

/** What can be done with an item. */
export type NeedAct = { act: "answer"; answer: string } | { act: "answer"; questions: readonly FormGiven[] } | { act: "snooze"; until: Snooze } | { act: "wake" | "dismiss" | "delegate" | "done" | "undo" };

/** Your Needs you list on hub `hub`. */
export const needsOf = (hub: HubRef) => ({
  /** Every item waiting on you, and those settled lately, in the hub's
   *  order: blocking first, then follow-ups, snoozed last. */
  list: async (): Promise<Need[]> => (await hubCall<{ items: Need[] }>(hub, "GET", "/api/desk/needs-you")).items,
  /** Does `act` with item `id`: the item as it stands after. With the
   *  `revision` the person read, nothing is done to one that has moved on. */
  act: async (id: string, act: NeedAct & { revision?: string }): Promise<Need> => {
    const { act: name, ...body } = act;
    return (await hubCall<{ item: Need }>(hub, "POST", `/api/desk/needs-you/${encodeURIComponent(id)}/${name}`, body)).item;
  },
});

/** What a hub whose Needs you sources you can set says on its link. */
export const NEEDS_SOURCES_FEATURE = "desk.needs_you.sources";

/** Where Needs you looks for what waits on you. */
export type NeedsFrom = "sessions" | "agents" | "email" | "slack" | "calendar" | "promises" | "tickets";

/** How loudly a source's items reach you: a popup now (and reminders),
 *  only the morning roundup, or only the list. */
export type Loudness = "right_away" | "roundup" | "ask";

/** Which of a source's items count; each source takes only some. */
export interface Scope {
  accounts: string[];
  people: string[];
  dms: boolean;
  mentions: boolean;
  channels: string[];
  boards: string[];
}

/** One source, as you set it. */
export interface SourceSetting {
  from: NeedsFrom;
  enabled: boolean;
  loudness: Loudness;
  scope: Scope;
}

/** What changes of a source; a list replaces the list. */
export type SourceChange = Partial<Pick<SourceSetting, "enabled" | "loudness"> & Scope>;

/** Where your Needs you list on hub `hub` looks. */
export const sourcesOf = (hub: HubRef) => ({
  /** Every source, in the hub's order. */
  list: async (): Promise<SourceSetting[]> => (await hubCall<{ sources: SourceSetting[] }>(hub, "GET", "/api/desk/needs-you/sources")).sources,
  /** Changes `from`: the source as it is now, or the hub's refusal thrown
   *  in its words. */
  set: async (from: NeedsFrom, change: SourceChange): Promise<SourceSetting> =>
    (await hubCall<{ source: SourceSetting }>(hub, "PUT", `/api/desk/needs-you/sources/${from}`, change)).source,
});
