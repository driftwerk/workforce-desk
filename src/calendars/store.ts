import { create } from "zustand";
import { useChat } from "../chat/store";
import type { HubAccount } from "../chat/types";
import { HubError } from "../hub/client";
import { invoke, listen, subscribe } from "../platform";
import { useDesk } from "../hub/store";
import { useUi } from "../shell/ui";
import { plainError } from "../ui/plainError";
import type { DeskBatch } from "../chat/types";
import {
  CALENDARS_FEATURE,
  calendarsOf,
  type Act,
  type ActAnswer,
  type Acted,
  type Calendar,
  type CalendarChange,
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
  type When,
  type Window,
} from "./api";
import { daysShown, step, todayIn, windowOf, type Day, type Mode } from "./layout";

// Your calendars on the hub Desk runs, as Desk shows them: the list and the
// saved views (read when the hub's link opens and whenever it says they
// changed), and the events of each window looked at, kept by view and
// window so going back to one shows it at once while it is read again.
// A change made on the screen shows at once and goes back if the hub
// refuses it; one waiting for your go-ahead shows its card, and what
// became of it once the hub says your calendars changed.

export type Pane = "google" | "ics" | "new" | "mac" | "caldav";

/** What was just done, in words: the change to take back, where it can be,
 *  and the card asking for your go-ahead, while it asks. */
export interface Notice {
  said: string;
  undo: string | null;
  card?: DeskBatch;
}

/** A change waiting for your go-ahead: the occurrence it moved, and what
 *  is said once it is made. */
interface Asking {
  key?: string;
  done: string;
}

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
  /** Where events moved on the screen show until the hub has them, by key. */
  moved: Record<string, When>;
  asking: Record<string, Asking>;
  notice: Notice | null;
  /** How many times the hub said your calendars changed: what's drawn of
   *  them elsewhere, as a free-time card, reads again when it moves. */
  seen: number;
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
  moved: {},
  asking: {},
  notice: null,
  seen: 0,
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

/** The events on any of the calendars ticked of `calendars`. */
export const shownOccurrences = (occurrences: readonly Occurrence[], calendars: readonly Calendar[]): Occurrence[] => {
  const ticked = new Set(calendars.filter((c) => c.shown).map((c) => c.id));
  return occurrences.filter((o) => [o.calendar, ...(o.elsewhere ?? [])].some((id) => ticked.has(id)));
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
      s.free
        ? calendars
            .free({ ...ask, minutes: FREE_MINUTES })
            .then((found) => found.slots)
            .catch((e: unknown) => plainError(e))
        : null,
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

/** The hub said your calendars changed: the list again, the window when
 *  Calendars is open, and what became of the changes asked. */
export async function calendarsMoved(hub: HubAccount): Promise<void> {
  if (calendarsHub(useChat.getState())?.id !== hub.id) return;
  useCalendars.setState((s) => ({ seen: s.seen + 1 }));
  await Promise.all([useDesk.getState().view === "calendars" ? readAll() : readListed(), settleAsked()]);
}

/** Opens Calendars on a saved view, or on Everything. */
export function openCalendars(view: string | null): void {
  useCalendars.setState({ open: view });
  useUi.getState().closeSettings();
  useDesk.getState().setView("calendars");
}

/** Opens Calendars on Everything, on the week of `day` with Find a free
 *  time on. */
export function openFreeOn(day: Day): void {
  useCalendars.setState({ open: null, anchor: day, mode: "week", free: true });
  useUi.getState().closeSettings();
  useDesk.getState().setView("calendars");
  void readWindow();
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

/** Runs `f` each time Desk's native side says the computer's own calendars,
 *  or Desk's access to them, changed; the cleanup stops it. */
export const onMacChanged = (f: () => void): (() => void) => subscribe(listen("mac-calendars-changed", f));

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

export const setNotice = (notice: Notice | null): void => useCalendars.setState({ notice });

const unmoved = (key: string | undefined) => (s: CalendarsState) => ({ moved: key ? without(s.moved, key) : s.moved });

/** What the hub answered a change, said: made, or its card. */
const told = (answer: ActAnswer, how: Asking): void => {
  if ("done" in answer) return setNotice({ said: how.done, undo: answer.done.undo ? answer.done.act : null });
  const { act, batch } = answer.asking;
  useCalendars.setState((s) => ({ asking: { ...s.asking, [act]: how }, notice: { said: `Waiting for your go-ahead: ${how.done.charAt(0).toLowerCase()}${how.done.slice(1)}`, undo: null, card: batch } }));
};

/** Makes a change from the screen. An event moved shows where it went at
 *  once, and goes back if the hub refuses; one changed meanwhile reads the
 *  window again, and the hub's words are thrown. */
export async function change(act: Act, how: Asking & { when?: When }): Promise<void> {
  const { key, when, done } = how;
  if (key && when) useCalendars.setState((s) => ({ moved: { ...s.moved, [key]: when } }));
  let answer: ActAnswer;
  try {
    answer = await api().act(act);
  } catch (e) {
    useCalendars.setState(unmoved(key));
    if (e instanceof HubError && (e.status === 409 || e.status === 404)) await readWindow();
    throw e;
  }
  if ("done" in answer) {
    await readWindow();
    useCalendars.setState(unmoved(key));
  }
  told(answer, { key, done });
}

/** Takes back the change `id`: at once on a Desk calendar, else asked on
 *  a card as it was. */
export async function undoChange(id: string): Promise<void> {
  const answer = await api().undo(id);
  if ("done" in answer) {
    await readWindow();
    return setNotice(null);
  }
  told(answer, { done: "Taken back." });
}

/** Where the change `id` stands: null once the hub has forgotten it, and
 *  undefined while it can't be read. */
const stateOf = (id: string): Promise<Acted | null | undefined> =>
  api()
    .acted(id)
    .catch((e: unknown) => (e instanceof HubError && e.status === 404 ? null : undefined));

/** Reads where each change asked stands, and says how those that ended
 *  went: made, said no to, or not made. */
export async function settleAsked(): Promise<void> {
  const asked = Object.entries(useCalendars.getState().asking);
  if (!asked.length) return;
  const read = await Promise.all(asked.map(async ([id, how]) => ({ id, how, acted: await stateOf(id) })));
  const ended = read.filter(({ acted }) => acted !== undefined && acted?.state !== "asking");
  if (!ended.length) return;
  await readWindow();
  useCalendars.setState((s) => ({
    asking: ended.reduce((all, { id }) => without(all, id), s.asking),
    moved: ended.reduce((all, { how }) => (how.key ? without(all, how.key) : all), s.moved),
  }));
  const last = ended[ended.length - 1]!;
  setNotice(
    last.acted?.state === "done"
      ? { said: [last.how.done, last.acted.said].filter(Boolean).join(" "), undo: last.acted.undo_until ? last.id : null }
      : { said: last.acted?.said ?? "It wasn’t made.", undo: null },
  );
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
