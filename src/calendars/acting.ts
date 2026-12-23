import type { Act, Calendar, EventChange, EventFields, Occurrence, Scope, Which } from "./api";

// The changes Desk asks of the hub for an event, worked out without React:
// which occurrences of a repeating event each one is for, and the series
// a connected calendar's occurrence belongs to.

export const SCOPE_NAMES: Readonly<Record<Scope, string>> = { this: "This event", following: "This and following", all: "All events" };

/** Whether `o` can be changed on the screen: an event of a calendar you
 *  can write to, other than a calendar link's. */
export const changeable = (o: Pick<Occurrence, "editable">, calendar: Calendar | undefined): calendar is Calendar =>
  !!calendar && calendar.writable && calendar.source.kind !== "ics" && o.editable;

/** The calendars a new event can go on. */
export const writableOf = (calendars: readonly Calendar[]): Calendar[] => calendars.filter((c) => c.writable && c.source.kind !== "ics");

/** Which occurrences of a repeating event a change can be for: Google
 *  can't change "this and following". */
export const scopesFor = (calendar: Calendar): Scope[] => (calendar.source.kind === "google" ? ["this", "all"] : ["this", "following", "all"]);

/** Which occurrences of a repeating event can be moved: every occurrence
 *  of an Apple Calendar event is moved in Calendar itself. */
export const moveScopesFor = (calendar: Calendar): Scope[] => scopesFor(calendar).filter((s) => s !== "all" || calendar.source.kind !== "mac");

const target = (o: Occurrence) => ({ calendar: o.calendar, event: o.id, ...(o.series ? { series: o.series } : {}) });

const which = (o: Occurrence, scope: Scope): Which => ({
  ...(o.recurring ? { scope, ...(o.occurrence ? { occurrence: o.occurrence } : {}) } : {}),
  ...(o.revision === undefined ? {} : { revision: o.revision }),
});

export const creating = (calendar: string, fields: EventFields): Act => ({ create: { calendar, ...fields } });

export const updating = (o: Occurrence, fields: Omit<EventChange, keyof Which>, scope: Scope = "this"): Act => ({
  update: { ...target(o), ...fields, ...which(o, scope) },
});

export const deleting = (o: Occurrence, scope: Scope = "this"): Act => ({ delete: { ...target(o), ...which(o, scope) } });
