import type { DeskBatch } from "../chat/types";
import { hubCall } from "../hub/client";
import type { HubRef } from "../hub/net";

// Your calendars, as the hub Desk runs keeps them: Desk calendars, Google
// calendars of your connected accounts, the computer's own (carried
// by Desk), iCloud's by password and calendar links, each with its
// colour slot and whether it is shown, and the saved views over them. A hub
// that keeps them says `desk.calendars` on its link, and `calendars_changed`
// whenever one of them, or an event on a Desk calendar, changes. Changes
// made on the screen go through `act`: at once on a Desk calendar, after
// your go-ahead on a card on any other, each with Undo for a while.

export const CALENDARS_FEATURE = "desk.calendars";

/** A colour slot, 1 to 8: slot n is the theme's `--series{n}`. */
export type Colour = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;

export const COLOURS: readonly Colour[] = [1, 2, 3, 4, 5, 6, 7, 8];

export type Source =
  | { kind: "desk" }
  | { kind: "google"; account: string; calendar: string }
  | { kind: "ics"; url: string; every_secs: number }
  | { kind: "mac"; source: string; calendar: string }
  | { kind: "caldav"; account: string; calendar: string };

export interface Calendar {
  id: string;
  name: string;
  colour: Colour;
  shown: boolean;
  writable: boolean;
  position: number;
  source: Source;
  /** Where it comes from, in words: "Google · Work". */
  where: string;
  /** The aside's heading it is listed under. */
  group: string;
  problem?: string;
}

export interface SavedView {
  id: string;
  name: string;
  calendars: string[];
}

export interface Listing {
  calendars: Calendar[];
  views: SavedView[];
  sources: { mac: boolean; caldav: boolean };
}

/** A timed event's instants (RFC3339), or an all-day event's floating dates
 *  with `until` exclusive. */
export type When = { start: string; end: string; zone?: string } | { date: string; until: string };

export interface Attendee {
  email: string;
  name?: string;
  response?: string;
}

export interface Occurrence {
  key: string;
  calendar: string;
  id: string;
  occurrence?: string;
  /** The series a connected calendar's occurrence is of. */
  series?: string;
  title: string;
  when: When;
  location?: string;
  notes?: string;
  busy: boolean;
  recurring: boolean;
  attendees?: Attendee[];
  link?: string;
  editable: boolean;
  revision?: number;
  /** Where else it is, in the hub's words. */
  also?: string;
  /** The other calendars it is on, shown once for all of them. */
  elsewhere?: string[];
}

export interface Problem {
  calendar: string;
  said: string;
}

export interface Window {
  occurrences: Occurrence[];
  problems: Problem[];
  cut: boolean;
}

export interface Slot {
  start: string;
  end: string;
}

export interface GoogleCalendar {
  id: string;
  name: string;
  colour: Colour;
  writable: boolean;
  primary: boolean;
  /** Ours, when it is already added. */
  added?: string;
}

export interface GoogleAccount {
  account: string;
  email?: string;
  problem?: string;
  calendars: GoogleCalendar[];
}

/** Whether Desk may see the computer's own calendars. */
export type MacAccess = "granted" | "writeOnly" | "denied" | "restricted" | "notAsked";

export interface MacCalendar {
  id: string;
  name: string;
  /** Its account in the computer's Calendar app: "iCloud", an address. */
  source: string;
  kind: "icloud" | "google" | "exchange" | "caldav" | "subscribed" | "local" | "birthdays" | "other";
  colour: Colour;
  writable: boolean;
  /** Ours, when it is already added. */
  added?: string;
}

export interface MacListing {
  access: MacAccess;
  calendars: MacCalendar[];
}

export interface ICloudCalendar {
  id: string;
  name: string;
  colour: Colour;
  writable: boolean;
  added?: string;
}

/** One Apple ID connected by app-specific password, and its calendars. */
export interface ICloudAccount {
  account: string;
  problem?: string;
  calendars: ICloudCalendar[];
}

/** Every Apple ID you connected. */
export interface ICloud {
  accounts: ICloudAccount[];
}

/** A calendar of another source added by its id there. */
interface Picked {
  calendar: string;
  name?: string;
  colour?: Colour;
}

export type NewCalendar =
  | { desk: { name: string; colour: Colour } }
  | { google: { account: string } & Picked }
  | { ics: { url: string; name: string; every_secs: number } }
  | { mac: Picked }
  | { caldav: { account?: string } & Picked };

export interface CalendarChange {
  name?: string;
  colour?: Colour;
  shown?: boolean;
}

export interface Ask {
  from: string;
  to: string;
  zone: string;
  view?: string;
}

export interface FreeAsk extends Ask {
  minutes: number;
  day_start?: string;
  day_end?: string;
  weekends?: boolean;
  /** Only these calendars, by id, shown or not. */
  calendars?: string[];
  /** Teammates by address, whose Google free/busy counts too. */
  people?: string[];
  /** The Google account their free/busy is read through. */
  account?: string;
}

/** A busy time of yours, from one of your calendars. */
export interface Busy extends Slot {
  title: string;
  calendar: string;
}

/** A teammate's busy times, or why Google couldn't say them. */
export interface Teammate {
  email: string;
  busy: Slot[];
  problem?: string;
}

/** Free time found: the slots, the working hours the hub used, your busy
 *  times and each teammate's. */
export interface FreeAnswer {
  slots: Slot[];
  day_start: string;
  day_end: string;
  busy: Busy[];
  teammates: Teammate[];
  problems: Problem[];
}

export interface EventFields {
  title: string;
  when: When;
  notes?: string;
  location?: string;
  busy?: boolean;
  rrule?: string;
}

export type Scope = "this" | "following" | "all";

export interface EventChange extends Partial<EventFields> {
  scope?: Scope;
  occurrence?: string;
  revision?: number;
}

export interface Which {
  scope?: Scope;
  occurrence?: string;
  revision?: number;
}

/** A new event: a hold is busy and titled as one, with no guests; on a
 *  Google calendar, `invite` sends invitations. */
export type NewEvent = Omit<EventFields, "title"> & { title?: string; calendar: string; invite?: string[]; hold?: boolean };

/** A change made on the screen to an event of any calendar you can write to. */
export type Act =
  | { create: NewEvent }
  | { update: EventChange & { calendar: string; event: string; series?: string } }
  | { delete: Which & { calendar: string; event: string; series?: string } };

/** Made at once, with whether it can be taken back, or asked on a card first. */
export type ActAnswer = { done: { act: string; undo: boolean } } | { asking: { act: string; batch: DeskBatch } };

export type ActState = "asking" | "done" | "refused" | "failed" | "undone";

export interface Acted {
  id: string;
  state: ActState;
  said?: string | null;
  /** Until when it can be taken back, while it can. */
  undo_until?: string | null;
}

export type ViewFields = Pick<SavedView, "name" | "calendars">;

const BASE = "/api/desk/calendars";
const at = (...parts: string[]): string => [BASE, ...parts.map(encodeURIComponent)].join("/");
const query = (q: Record<string, string | undefined>): string => {
  const kept = Object.entries(q).filter((e): e is [string, string] => e[1] !== undefined);
  return kept.length ? `?${new URLSearchParams(kept).toString()}` : "";
};

/** Your calendars on hub `hub`. */
export const calendarsOf = (hub: HubRef) => ({
  list: (): Promise<Listing> => hubCall<Listing>(hub, "GET", BASE),
  add: async (body: NewCalendar): Promise<Calendar> => (await hubCall<{ calendar: Calendar }>(hub, "POST", BASE, body)).calendar,
  change: async (id: string, body: CalendarChange): Promise<Calendar> => (await hubCall<{ calendar: Calendar }>(hub, "PATCH", at(id), body)).calendar,
  remove: async (id: string): Promise<void> => void (await hubCall(hub, "DELETE", at(id))),
  google: async (): Promise<GoogleAccount[]> => (await hubCall<{ accounts: GoogleAccount[] }>(hub, "GET", at("google"))).accounts,
  mac: (): Promise<MacListing> => hubCall<MacListing>(hub, "GET", at("mac")),
  icloud: (): Promise<ICloud> => hubCall<ICloud>(hub, "GET", at("icloud")),
  connectIcloud: (body: { apple_id: string; password: string }): Promise<ICloud> => hubCall<ICloud>(hub, "POST", at("icloud"), body),
  disconnectIcloud: (account: string): Promise<ICloud> => hubCall<ICloud>(hub, "DELETE", `${at("icloud")}${query({ account })}`),
  events: ({ from, to, zone, view }: Ask): Promise<Window> => hubCall<Window>(hub, "GET", `${at("events")}${query({ from, to, zone, view })}`),
  free: (body: FreeAsk): Promise<FreeAnswer> => hubCall<FreeAnswer>(hub, "POST", at("free"), body),
  act: (body: Act): Promise<ActAnswer> => hubCall<ActAnswer>(hub, "POST", at("act"), body),
  acted: async (id: string): Promise<Acted> => (await hubCall<{ act: Acted }>(hub, "GET", at("acts", id))).act,
  undo: (id: string): Promise<ActAnswer> => hubCall<ActAnswer>(hub, "POST", at("acts", id, "undo")),
  addView: async (body: ViewFields): Promise<SavedView> => (await hubCall<{ view: SavedView }>(hub, "POST", at("views"), body)).view,
  changeView: async (id: string, body: ViewFields): Promise<SavedView> =>
    (await hubCall<{ view: SavedView }>(hub, "PATCH", at("views", id), body)).view,
  removeView: async (id: string): Promise<void> => void (await hubCall(hub, "DELETE", at("views", id))),
});
