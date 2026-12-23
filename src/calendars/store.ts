import { create } from "zustand";
import { useChat } from "../chat/store";
import type { HubAccount } from "../chat/types";
import { HubError } from "../hub/client";
import { invoke } from "../platform";
import { useDesk } from "../hub/store";
import { useUi } from "../shell/ui";
import { plainError } from "../ui/plainError";
import {
  CALENDARS_FEATURE,
  calendarsOf,
  type Calendar,
  type CalendarChange,
  type EventFields,
  type GoogleAccount,
  type ICloud,
  type Listing,
  type MacAccess,
  type MacListing,
  type NewCalendar,
  type Occurrence,
  type SavedView,
  type Slot,
  type ViewFields,
  type Window,
} from "./api";
import { daysShown, step, todayIn, windowOf, type Day, type Mode } from "./layout";

// Your calendars on the hub Desk runs, as Desk shows them: the list and the
// saved views (read when the hub's link opens and whenever it says they
// changed), and the events of each window looked at, kept by view and
// window so going back to one shows it at once while it is read again.

export type Pane = "google" | "ics" | "new" | "mac" | "caldav";

interface CalendarsState {
  listed: boolean;
  calendars: Calendar[];
  views: SavedView[];
  sources: Listing["sources"];
  /** The saved view open, or null for Everything. */
  open: string | null;
  mode: Mode;
  anchor: Day;
  free: boolean;
  windows: Record<string, Window>;
  slots: Record<string, Slot[]>;
  /** Why the window shown couldn't be read, in words. */
  problem: string | null;
  /** The add sheet, open on this pane. */
  adding: Pane | null;
}

export const viewerZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

const initial = (): CalendarsState => ({
  listed: false,
  calendars: [],
  views: [],
  sources: { mac: false, caldav: false },
  open: null,
  mode: "week",
  anchor: todayIn(Date.now(), viewerZone()),
  free: false,
  windows: {},
  slots: {},
  problem: null,
  adding: null,
});

export const useCalendars = create<CalendarsState>(initial);

export const READ_EVERY_MS = 60_000;
export const FREE_MINUTES = 60;
/** How many windows are kept to go back to. */
const KEPT_WINDOWS = 24;

/** The hub Desk runs, when it keeps calendars. */
export const calendarsHub = (s: { hubs: readonly HubAccount[]; hubFeatures: Record<string, ReadonlySet<string>> }): HubAccount | undefined =>
  s.hubs.find((h) => h.local && s.hubFeatures[h.id]?.has(CALENDARS_FEATURE));

const api = () => {
  const hub = calendarsHub(useChat.getState());
  if (!hub) throw new Error("Calendars need Desk’s own hub, which isn’t running just now.");
  return calendarsOf(hub);
};

/** What the view shows now: its days, and the window asked for them. */
export const shownNow = (s: Pick<CalendarsState, "mode" | "anchor" | "open">, zone: string) => {
  const days = daysShown(s.mode, s.anchor);
  const window = windowOf(days, zone);
  return { days, ask: { ...window, zone, ...(s.open ? { view: s.open } : {}) }, key: `${s.open ?? ""}|${window.from}|${window.to}|${zone}` };
};

const without = <T>(all: Record<string, T>, key: string): Record<string, T> => {
  const { [key]: _gone, ...rest } = all;
  return rest;
};

const keep = <T>(all: Record<string, T>, key: string, value: T): Record<string, T> => ({
  ...Object.fromEntries(Object.entries(without(all, key)).slice(-(KEPT_WINDOWS - 1))),
  [key]: value,
});

/** The calendars a view shows: Everything's every calendar, a saved
 *  view's own. */
export const calendarsIn = (s: Pick<CalendarsState, "calendars" | "views" | "open">): Calendar[] => {
  const view = s.views.find((v) => v.id === s.open);
  return view ? s.calendars.filter((c) => view.calendars.includes(c.id)) : s.calendars;
};

/** The events of the calendars ticked of `calendars`. */
export const shownOccurrences = (occurrences: readonly Occurrence[], calendars: readonly Calendar[]): Occurrence[] => {
  const ticked = new Set(calendars.filter((c) => c.shown).map((c) => c.id));
  return occurrences.filter((o) => ticked.has(o.calendar));
};

/** Reads the list and the saved views again. */
export async function readCalendars(): Promise<void> {
  const listing = await api().list();
  useCalendars.setState((s) => ({
    listed: true,
    calendars: [...listing.calendars].sort((a, b) => a.position - b.position),
    views: listing.views,
    sources: listing.sources,
    open: s.open && listing.views.some((v) => v.id === s.open) ? s.open : null,
  }));
}

/** The latest read asked of each window: an answer to an older one is
 *  dropped, so a slow read never puts back what a newer one replaced. */
const latest = new Map<string, number>();
let reads = 0;

/** Reads the window shown again, and its free time while that is asked for. */
export async function readWindow(): Promise<void> {
  const s = useCalendars.getState();
  const { ask, key } = shownNow(s, viewerZone());
  const read = ++reads;
  latest.set(key, read);
  const stillShown = () => shownNow(useCalendars.getState(), viewerZone()).key === key;
  try {
    const calendars = api();
    const [window, slots] = await Promise.all([
      calendars.events(ask),
      s.free ? calendars.free({ ...ask, minutes: FREE_MINUTES }).catch((e: unknown) => plainError(e)) : null,
    ]);
    if (latest.get(key) !== read) return;
    useCalendars.setState((now) => ({
      windows: keep(now.windows, key, window),
      ...(slots === null ? {} : { slots: Array.isArray(slots) ? keep(now.slots, key, slots) : without(now.slots, key) }),
      ...(stillShown() ? { problem: typeof slots === "string" ? slots : null } : {}),
    }));
  } catch (e) {
    if (latest.get(key) === read && stillShown()) useCalendars.setState({ problem: plainError(e) });
  } finally {
    if (latest.get(key) === read) latest.delete(key);
  }
}

const readListed = (): Promise<void> => readCalendars().catch((e: unknown) => console.warn("couldn’t read your calendars:", e));

/** Reads the list and the window shown again. */
export async function readAll(): Promise<void> {
  await Promise.all([readListed(), readWindow()]);
}

/** The hub said your calendars changed: the list again, and the window
 *  when Calendars is open. */
export async function calendarsMoved(hub: HubAccount): Promise<void> {
  if (calendarsHub(useChat.getState())?.id !== hub.id) return;
  await (useDesk.getState().view === "calendars" ? readAll() : readListed());
}

/** Opens Calendars on a saved view, or on Everything. */
export function openCalendars(view: string | null): void {
  useCalendars.setState({ open: view });
  useUi.getState().closeSettings();
  useDesk.getState().setView("calendars");
}

/** Opens the add sheet in Calendars, on `pane`. */
export function openAdding(pane: Pane = "google"): void {
  useUi.getState().closeSettings();
  useDesk.getState().setView("calendars");
  useCalendars.setState({ adding: pane });
}

export const closeAdding = (): void => useCalendars.setState({ adding: null });

export const setMode = (mode: Mode): void => useCalendars.setState((s) => ({ mode, free: s.free && (mode === "day" || mode === "week") }));
export const goBy = (by: -1 | 1): void => useCalendars.setState((s) => ({ anchor: step(s.mode, s.anchor, by) }));
export const goTo = (anchor: Day): void => useCalendars.setState({ anchor });
export const goToday = (): void => goTo(todayIn(Date.now(), viewerZone()));

/** Turns Find a free time on or off: it draws on the day and week grids,
 *  so a month or the agenda turns into the week. */
export const toggleFree = (): void => {
  useCalendars.setState((s) => (s.free ? { free: false } : { free: true, mode: s.mode === "day" ? "day" : "week" }));
  void readWindow();
};

const replaced = (c: Calendar) => (s: CalendarsState) => ({ calendars: s.calendars.map((x) => (x.id === c.id ? c : x)) });

/** Shows or hides a calendar: at once here, then on the hub. What the hub
 *  answers is taken only while the tick is still as it was asked to be. */
export async function setShown(id: string, shown: boolean): Promise<void> {
  const was = useCalendars.getState().calendars.find((c) => c.id === id);
  if (!was) return;
  const whileAsked = (c: Calendar) => (s: CalendarsState) => ({ calendars: s.calendars.map((x) => (x.id === id && x.shown === shown ? c : x)) });
  useCalendars.setState(replaced({ ...was, shown }));
  try {
    useCalendars.setState(whileAsked(await api().change(id, { shown })));
  } catch (e) {
    useCalendars.setState(whileAsked(was));
    throw e;
  }
  await readWindow();
}

export async function changeCalendar(id: string, change: CalendarChange): Promise<void> {
  useCalendars.setState(replaced(await api().change(id, change)));
}

/** Your Google accounts the boss can use, and their calendars. */
export const googleAccounts = (): Promise<GoogleAccount[]> => api().google();

/** Whether Desk may see this computer's own calendars, as its native side
 *  tells: "unsupported" where it has none to see. Never asks the person. */
export type ThisMac = MacAccess | "unsupported";

export const macAccess = (): Promise<ThisMac> => invoke<ThisMac>("calendar_access").catch(() => "unsupported" as const);

/** Asks the person to let Desk see the computer's own calendars, only
 *  when they never were: what they said. */
export const allowMac = (): Promise<ThisMac> => invoke<ThisMac>("calendar_allow");

/** The computer's own calendars, as Desk carries them for the hub. */
export const macCalendars = (): Promise<MacListing> => api().mac();

/** Every Apple ID you connected, and its calendars. */
export const icloudAccounts = (): Promise<ICloud> => api().icloud();

/** Connects an Apple ID with an app-specific password, which the hub keeps
 *  in your vault beside any other: every Apple ID's calendars. */
export const connectIcloud = (appleId: string, password: string): Promise<ICloud> => api().connectIcloud({ apple_id: appleId, password });

/** Forgets one Apple ID's password: the Apple IDs left. */
export const disconnectIcloud = (account: string): Promise<ICloud> => api().disconnectIcloud(account);

export async function addCalendar(body: NewCalendar): Promise<Calendar> {
  const made = await api().add(body);
  await readAll();
  return made;
}

export async function removeCalendar(id: string): Promise<void> {
  await api().remove(id);
  useCalendars.setState((s) => ({ calendars: s.calendars.filter((c) => c.id !== id), views: s.views.map((v) => ({ ...v, calendars: v.calendars.filter((c) => c !== id) })) }));
  await readWindow();
}

/** Adds an event to a Desk calendar: the occurrence the hub made. */
export async function createEvent(calendar: string, fields: EventFields): Promise<Occurrence> {
  const made = await api().create(calendar, fields);
  await readWindow();
  return made;
}

const which = (o: Pick<Occurrence, "recurring" | "occurrence">) => (o.recurring && o.occurrence ? { scope: "this" as const, occurrence: o.occurrence } : {});

/** Changes an event of a Desk calendar. One changed meanwhile reads the
 *  window again, and the hub's words are thrown. */
export async function updateEvent(o: Occurrence, fields: EventFields): Promise<void> {
  try {
    await api().update(o.calendar, o.id, { ...fields, ...which(o), revision: o.revision });
  } catch (e) {
    if (e instanceof HubError && (e.status === 409 || e.status === 404)) await readWindow();
    throw e;
  }
  await readWindow();
}

export async function deleteEvent(o: Pick<Occurrence, "calendar" | "id" | "recurring" | "occurrence">): Promise<void> {
  await api().delete(o.calendar, o.id, which(o));
  await readWindow();
}

/** Brings back one occurrence of a repeating Desk event deleted on its own. */
export async function restoreOccurrence(o: Pick<Occurrence, "calendar" | "id" | "occurrence">): Promise<void> {
  if (!o.occurrence) return;
  await api().restore(o.calendar, o.id, o.occurrence);
  await readWindow();
}

const tickedIds = (): string[] =>
  useCalendars
    .getState()
    .calendars.filter((c) => c.shown)
    .map((c) => c.id);

/** Saves the calendars ticked in Everything as a view, and opens it. */
export async function saveView(name: string): Promise<void> {
  const view = await api().addView({ name, calendars: tickedIds() });
  useCalendars.setState((s) => ({ views: [...s.views, view], open: view.id }));
}

/** Renames a saved view, or gives it other calendars. */
export async function changeView(id: string, change: Partial<ViewFields>): Promise<void> {
  const was = useCalendars.getState().views.find((v) => v.id === id);
  if (!was) return;
  const view = await api().changeView(id, { name: change.name ?? was.name, calendars: change.calendars ?? was.calendars });
  useCalendars.setState((s) => ({ views: s.views.map((v) => (v.id === id ? view : v)) }));
}

/** Makes a saved view the calendars ticked now. */
export const viewFromTicked = (id: string): Promise<void> => changeView(id, { calendars: tickedIds() });

export async function removeView(id: string): Promise<void> {
  await api().removeView(id);
  useCalendars.setState((s) => ({ views: s.views.filter((v) => v.id !== id), open: s.open === id ? null : s.open }));
}

/** For a test: forget what was read. */
export const resetCalendars = (): void => useCalendars.setState(initial(), true);
