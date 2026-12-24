import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { HubAccount } from "../chat/types";
import { HubError } from "../hub/client";
import type { Act, ActState, Busy, Calendar, GoogleAccount, ICloud, Listing, MacListing, Occurrence, SavedView, Slot, Teammate } from "./api";
import type { Pane } from "./store";

vi.mock("../restore/boot", () => ({ deskState: { get: () => undefined, set: () => undefined, setSoon: () => undefined, remove: () => undefined, watch: () => () => undefined } }));

const asked = vi.hoisted(() => ({ written: [] as string[], sent: [] as string[] }));

/** Desk's native side: whether it may see this Mac's calendars, what it
 *  was asked, what the person is still answering, and who listens for its
 *  word that the calendars changed. */
const native = vi.hoisted(() => ({
  access: "notAsked",
  says: "granted",
  calls: [] as [string, unknown][],
  answering: null as Promise<void> | null,
  listeners: new Map<string, () => void>(),
}));
vi.mock("../platform", async (original) => ({
  ...(await original<typeof import("../platform")>()),
  invoke: vi.fn(async (cmd: string, args?: unknown) => {
    native.calls.push([cmd, args]);
    if (cmd === "calendar_access") return native.access;
    if (cmd !== "calendar_allow") return undefined;
    await native.answering;
    if (native.access === "notAsked") native.access = native.says;
    return native.access;
  }),
  listen: vi.fn(async (event: string, f: () => void) => {
    native.listeners.set(event, f);
    return () => native.listeners.delete(event);
  }),
}));

const WRONG_PASSWORD = "Apple didn't accept that Apple ID and app-specific password. Check them, or make a new app-specific password.";
vi.mock("../ui/askDesk", async (original) => ({
  ...(await original<typeof import("../ui/askDesk")>()),
  writeToDesk: (text: string) => (asked.written.push(text), true),
  askDeskTo: (text: string) => (asked.sent.push(text), true),
}));

interface Kept {
  act: Act;
  state: ActState;
  said?: string;
  before?: Occurrence[];
}

/** The hub's calendars for tests, answering the routes as the hub does: a
 *  change made with an old revision is refused with a 409, one to a
 *  connected calendar waits for `decide`, and a saved view is always given
 *  whole. */
class CalendarsHub {
  calendars: Calendar[] = [];
  views: SavedView[] = [];
  events: Occurrence[] = [];
  acts = new Map<string, Kept>();
  google: GoogleAccount[] = [];
  sources: Listing["sources"] = { mac: false, caldav: false };
  mac: MacListing = { access: "notAsked", calendars: [] };
  /** Why this Mac's calendars can't be listed just now. */
  macDown: string | null = null;
  icloud: ICloud = { accounts: [] };
  slots: Slot[] = [];
  busy: Busy[] = [];
  teammates: Teammate[] = [];
  /** Whether where a change stands can't be read just now. */
  actsDown = false;
  calls: { method: string; path: string; body?: unknown }[] = [];
  private next = 0;
  private apply(act: Act): void {
    const [kind, spec] = Object.entries(act)[0] as [keyof Act & string, Record<string, unknown>];
    const { calendar, event, series: _series, scope, occurrence, revision, ...fields } = spec;
    if (kind === "create") {
      this.events.push(occ(`e-${++this.next}`, { calendar: calendar as string, ...fields, editable: true, revision: 1 }));
      return;
    }
    const at = scope === "this" ? occurrence : undefined;
    const found = this.events.find((o) => o.id === event && (!at || o.occurrence === at));
    if (!found) throw new HubError(404, "That event is gone.");
    if (revision !== undefined && revision !== found.revision) throw new HubError(409, "It changed meanwhile; here it is now.");
    if (kind === "delete") this.events = this.events.filter((o) => (at ? o !== found : o.id !== event));
    else Object.assign(found, fields, { revision: (found.revision ?? 1) + 1 });
  }
  /** Makes or keeps a change: at once on a Desk calendar, else asked. */
  private act(act: Act): unknown {
    const calendar = this.calendars.find((c) => c.id === Object.values(act)[0].calendar);
    if (!calendar) throw new HubError(404, "There’s no such calendar of yours.");
    const id = `act-${++this.next}`;
    if (calendar.source.kind !== "desk") {
      this.acts.set(id, { act, state: "asking" });
      return { asking: { act: id, batch: { id: `batch-${id}`, since: "2026-12-22T10:00:00Z", card: `card-${id}` } } };
    }
    const before = structuredClone(this.events);
    this.apply(act);
    this.acts.set(id, { act, state: "done", before });
    return { done: { act: id, undo: true } };
  }
  /** The person's go-ahead for the change `id`, or not. */
  decide(id: string, go: boolean): void {
    const kept = this.acts.get(id)!;
    if (!go) return void Object.assign(kept, { state: "refused", said: "You said no to it, so it wasn’t made." });
    const before = structuredClone(this.events);
    this.apply(kept.act);
    Object.assign(kept, { state: "done", before });
  }
  answer(method: string, path: string, body?: unknown): unknown {
    this.calls.push({ method, path, body });
    const [route] = path.split("?");
    const parts = route!.replace(/^\/api\/desk\//, "").split("/").map(decodeURIComponent);
    if (parts[0] === "connections") return { connectors: [{ id: "google", name: "Google", signIn: "app", signInReady: true, app: "ready", connections: [], usedBy: [], fields: [] }] };
    const [, a, b] = parts;
    const b_ = (body ?? {}) as Record<string, unknown>;
    if (!a) {
      if (method === "GET") return structuredClone({ calendars: this.calendars, views: this.views, sources: this.sources });
      const [kind, spec] = Object.entries(b_)[0] as [string, { name?: string; colour?: number; calendar?: string }];
      const made = cal(`new-${++this.next}`, { name: spec.name ?? spec.calendar ?? "", colour: (spec.colour ?? 1) as Calendar["colour"], source: { kind } as Calendar["source"] });
      this.calendars.push(made);
      return { calendar: made };
    }
    if (a === "google") return { accounts: this.google };
    if (a === "mac") {
      if (this.macDown) throw new HubError(400, this.macDown);
      return structuredClone(this.mac);
    }
    if (a === "icloud") {
      if (method === "DELETE") {
        const gone = new URLSearchParams(path.split("?")[1]).get("account");
        this.icloud = { accounts: this.icloud.accounts.filter((x) => x.account !== gone) };
      }
      if (method === "POST") {
        if (b_.password !== "abcd-efgh-ijkl-mnop") throw new HubError(400, WRONG_PASSWORD);
        this.icloud = {
          accounts: [...this.icloud.accounts, { account: b_.apple_id as string, calendars: [{ id: "/cal/home/", name: "Home", colour: 3, writable: true }] }],
        };
      }
      return structuredClone(this.icloud);
    }
    if (a === "events") return { occurrences: structuredClone(this.events.filter((o) => this.calendars.find((x) => x.id === o.calendar)?.shown)), problems: [], cut: false };
    if (a === "free") return structuredClone({ slots: this.slots, day_start: "09:00", day_end: "17:00", busy: this.busy, teammates: this.teammates, problems: [] });
    if (a === "act") return this.act(b_ as Act);
    if (a === "acts") {
      if (this.actsDown) throw new HubError(503, "The hub is busy.");
      const kept = this.acts.get(b!);
      if (!kept) throw new HubError(404, "There’s no such change of yours.");
      if (method === "GET") return { act: { id: b, state: kept.state, said: kept.said ?? null, undo_until: kept.state === "done" ? "2026-12-22T10:10:00Z" : null } };
      if (kept.state !== "done" || !kept.before) throw new HubError(404, "It’s too late to take that back.");
      this.events = kept.before;
      kept.state = "undone";
      return { done: { act: b, undo: false } };
    }
    if (a === "views") {
      if (method === "POST") {
        const view = { id: `v-${++this.next}`, ...(b_ as { name: string; calendars: string[] }) };
        this.views.push(view);
        return { view };
      }
      const view = this.views.find((v) => v.id === b)!;
      if (method === "DELETE") {
        this.views = this.views.filter((v) => v !== view);
        return { removed: true };
      }
      if (typeof b_.name !== "string" || !Array.isArray(b_.calendars)) throw new HubError(422, "missing field");
      Object.assign(view, b_);
      return { view };
    }
    const calendar = this.calendars.find((x) => x.id === a);
    if (!calendar) throw new HubError(404, "There’s no such calendar of yours.");
    if (method === "DELETE") {
      this.calendars = this.calendars.filter((x) => x !== calendar);
      return { removed: true };
    }
    Object.assign(calendar, b_);
    return { calendar: { ...calendar } };
  }
}

const hubs = vi.hoisted(() => new Map<string, CalendarsHub>());
vi.mock("../hub/client", async (original) => ({
  ...(await original<typeof import("../hub/client")>()),
  hubCall: vi.fn(async (hub: { id: string }, method: string, path: string, body?: unknown) => hubs.get(hub.id)!.answer(method, path, body)),
}));

const { useChat } = await import("../chat/store");
const { useHost } = await import("../shell/host");
const { useDesk } = await import("../hub/store");
const { useOverview } = await import("../overview/store");
const { CALENDARS_FEATURE } = await import("./api");
const store = await import("./store");
const { CalendarsSection } = await import("./CalendarsSection");
const { CalendarsView, countText } = await import("./CalendarsView");
const { grouped } = await import("./Aside");
const { askAbout, webLink } = await import("./EventPopover");
const { HOUR_PX } = await import("./WeekGrid");
const HOUR = HOUR_PX.cozy;
const { useThemeStore } = await import("../theme/store");
const { BUILTIN } = await import("../theme/builtin");
const { FreeCard } = await import("./FreeCard");
const { conversationDirective } = await import("../rooms/directives");

const local = { id: "me", url: "http://me", label: "This computer", local: true } as HubAccount;
const remote = { id: "dw", url: "http://dw", label: "DW", local: false } as HubAccount;
let hub: CalendarsHub;
const settled = () => act(async () => new Promise((r) => setTimeout(r, 0)));

function cal(id: string, over: Partial<Calendar> = {}): Calendar {
  return { id, name: id, colour: 1, shown: true, writable: false, position: 0, source: { kind: "desk" }, where: "Desk calendar", group: "Desk", ...over };
}
function occ(key: string, over: Partial<Occurrence> = {}): Occurrence {
  return { key, calendar: "work", id: key, title: key, when: { start: "2026-12-22T11:00:00Z", end: "2026-12-22T12:00:00Z" }, busy: true, recurring: false, editable: false, ...over };
}

const WORK = cal("work", { name: "Work", colour: 2, source: { kind: "google", account: "work", calendar: "primary" }, where: "Google · Work", group: "Google · Work", position: 1 });
const PLANS = cal("plans", { name: "Plans", colour: 3, writable: true, where: "Desk calendar", group: "Desk", position: 0 });
const HOLIDAYS = cal("hols", {
  name: "UK holidays",
  colour: 4,
  source: { kind: "ics", url: "https://example.org/uk.ics", every_secs: 86400 },
  where: "Calendar link (.ics), read-only",
  group: "Subscribed",
  position: 2,
  problem: "Last updated 3 days ago.",
});

beforeAll(() => void vi.stubEnv("TZ", "Europe/London"));

beforeEach(() => {
  hub = new CalendarsHub();
  hubs.set("me", hub);
  hubs.set("dw", new CalendarsHub());
  store.resetCalendars();
  asked.written = [];
  asked.sent = [];
  native.access = "notAsked";
  native.says = "granted";
  native.calls = [];
  native.answering = null;
  native.listeners.clear();
  useHost.setState({ platform: "macos" });
  hub.calendars = [{ ...WORK }, { ...PLANS }, { ...HOLIDAYS }];
  hub.events = [
    occ("Dentist", { calendar: "work" }),
    occ("Launch", { calendar: "plans", editable: true, revision: 1, when: { start: "2026-12-23T09:00:00Z", end: "2026-12-23T10:00:00Z" }, notes: "Ship it." }),
    occ("Christmas Day", { calendar: "hols", when: { date: "2026-12-25", until: "2026-12-26" } }),
  ];
  useChat.setState({ hubs: [local, remote], hubFeatures: { me: new Set([CALENDARS_FEATURE]), dw: new Set([CALENDARS_FEATURE]) } });
  useDesk.setState({ view: "calendars" });
  useOverview.setState({ manager: { agentId: "desk", level: "suggest" } } as never);
  store.useCalendars.setState({ anchor: "2026-12-22" });
});

afterEach(() => cleanup());

const shown = async () => {
  await store.readCalendars();
  render(<CalendarsView />);
  await settled();
};
const eventsAsked = () => hub.calls.filter((c) => c.path.startsWith("/api/desk/calendars/events"));
const changes = () => hub.calls.filter((c) => c.path === "/api/desk/calendars/act");
const weekly = (day: string) =>
  occ(`plans/standup/${day}`, {
    calendar: "plans",
    id: "standup",
    title: "Standup",
    occurrence: `2026-12-${day}T09:30:00Z`,
    recurring: true,
    editable: true,
    revision: 4,
    when: { start: `2026-12-${day}T09:30:00Z`, end: `2026-12-${day}T09:45:00Z` },
  });

describe("the store", () => {
  it("keeps calendars of the hub Desk runs only, in their order", async () => {
    expect(store.calendarsHub(useChat.getState())?.id).toBe("me");
    useChat.setState({ hubFeatures: { me: new Set(), dw: new Set([CALENDARS_FEATURE]) } });
    expect(store.calendarsHub(useChat.getState())).toBeUndefined();
    useChat.setState({ hubFeatures: { me: new Set([CALENDARS_FEATURE]) } });
    await store.readCalendars();
    expect(store.useCalendars.getState().calendars.map((c) => c.id)).toEqual(["plans", "work", "hols"]);
  });

  it("reads again when the hub says they changed, and the window while Calendars is open", async () => {
    await store.calendarsMoved(remote);
    expect(hub.calls).toEqual([]);
    await store.calendarsMoved(local);
    expect(hub.calls.map((c) => c.path.split("?")[0])).toEqual(["/api/desk/calendars", "/api/desk/calendars/events"]);
    useDesk.setState({ view: "rooms" });
    hub.calls = [];
    await store.calendarsMoved(local);
    expect(hub.calls.map((c) => c.path)).toEqual(["/api/desk/calendars"]);
  });

  it("asks for the window in the viewer's zone, of the view open", async () => {
    store.useCalendars.setState({ open: "v1" });
    await store.readWindow();
    const asks = new URLSearchParams(eventsAsked()[0]!.path.split("?")[1]);
    expect(Object.fromEntries(asks)).toEqual({ from: "2026-12-21T00:00:00.000Z", to: "2026-12-28T00:00:00.000Z", zone: "Europe/London", view: "v1" });
  });

  it("keeps each window looked at, so going back shows it at once", async () => {
    await store.readCalendars();
    await store.readWindow();
    const first = store.shownNow(store.useCalendars.getState(), "Europe/London").key;
    store.goBy(1);
    hub.events = [];
    await store.readWindow();
    store.goBy(-1);
    const back = store.shownNow(store.useCalendars.getState(), "Europe/London").key;
    expect(back).toBe(first);
    expect(store.useCalendars.getState().windows[back]?.occurrences.map((o) => o.key)).toEqual(["Dentist", "Launch", "Christmas Day"]);
    expect(Object.keys(store.useCalendars.getState().windows)).toHaveLength(2);
  });

  it("says in words why a window couldn't be read, and keeps what it had", async () => {
    await store.readWindow();
    vi.spyOn(hub, "answer").mockImplementationOnce(() => {
      throw new HubError(400, "Ask for at most 92 days at a time.");
    });
    await store.readWindow();
    const s = store.useCalendars.getState();
    expect(s.problem).toBe("Ask for at most 92 days at a time.");
    expect(Object.values(s.windows)[0]?.occurrences).toHaveLength(3);
  });

  it("drops a read answered after a newer one of the same window", async () => {
    const answers: ((w: unknown) => void)[] = [];
    const later = () => new Promise((r) => answers.push(r));
    vi.spyOn(hub, "answer").mockImplementationOnce(later).mockImplementationOnce(later);
    const older = store.readWindow();
    const newer = store.readWindow();
    answers[1]!({ occurrences: [occ("New")], problems: [], cut: false });
    await newer;
    answers[0]!({ occurrences: [occ("Old")], problems: [], cut: false });
    await older;
    expect(Object.values(store.useCalendars.getState().windows)[0]?.occurrences.map((o) => o.key)).toEqual(["New"]);
  });

  it("says why a window couldn't be read only while that window is shown", async () => {
    let fail: (e: unknown) => void = () => undefined;
    vi.spyOn(hub, "answer").mockImplementationOnce(() => new Promise((_, no) => (fail = no)));
    const read = store.readWindow();
    store.goBy(1);
    fail(new HubError(500, "The hub fell over."));
    await read;
    expect(store.useCalendars.getState().problem).toBeNull();
  });

  it("keeps the events read when free time can't be found, says why, and draws no old free time", async () => {
    hub.slots = [{ start: "2026-12-22T14:00:00Z", end: "2026-12-22T15:00:00Z" }];
    store.useCalendars.setState({ free: true });
    await store.readWindow();
    expect(Object.values(store.useCalendars.getState().slots)[0]).toHaveLength(1);
    const answer = hub.answer.bind(hub);
    vi.spyOn(hub, "answer").mockImplementation((method, path, body) => {
      if (path.endsWith("/free")) throw new HubError(400, "Ask for at least 15 minutes.");
      return answer(method, path, body);
    });
    await store.readWindow();
    const s = store.useCalendars.getState();
    expect(Object.values(s.windows)[0]?.occurrences).toHaveLength(3);
    expect(s.problem).toBe("Ask for at least 15 minutes.");
    expect(s.slots).toEqual({});
  });

  it("groups calendars under where they come from, and counts them", () => {
    expect(grouped([PLANS, WORK, cal("rota", { group: "Google · Work" })]).map((g) => [g.group, g.calendars.length])).toEqual([
      ["Desk", 1],
      ["Google · Work", 2],
    ]);
    expect(countText([PLANS, WORK, { ...HOLIDAYS, shown: false }])).toBe("2 calendars from 2 places");
    expect(countText([PLANS])).toBe("1 calendar from 1 place");
  });
});

describe("the sidebar", () => {
  it("lists Everything, each saved view and adding one, and opens a view", async () => {
    hub.views = [{ id: "v1", name: "Work only", calendars: ["work"] }];
    await store.readCalendars();
    useDesk.setState({ view: "rooms" });
    render(<CalendarsSection />);
    const list = screen.getByRole("list", { name: "Calendars" });
    expect(within(list).getAllByRole("button", { name: /^(Everything|Work only|\+ Add or new calendar)$/ }).map((b) => b.textContent)).toEqual([
      "Everything",
      "Work only",
      "+ Add or new calendar",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Work only" }));
    expect(useDesk.getState().view).toBe("calendars");
    expect(store.useCalendars.getState().open).toBe("v1");
    fireEvent.click(screen.getByRole("button", { name: "+ Add or new calendar" }));
    expect(store.useCalendars.getState().adding).toBe("google");
  });

  it("renames, refills and deletes a saved view from its menu", async () => {
    hub.views = [{ id: "v1", name: "Work only", calendars: ["work"] }];
    await store.readCalendars();
    render(<CalendarsSection />);
    fireEvent.click(screen.getByRole("button", { name: "Work only options" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Rename/ }));
    fireEvent.change(screen.getByLabelText("Rename Work only"), { target: { value: "Work" } });
    fireEvent.keyDown(screen.getByLabelText("Rename Work only"), { key: "Enter" });
    await settled();
    expect(hub.calls.at(-1)).toEqual({ method: "PATCH", path: "/api/desk/calendars/views/v1", body: { name: "Work", calendars: ["work"] } });
    fireEvent.click(screen.getByRole("button", { name: "Work options" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /ticked now/ }));
    await settled();
    expect(hub.calls.at(-1)?.body).toEqual({ name: "Work", calendars: ["plans", "work", "hols"] });
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Work options" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Delete view/ }));
    fireEvent.click(screen.getByRole("button", { name: "Delete view" }));
    await settled();
    expect(store.useCalendars.getState().views).toEqual([]);
  });

  it("is hidden while the hub Desk runs keeps no calendars", () => {
    useChat.setState({ hubFeatures: { dw: new Set([CALENDARS_FEATURE]) } });
    const { container } = render(<CalendarsSection />);
    expect(container.textContent).toBe("");
  });
});

describe("the view", () => {
  it("is a screen of the main area, under the top bar as a Board is", async () => {
    await shown();
    const main = screen.getByRole("main", { name: "Calendars" });
    expect(main.classList).toContain("screen");
    expect(within(main).getByRole("heading", { name: "Everything" }).closest("header")?.classList).toContain("screen-head");
    expect(within(main).getByRole("complementary", { name: "Your calendars" }).classList).toContain("screen-side");
  });

  it("shows the week with its range, events and all-day row, then the month and the agenda", async () => {
    await shown();
    expect(screen.getByRole("heading", { name: "Everything" })).toBeTruthy();
    expect(screen.getByText("21–27 Dec 2026 · 3 calendars from 3 places")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Dentist, 11:00 to 12:00, Work" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Christmas Day, All day, UK holidays" }).className).toContain("cal-allday-chip");
    fireEvent.click(screen.getByRole("radio", { name: "Month" }));
    await settled();
    expect(screen.getByText("December 2026 · 3 calendars from 3 places")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add an event on Fri 25 December" })).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "Agenda" }));
    await settled();
    const thursday = screen.getByRole("region", { name: "Wed 23 December" });
    expect(thursday.textContent).toContain("09:00–10:00");
    expect(thursday.textContent).toContain("Launch");
    fireEvent.click(screen.getByRole("radio", { name: "Day" }));
    await settled();
    expect(screen.getByText("Tue 22 Dec 2026 · 3 calendars from 3 places")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Next day" }));
    expect(screen.getByText("Wed 23 Dec 2026 · 3 calendars from 3 places")).toBeTruthy();
  });

  it("reads the list and the window as it opens", async () => {
    render(<CalendarsView />);
    await settled();
    expect(hub.calls.map((c) => c.path.split("?")[0]).sort()).toEqual(["/api/desk/calendars", "/api/desk/calendars/events"]);
    expect(screen.getByText("21–27 Dec 2026 · 3 calendars from 3 places")).toBeTruthy();
  });

  it("reads again every minute and on focus while open, and not once closed", async () => {
    vi.useFakeTimers();
    try {
      const view = render(<CalendarsView />);
      await act(async () => vi.advanceTimersByTimeAsync(0));
      const paths = () => hub.calls.map((c) => c.path.split("?")[0]);
      hub.calls = [];
      await act(async () => vi.advanceTimersByTimeAsync(store.READ_EVERY_MS));
      expect(paths().sort()).toEqual(["/api/desk/calendars", "/api/desk/calendars/events"]);
      hub.calls = [];
      await act(async () => {
        window.dispatchEvent(new Event("focus"));
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(paths().sort()).toEqual(["/api/desk/calendars", "/api/desk/calendars/events"]);
      view.unmount();
      hub.calls = [];
      window.dispatchEvent(new Event("focus"));
      await vi.advanceTimersByTimeAsync(store.READ_EVERY_MS * 2);
      expect(hub.calls).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("moves round the aside's month with the arrow keys, one Tab stop for its days", async () => {
    await shown();
    const month = screen.getByRole("region", { name: "December 2026" });
    const stops = within(month)
      .getAllByRole("button")
      .filter((b) => b.className === "cal-mini-day" && b.tabIndex === 0);
    expect(stops.map((b) => b.getAttribute("aria-label"))).toEqual(["Tue 22 December"]);
    fireEvent.keyDown(stops[0]!, { key: "ArrowDown" });
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Tue 29 December");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Tue 5 January");
    expect(screen.getByRole("region", { name: "January 2027" })).toBeTruthy();
    fireEvent.keyDown(document.activeElement!, { key: "Home" });
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Mon 4 January");
    fireEvent.click(document.activeElement!);
    expect(store.useCalendars.getState().anchor).toBe("2027-01-04");
  });

  it("hides a calendar's events at once when it is unticked, and tells the hub", async () => {
    await shown();
    fireEvent.click(screen.getByRole("checkbox", { name: "Show Work" }));
    expect(screen.queryByRole("button", { name: /^Dentist/ })).toBeNull();
    await settled();
    expect(hub.calls.find((c) => c.method === "PATCH")).toEqual({ method: "PATCH", path: "/api/desk/calendars/work", body: { shown: false } });
    expect(screen.getByText("21–27 Dec 2026 · 2 calendars from 2 places")).toBeTruthy();
  });

  it("puts each calendar under where it comes from, with what is wrong with it", async () => {
    await shown();
    const subscribed = screen.getByRole("region", { name: "Subscribed" });
    expect(subscribed.textContent).toContain("UK holidays");
    expect(subscribed.textContent).toContain("read-only");
    expect(subscribed.textContent).toContain("Last updated 3 days ago.");
  });

  it("shows only a saved view's calendars, and saves the ticked ones as a view", async () => {
    await shown();
    fireEvent.click(screen.getByRole("button", { name: /Save the ticked ones/ }));
    fireEvent.change(screen.getByLabelText("View name"), { target: { value: "Work only" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await settled();
    expect(hub.calls.find((c) => c.path === "/api/desk/calendars/views")?.body).toEqual({ name: "Work only", calendars: ["plans", "work", "hols"] });
    act(() => store.useCalendars.setState({ views: [{ id: "v9", name: "Work only", calendars: ["work"] }], open: "v9" }));
    await settled();
    expect(screen.getByRole("heading", { name: "Work only" })).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: "Show Plans" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Launch/ })).toBeNull();
  });
});

describe("event details", () => {
  it("say when it is and where it is from, and hand a question to Desk", async () => {
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Dentist, 11:00 to 12:00, Work" }));
    const pop = screen.getByRole("dialog", { name: "Event details" });
    expect(pop.textContent).toContain("Tue 22 Dec · 11:00–12:00");
    expect(within(pop).getByRole("list", { name: "Calendar" }).textContent).toBe("WorkGoogle");
    expect(within(pop).queryByRole("button", { name: "Edit" })).toBeNull();
    fireEvent.click(within(pop).getByRole("button", { name: "Ask Desk" }));
    expect(asked.written).toEqual(["About “Dentist” (Tue 22 Dec · 11:00–12:00, on my Work calendar): "]);
    expect(screen.queryByRole("dialog", { name: "Event details" })).toBeNull();
    expect(askAbout(occ("x"), undefined, "Europe/London")).toBe("About “x” (Tue 22 Dec · 11:00–12:00): ");
  });

  it("say where else it is, when the hub says", async () => {
    hub.events = [occ("Dentist", { calendar: "work", also: "Also on this Mac" })];
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Dentist, 11:00 to 12:00, Work" }));
    expect(screen.getByRole("dialog", { name: "Event details" }).textContent).toContain("Also on this Mac");
  });

  it("change a Desk calendar's event with its revision, sending its time only when that changed, and say when it changed meanwhile", async () => {
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Launch, 09:00 to 10:00, Plans" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Launch day" } });
    hub.events.find((o) => o.id === "Launch")!.revision = 2;
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await settled();
    expect(screen.getByRole("alert").textContent).toContain("It changed meanwhile");
    expect(changes().at(-1)?.body).toEqual({
      update: {
        calendar: "plans",
        event: "Launch",
        title: "Launch day",
        revision: 1,
      },
    });
  });

  it("delete a Desk calendar's event, and Undo puts it back", async () => {
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Launch, 09:00 to 10:00, Plans" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await settled();
    expect(changes().at(-1)?.body).toEqual({ delete: { calendar: "plans", event: "Launch", revision: 1 } });
    expect(screen.queryByRole("button", { name: /^Launch/ })).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("Deleted from Plans.");
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Undo" }).disabled).toBe(true);
    await settled();
    expect(hub.calls.filter((c) => c.path.endsWith("/undo"))).toHaveLength(1);
    expect(hub.calls.at(-2)).toMatchObject({ method: "POST", path: "/api/desk/calendars/acts/act-1/undo" });
    expect(screen.getByRole("button", { name: "Launch, 09:00 to 10:00, Plans" })).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("show a changed event as it is now after a stale save", async () => {
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Launch, 09:00 to 10:00, Plans" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Launch day" } });
    Object.assign(hub.events.find((o) => o.id === "Launch")!, { revision: 2, title: "Launch party" });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await settled();
    expect(screen.getByRole("alert").textContent).toContain("It changed meanwhile");
    expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("Launch party");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await settled();
    expect(changes().at(-1)?.body).toMatchObject({ update: { title: "Launch party", revision: 2 } });
    expect(screen.queryByRole("dialog", { name: "Event details" })).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("Changed in Plans.");
  });

  it("show an event changed elsewhere as it is now while it is being changed", async () => {
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Launch, 09:00 to 10:00, Plans" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Launch day" } });
    Object.assign(hub.events.find((o) => o.id === "Launch")!, { revision: 2, title: "Launch party" });
    await act(() => store.readWindow());
    expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("Launch party");
    expect(screen.getByRole("alert").textContent).toBe("It changed meanwhile; here it is now.");
  });

  it("say so when the event went meanwhile", async () => {
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Dentist, 11:00 to 12:00, Work" }));
    hub.events = hub.events.filter((o) => o.id !== "Dentist");
    await act(() => store.readWindow());
    expect(screen.getByRole("dialog", { name: "Event details" }).textContent).toContain("This event isn’t here any more");
  });

  it("keep each occurrence of a repeating event apart, and change or delete only the ones picked", async () => {
    hub.events = [weekly("22"), weekly("23"), weekly("24")];
    await shown();
    const all = screen.getAllByRole("button", { name: "Standup, 09:30 to 09:45, Plans" });
    expect(all).toHaveLength(3);
    fireEvent.click(all[1]!);
    expect(all[1]!.getAttribute("aria-pressed")).toBe("true");
    expect(all[0]!.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    const which = screen.getByRole("radiogroup", { name: "Which of its events" });
    expect(within(which).getAllByRole("radio").map((r) => r.textContent)).toEqual(["This event", "This and following", "All events"]);
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Standup, late" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await settled();
    expect(changes().at(-1)?.body).toMatchObject({
      update: { calendar: "plans", event: "standup", title: "Standup, late", scope: "this", occurrence: "2026-12-23T09:30:00Z", revision: 4 },
    });
    fireEvent.click(screen.getAllByRole("button", { name: /^Standup/ })[0]!);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("radio", { name: "This and following" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await settled();
    expect(changes().at(-1)?.body).toEqual({ delete: { calendar: "plans", event: "standup", scope: "following", occurrence: "2026-12-22T09:30:00Z", revision: 4 } });
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await settled();
    expect(screen.getAllByRole("button", { name: /^Standup/ })).toHaveLength(3);
  });

  it("open only a web page as the event's link", () => {
    expect(webLink("https://meet.example/abc")).toBe("https://meet.example/abc");
    expect(webLink("javascript:alert(1)")).toBeNull();
    expect(webLink("file:///etc/passwd")).toBeNull();
    expect(webLink("not a link")).toBeNull();
    expect(webLink(undefined)).toBeNull();
  });

  it("close with Escape", async () => {
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Dentist, 11:00 to 12:00, Work" }));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Event details" })).toBeNull();
  });
});

describe("a new event", () => {
  it("is added to a Desk calendar at once, and Undo takes it back", async () => {
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "+ New event" }));
    const form = screen.getByRole("dialog", { name: "New event" });
    expect(within(form).getByRole("radio", { name: /Plans/ }).getAttribute("aria-checked")).toBe("true");
    expect(within(form).queryByRole("radio", { name: /Work/ })).toBeNull();
    expect(within(form).queryByRole("radio", { name: /UK holidays/ })).toBeNull();
    expect(form.textContent).toContain("A Desk calendar: saves straight away.");
    fireEvent.change(within(form).getByLabelText("Title"), { target: { value: "Retro" } });
    fireEvent.change(within(form).getByLabelText("From day"), { target: { value: "2026-12-24" } });
    fireEvent.change(within(form).getByLabelText("From time"), { target: { value: "14:00" } });
    fireEvent.change(within(form).getByLabelText("To day"), { target: { value: "2026-12-24" } });
    fireEvent.change(within(form).getByLabelText("To time"), { target: { value: "15:00" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    await settled();
    expect(changes()[0]?.body).toEqual({
      create: { calendar: "plans", title: "Retro", when: { start: "2026-12-24T14:00:00.000Z", end: "2026-12-24T15:00:00.000Z", zone: "Europe/London" } },
    });
    expect(screen.queryByRole("dialog", { name: "New event" })).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("Added to Plans.");
    expect(screen.getByRole("button", { name: "Retro, 14:00 to 15:00, Plans" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await settled();
    expect(screen.queryByRole("button", { name: /^Retro/ })).toBeNull();
  });

  it("goes on a Google calendar you can write to once you let it, on a card", async () => {
    hub.calendars = [{ ...WORK, writable: true }, { ...PLANS }];
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "+ New event" }));
    const form = screen.getByRole("dialog", { name: "New event" });
    fireEvent.click(within(form).getByRole("radio", { name: /Work/ }));
    expect(form.textContent).toContain("Asks you first, then saves to Google · Work.");
    fireEvent.change(within(form).getByLabelText("Title"), { target: { value: "Retro" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    await settled();
    expect(changes()[0]?.body).toMatchObject({ create: { calendar: "work", title: "Retro" } });
    expect(document.querySelector(".cal-asking")?.textContent).toContain("Waiting for your go-ahead: added to Work.");
    expect(hub.events.some((o) => o.title === "Retro")).toBe(false);
    hub.decide("act-1", true);
    await act(() => store.calendarsMoved(local));
    expect(document.querySelector(".cal-asking")).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("Added to Work.");
    expect(screen.getByRole("button", { name: /^Retro/ })).toBeTruthy();
  });

  it("starts from an empty slot clicked in the week, and from a day in the month", async () => {
    await shown();
    const columns = document.querySelectorAll(".cal-week-col");
    fireEvent.click(columns[1]!, { clientY: 10 * HOUR + 10 });
    expect(screen.getByRole("dialog", { name: "New event" }).textContent).toContain("New event · Tue 22 Dec");
    expect((screen.getByLabelText("From time") as HTMLInputElement).value).toBe("10:00");
    expect(document.querySelector(".cal-ghost")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Focus" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "All day" }));
    expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("Focus");
    expect(screen.queryByLabelText("From time")).toBeNull();
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.click(screen.getByRole("radio", { name: "Month" }));
    await settled();
    fireEvent.click(screen.getByRole("button", { name: "Add an event on Thu 24 December" }));
    expect(screen.getByRole("dialog", { name: "New event" }).textContent).toContain("New event · Thu 24 Dec");
  });

  it("offers to start a Desk calendar when there is none to add it to", async () => {
    hub.calendars = [{ ...WORK }, { ...HOLIDAYS }];
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "+ New event" }));
    fireEvent.click(screen.getByRole("button", { name: "New Desk calendar" }));
    expect(store.useCalendars.getState().adding).toBe("new");
  });
});

describe("dragging an event", () => {
  const drag = (el: Element, dy: number, grip = false) => {
    fireEvent.pointerDown(grip ? el.querySelector(".cal-event-grip")! : el, { button: 0, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(window, { clientX: 0, clientY: dy });
    fireEvent.pointerUp(window, { clientX: 0, clientY: dy });
  };

  it("moves it at once, and the hub makes it", async () => {
    await shown();
    drag(screen.getByRole("button", { name: "Launch, 09:00 to 10:00, Plans" }), HOUR);
    expect(screen.getByRole("button", { name: "Launch, 10:00 to 11:00, Plans" })).toBeTruthy();
    await settled();
    expect(changes()[0]?.body).toEqual({
      update: { calendar: "plans", event: "Launch", when: { start: "2026-12-23T10:00:00.000Z", end: "2026-12-23T11:00:00.000Z" }, revision: 1 },
    });
    expect(screen.getByRole("button", { name: "Launch, 10:00 to 11:00, Plans" })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain("Moved Launch.");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("makes it longer by its bottom edge, snapped to quarter hours", async () => {
    await shown();
    drag(screen.getByRole("button", { name: "Launch, 09:00 to 10:00, Plans" }), 20, true);
    await settled();
    expect(changes()[0]?.body).toMatchObject({ update: { when: { start: "2026-12-23T09:00:00.000Z", end: "2026-12-23T10:15:00.000Z" } } });
  });

  it("goes back where it was when the hub refuses it", async () => {
    await shown();
    hub.events.find((o) => o.id === "Launch")!.revision = 2;
    hub.events.find((o) => o.id === "Launch")!.title = "Launch party";
    drag(screen.getByRole("button", { name: "Launch, 09:00 to 10:00, Plans" }), HOUR);
    await settled();
    expect(screen.getByRole("button", { name: "Launch party, 09:00 to 10:00, Plans" })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain("It changed meanwhile");
  });

  it("stays a click when it barely moves, and can't drag what you can't change", async () => {
    await shown();
    const dentist = screen.getByRole("button", { name: "Dentist, 11:00 to 12:00, Work" });
    expect(dentist.getAttribute("data-movable")).toBeNull();
    drag(dentist, HOUR);
    await settled();
    expect(changes()).toEqual([]);
    const launch = screen.getByRole("button", { name: "Launch, 09:00 to 10:00, Plans" });
    drag(launch, 2);
    fireEvent.click(launch);
    expect(screen.getByRole("dialog", { name: "Event details" })).toBeTruthy();
    expect(changes()).toEqual([]);
  });

  it("moves it to another day in the month", async () => {
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ width: 100, height: 80 } as DOMRect);
    await shown();
    fireEvent.click(screen.getByRole("radio", { name: "Month" }));
    await settled();
    const chip = screen.getByRole("button", { name: /^Launch/ });
    fireEvent.pointerDown(chip, { button: 0, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(window, { clientX: 210, clientY: 85 });
    fireEvent.pointerUp(window, { clientX: 210, clientY: 85 });
    rect.mockRestore();
    await settled();
    expect(changes()[0]?.body).toMatchObject({ update: { when: { start: "2027-01-01T09:00:00.000Z", end: "2027-01-01T10:00:00.000Z" } } });
  });

  it("moves and pulls a focused event with Alt and the arrows, and nothing else", async () => {
    await shown();
    const launch = () => screen.getByRole("button", { name: /^Launch,/ });
    expect(launch().getAttribute("aria-keyshortcuts")).toContain("Alt+ArrowDown");
    fireEvent.keyDown(launch(), { key: "ArrowDown" });
    fireEvent.keyDown(launch(), { key: "ArrowUp", altKey: true, shiftKey: true, ctrlKey: false });
    await settled();
    expect(changes()[0]?.body).toMatchObject({ update: { when: { start: "2026-12-23T09:00:00.000Z", end: "2026-12-23T09:45:00.000Z" } } });
    fireEvent.keyDown(launch(), { key: "ArrowRight", altKey: true });
    await settled();
    expect(changes()[1]?.body).toMatchObject({ update: { when: { start: "2026-12-24T09:00:00.000Z", end: "2026-12-24T09:45:00.000Z" } } });
    expect(changes()).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Launch, 09:00 to 09:45, Plans" })).toBeTruthy();
  });

  it("opens the next event clicked after a drag", async () => {
    await shown();
    drag(screen.getByRole("button", { name: "Launch, 09:00 to 10:00, Plans" }), HOUR);
    await settled();
    fireEvent.click(screen.getByRole("button", { name: "Dentist, 11:00 to 12:00, Work" }));
    expect(screen.getByRole("dialog", { name: "Event details" })).toBeTruthy();
  });

  it("asks which of a repeating event's occurrences move, and Google offers no 'following'", async () => {
    hub.calendars = [{ ...WORK, writable: true }, { ...PLANS }];
    hub.events = [
      weekly("22"),
      occ("work/g1_22", { calendar: "work", id: "g1_22", series: "g1", title: "Review", occurrence: "2026-12-22T14:00:00Z", recurring: true, editable: true, when: { start: "2026-12-22T14:00:00Z", end: "2026-12-22T15:00:00Z" } }),
    ];
    await shown();
    drag(screen.getByRole("button", { name: "Standup, 09:30 to 09:45, Plans" }), HOUR);
    const desk = screen.getByRole("dialog", { name: "Move a repeating event" });
    expect(within(desk).getAllByRole("button").map((b) => b.textContent)).toEqual(["This event", "This and following", "All events", ""]);
    expect(screen.getByRole("button", { name: "Standup, 10:30 to 10:45, Plans" })).toBeTruthy();
    fireEvent.click(within(desk).getByRole("button", { name: "All events" }));
    await settled();
    expect(changes()[0]?.body).toMatchObject({ update: { event: "standup", scope: "all", occurrence: "2026-12-22T09:30:00Z", when: { start: "2026-12-22T10:30:00.000Z" } } });

    drag(screen.getByRole("button", { name: "Review, 14:00 to 15:00, Work" }), HOUR);
    const google = screen.getByRole("dialog", { name: "Move a repeating event" });
    expect(within(google).queryByRole("button", { name: "This and following" })).toBeNull();
    expect(google.textContent).toContain("Asks you first, then saves to Google · Work.");
    fireEvent.click(within(google).getByRole("button", { name: "This event" }));
    await settled();
    expect(changes()[1]?.body).toMatchObject({ update: { calendar: "work", event: "g1_22", series: "g1", scope: "this" } });
    expect(screen.getByRole("button", { name: "Review, 15:00 to 16:00, Work" })).toBeTruthy();
    hub.actsDown = true;
    await act(() => store.calendarsMoved(local));
    expect(screen.getByRole("button", { name: "Review, 15:00 to 16:00, Work" })).toBeTruthy();
    expect(screen.queryByRole("status")?.textContent ?? "").not.toContain("wasn’t made");
    hub.actsDown = false;
    hub.decide("act-2", false);
    await act(() => store.calendarsMoved(local));
    expect(screen.getByRole("button", { name: "Review, 14:00 to 15:00, Work" })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain("You said no to it");
  });
});

/** Widths the grid and the header measure: the header's, and the day
 *  columns' together. */
const measured = (widths: { head?: number; cols?: number }) => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly changed: () => void) {}
      observe() {
        this.changed();
      }
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const width = this.classList.contains("cal-head") ? widths.head : this.classList.contains("cal-week-cols") ? widths.cols : undefined;
    return { x: 0, y: 0, top: 0, left: 0, right: width ?? 0, bottom: 0, width: width ?? 0, height: 0, toJSON: () => ({}) } as DOMRect;
  });
};

const menuItems = () => [...document.querySelectorAll('[role^="menuitem"]')].map((m) => m.textContent);

describe("a readable day and week", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("fits the header: everything when wide, glyphs and a menu when narrower, + when narrowest", async () => {
    measured({ head: 1000 });
    await shown();
    expect(screen.getByRole("radio", { name: "Week" }).textContent).toBe("Week");
    expect(screen.getByRole("button", { name: "Today" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Find a free time" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "+ New event" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "More" })).toBeNull();
    cleanup();

    measured({ head: 700 });
    await shown();
    expect(screen.getByRole("radio", { name: "Week" }).textContent).toBe("");
    expect(screen.getByRole("button", { name: "Today" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Find a free time" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    expect(menuItems()).toEqual(["Find a free time"]);
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Find a free time" }));
    expect(store.useCalendars.getState().free).toBe(true);
    cleanup();

    measured({ head: 400 });
    await shown();
    expect(screen.queryByRole("button", { name: "Today" })).toBeNull();
    expect(screen.getByRole("button", { name: "New event" }).textContent).toBe("+");
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    expect(menuItems()).toEqual(["Today", "Find a free time✓"]);
  });

  it("gives hours room by the theme's density, and shows a short event's title and time on one line when two don't fit", async () => {
    hub.events = [occ("Dentist", { calendar: "work" }), weekly("22")];
    await shown();
    const standup = () => screen.getByRole("button", { name: "Standup, 09:30 to 09:45, Plans" });
    expect(document.querySelector<HTMLElement>(".cal-week-body")!.style.height).toBe(`${24 * HOUR_PX.cozy}px`);
    expect([standup().dataset.inline, standup().style.height]).toEqual([undefined, "38px"]);
    const hour = screen.getByRole("button", { name: "Dentist, 11:00 to 12:00, Work" });
    expect([hour.dataset.inline, hour.style.getPropertyValue("--title-lines")]).toEqual([undefined, "4"]);
    act(() => useThemeStore.setState({ custom: [{ ...BUILTIN[0]!, id: "tight", density: "compact" }], choice: "tight" }));
    expect(document.querySelector<HTMLElement>(".cal-week-body")!.style.height).toBe(`${24 * HOUR_PX.compact}px`);
    expect([standup().dataset.inline, standup().style.height]).toEqual(["true", "30px"]);
    act(() => useThemeStore.setState({ custom: [], choice: "system" }));
  });

  it("draws a long block without guests as a band beside the events it overlaps, which still opens to be changed", async () => {
    hub.calendars = [{ ...WORK, writable: true }, { ...PLANS }];
    hub.events = [
      occ("Dentist", { calendar: "work" }),
      occ("Working", { calendar: "work", editable: true, revision: 1, when: { start: "2026-12-22T09:00:00Z", end: "2026-12-22T17:00:00Z" } }),
    ];
    await shown();
    const band = screen.getByRole("button", { name: "Working, 09:00 to 17:00, Work" });
    expect([band.className, band.title, band.textContent]).toEqual(["cal-event cal-band", "Working, 09:00 to 17:00, Work", ""]);
    const dentist = screen.getByRole("button", { name: "Dentist, 11:00 to 12:00, Work" });
    expect([dentist.style.left, dentist.style.width]).toEqual(["calc(12px + 0 * (100% - 10px))", "calc(-4px + 1 * (100% - 10px))"]);
    fireEvent.click(band);
    const pop = screen.getByRole("dialog", { name: "Event details" });
    expect(within(pop).getByRole("button", { name: "Edit" })).toBeTruthy();
  });

  it("keeps a long block as an event where its calendar doesn't say who the guests are", async () => {
    hub.events = [occ("Dentist", { calendar: "plans" }), occ("Workshop", { calendar: "plans", when: { start: "2026-12-22T09:00:00Z", end: "2026-12-22T17:00:00Z" } })];
    await shown();
    expect(screen.getByRole("button", { name: "Workshop, 09:00 to 17:00, Plans" }).className).toBe("cal-event");
  });

  it("folds what doesn't fit at a readable width into +N, which lists them", async () => {
    measured({ cols: 7 * 170 });
    hub.events = ["Dentist", "Call", "Review", "Retro"].map((title) => occ(title, { calendar: "work" }));
    await shown();
    expect(screen.getAllByRole("button", { name: /, 11:00 to 12:00, Work$/ }).map((b) => b.getAttribute("aria-label"))).toEqual([
      "Call, 11:00 to 12:00, Work",
      "Dentist, 11:00 to 12:00, Work",
    ]);
    const chip = screen.getByRole("button", { name: "2 more events from 11:00" });
    expect([chip.textContent, chip.style.width]).toEqual(["+2", "26px"]);
    fireEvent.click(chip);
    const more = screen.getByRole("dialog", { name: "More events" });
    expect(within(more).getAllByRole("button", { name: /Tue 22 Dec/ }).map((b) => b.textContent)).toEqual(["RetroTue 22 Dec · 11:00–12:00", "ReviewTue 22 Dec · 11:00–12:00"]);
    fireEvent.click(within(more).getByRole("button", { name: /^Review/ }));
    expect(screen.getByRole("dialog", { name: "Event details" }).textContent).toContain("Review");
  });

  it("shows an event on two calendars once, from both", async () => {
    hub.events = [occ("Dentist", { calendar: "work", elsewhere: ["plans"], also: "Also on Plans" })];
    await shown();
    expect(screen.getAllByRole("button", { name: /^Dentist/ })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Dentist, 11:00 to 12:00, Work" }));
    const sources = within(screen.getByRole("dialog", { name: "Event details" })).getByRole("list", { name: "Calendars" });
    expect(within(sources).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["WorkGoogle", "PlansDesk calendar"]);
    expect(screen.getByRole("dialog", { name: "Event details" }).textContent).not.toContain("Also on Plans");
    const both = hub.events[0]!;
    expect(store.shownOccurrences([both], [{ ...WORK, shown: false }, PLANS])).toEqual([both]);
    expect(store.shownOccurrences([both], [{ ...WORK, shown: false }, { ...PLANS, shown: false }])).toEqual([]);
  });

  it("changes an event shown once for two calendars on the one it is shown from, and says so", async () => {
    hub.events = [occ("Launch", { calendar: "plans", elsewhere: ["work"], editable: true, revision: 1 })];
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Launch, 11:00 to 12:00, Plans" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await settled();
    expect(changes().at(-1)?.body).toEqual({ delete: { calendar: "plans", event: "Launch", revision: 1 } });
    expect(screen.getByRole("status").textContent).toContain("Deleted from Plans.");
  });

  it("names a calendar's place without repeating its name", async () => {
    const account = cal("acct", { name: "sam@example.com", source: { kind: "mac", source: "sam@example.com", calendar: "x" }, where: "This Mac · sam@example.com", group: "This Mac" });
    hub.calendars = [...hub.calendars, account];
    hub.events = [occ("Dentist", { calendar: "acct" })];
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Dentist, 11:00 to 12:00, sam@example.com" }));
    expect(within(screen.getByRole("dialog", { name: "Event details" })).getByRole("list", { name: "Calendar" }).textContent).toBe("sam@example.comThis Mac");
  });

  it("folds a call's boilerplate into Join and Dial in, guests into a count, and keeps the rest", async () => {
    const notes = ["Bring the draft.", "", "-::~:~::~:~::-", "Join with Google Meet: https://meet.google.com/abc-defg-hij", "Or dial: (GB) +44 20 0000 0000 PIN: 1#", "Please do not edit this section.", "-::~:~::~:~::-"].join("\n");
    const attendees = ["ann@example.com", "bo@example.com", "cy@example.com"].map((email) => ({ email }));
    hub.events = [occ("Dentist", { calendar: "work", notes, attendees, link: "https://meet.google.com/abc-defg-hij" })];
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Dentist, 11:00 to 12:00, Work" }));
    const pop = screen.getByRole("dialog", { name: "Event details" });
    expect(within(pop).getByRole("button", { name: "Join on Google Meet" }).textContent).toBe("Join");
    expect(within(pop).queryByRole("button", { name: "Open it" })).toBeNull();
    expect(pop.querySelector(".cal-pop-note")?.textContent).toBe("Bring the draft.");
    expect(pop.textContent).not.toContain("Please do not edit");
    const folds = [...pop.querySelectorAll("details")];
    expect(folds.map((d) => [d.querySelector("summary")?.textContent, d.open])).toEqual([
      ["Dial in", false],
      ["3 guests", false],
    ]);
    expect(folds[0]!.querySelector("li")?.textContent).toBe("(GB) +44 20 0000 0000 PIN: 1#");
    expect(pop.querySelector(".cal-pop-body")).toBeTruthy();
  });
});

describe("free time", () => {
  it("is asked for across the calendars shown and drawn on the week", async () => {
    hub.slots = [{ start: "2026-12-22T14:00:00Z", end: "2026-12-22T15:00:00Z" }];
    await shown();
    store.useCalendars.setState({ mode: "month" });
    await settled();
    fireEvent.click(screen.getByRole("button", { name: "Find a free time" }));
    await settled();
    expect(store.useCalendars.getState().mode).toBe("week");
    expect(hub.calls.find((c) => c.path === "/api/desk/calendars/free")?.body).toEqual({
      from: "2026-12-21T00:00:00.000Z",
      to: "2026-12-28T00:00:00.000Z",
      zone: "Europe/London",
      minutes: 60,
    });
    expect(screen.getByText("Free · 14:00–15:00").className).toBe("cal-free");
    fireEvent.click(screen.getByRole("button", { name: "Find a free time" }));
    expect(screen.queryByText("Free · 14:00–15:00")).toBeNull();
  });
});

describe("adding a calendar", () => {
  const sheet = async (pane: Pane) => {
    hub.google = [
      {
        account: "work",
        email: "me@work.example",
        calendars: [
          { id: "primary", name: "Work", colour: 2, writable: true, primary: true, added: "work" },
          { id: "rota", name: "Team rota", colour: 6, writable: false, primary: false },
        ],
      },
    ];
    await shown();
    act(() => store.openAdding(pane));
    await settled();
    return screen.getByRole("dialog", { name: "Add a calendar" });
  };

  it("lists each Google account's calendars as toggles that add and remove them", async () => {
    const d = await sheet("google");
    expect(within(d).queryByRole("radio", { name: /this computer/ })).toBeNull();
    expect(within(d).queryByRole("radio", { name: /iCloud/ })).toBeNull();
    expect(within(d).getByRole("radio", { name: /Google account/ }).textContent).toContain("1 connected");
    expect(within(d).getByRole("button", { name: "Work" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(within(d).getByRole("button", { name: "Team rota" }));
    await settled();
    expect(hub.calls.find((c) => c.method === "POST")?.body).toEqual({ google: { account: "work", calendar: "rota", name: "Team rota", colour: 6 } });
    fireEvent.click(within(d).getByRole("button", { name: "Work" }));
    await settled();
    expect(hub.calls.find((c) => c.method === "DELETE")?.path).toBe("/api/desk/calendars/work");
  });

  it("starts Google's own sign-in from Connections for another account", async () => {
    const d = await sheet("google");
    fireEvent.click(within(d).getByRole("button", { name: "Connect another account" }));
    await settled();
    expect(within(d).getByRole("button", { name: "Sign in with Google" })).toBeTruthy();
  });

  it("subscribes to a calendar link", async () => {
    const d = await sheet("ics");
    fireEvent.change(within(d).getByLabelText("Link"), { target: { value: "webcal://example.org/terms.ics" } });
    fireEvent.change(within(d).getByLabelText("Name"), { target: { value: "School terms" } });
    fireEvent.change(within(d).getByLabelText("Check for changes"), { target: { value: "86400" } });
    fireEvent.click(within(d).getByRole("button", { name: "Subscribe" }));
    await settled();
    expect(hub.calls.find((c) => c.method === "POST")?.body).toEqual({ ics: { url: "webcal://example.org/terms.ics", name: "School terms", every_secs: 86400 } });
    expect(store.useCalendars.getState().adding).toBeNull();
  });

  it("starts a new Desk calendar only you can see", async () => {
    const d = await sheet("new");
    expect(d.textContent).toContain("Only you can see it.");
    expect(within(d).queryByText(/team/i)).toBeNull();
    fireEvent.change(within(d).getByLabelText("Name"), { target: { value: "Launch plan" } });
    fireEvent.click(within(d).getByRole("radio", { name: "Colour 5" }));
    fireEvent.click(within(d).getByRole("button", { name: "Create calendar" }));
    await settled();
    expect(hub.calls.find((c) => c.method === "POST")?.body).toEqual({ desk: { name: "Launch plan", colour: 5 } });
    expect(store.useCalendars.getState().calendars.some((c) => c.name === "Launch plan")).toBe(true);
  });

  it("offers this Mac's calendars only on a Mac whose hub carries them, and iCloud by password when the hub can", async () => {
    hub.sources = { mac: true, caldav: true };
    const d = await sheet("google");
    expect(within(d).getByRole("radio", { name: /Calendars on this computer/ })).toBeTruthy();
    expect(within(d).getByRole("radio", { name: /iCloud by password/ })).toBeTruthy();
    cleanup();
    act(() => useHost.setState({ platform: "windows" }));
    const w = await sheet("mac");
    expect(within(w).queryByRole("radio", { name: /Calendars on this computer/ })).toBeNull();
    expect(within(w).getByRole("radio", { name: /Google account/ }).getAttribute("aria-checked")).toBe("true");
    expect(native.calls.some(([c]) => c === "calendar_access")).toBe(false);
  });

  it("asks for this Mac's calendars only when Allow is pressed, then lists them by account as toggles", async () => {
    hub.sources = { mac: true, caldav: false };
    hub.mac = {
      access: "granted",
      calendars: [
        { id: "ek-home", name: "Home", source: "iCloud", kind: "icloud", colour: 2, writable: true, added: "home" },
        { id: "ek-team", name: "Team", source: "me@gmail.com", kind: "google", colour: 5, writable: false },
        { id: "ek-family", name: "Family", source: "iCloud", kind: "icloud", colour: 7, writable: true },
      ],
    };
    const d = await sheet("mac");
    expect(native.calls.map(([c]) => c)).toEqual(["calendar_access"]);
    expect(hub.calls.some((c) => c.path === "/api/desk/calendars/mac")).toBe(false);
    fireEvent.click(within(d).getByRole("button", { name: "Allow Desk to see your calendars" }));
    await settled();
    expect(native.calls.filter(([c]) => c === "calendar_allow")).toHaveLength(1);
    const icloud = within(d).getByRole("region", { name: "iCloud" });
    expect(within(icloud).getAllByRole("button").map((b) => b.textContent)).toEqual(["Home", "Family"]);
    expect(within(d).getByRole("region", { name: "me@gmail.com" })).toBeTruthy();
    fireEvent.click(within(d).getByRole("button", { name: "Family" }));
    await settled();
    expect(hub.calls.find((c) => c.method === "POST")?.body).toEqual({ mac: { calendar: "ek-family", name: "Family", colour: 7 } });
    fireEvent.click(within(d).getByRole("button", { name: "Home" }));
    await settled();
    expect(hub.calls.find((c) => c.method === "DELETE")?.path).toBe("/api/desk/calendars/home");
  });

  it("says how to turn this Mac's calendars back on, and checks again when Desk is back in front", async () => {
    hub.sources = { mac: true, caldav: false };
    native.access = "denied";
    const d = await sheet("mac");
    expect(d.textContent).toContain("Calendar access is off for Desk. Turn it on in System Settings › Privacy & Security › Calendars.");
    expect(within(d).queryByRole("button", { name: /Allow Desk/ })).toBeNull();
    fireEvent.click(within(d).getByRole("button", { name: "Open System Settings" }));
    await settled();
    expect(native.calls).toContainEqual(["privacy_open", { pane: "calendars" }]);
    native.access = "granted";
    act(() => void window.dispatchEvent(new Event("focus")));
    await settled();
    expect(within(d).queryByText(/Calendar access is off/)).toBeNull();
    expect(hub.calls.some((c) => c.path === "/api/desk/calendars/mac")).toBe(true);
    expect(native.calls.some(([c]) => c === "calendar_allow")).toBe(false);
  });

  it("says to choose Full Access when Desk may only add events", async () => {
    hub.sources = { mac: true, caldav: false };
    native.access = "writeOnly";
    const d = await sheet("mac");
    expect(d.textContent).toContain("Desk may only add events on this computer, not see them.");
    expect(within(d).getByRole("button", { name: "Open System Settings" })).toBeTruthy();
    expect(within(d).queryByRole("button", { name: /Allow Desk/ })).toBeNull();
  });

  it("says when whoever manages the Mac keeps apps from its calendars", async () => {
    hub.sources = { mac: true, caldav: false };
    native.access = "restricted";
    const d = await sheet("mac");
    expect(d.textContent).toContain("This computer’s settings don’t let apps see calendars: whoever manages it can allow them in Screen Time");
    expect(within(d).getByRole("button", { name: "Open System Settings" })).toBeTruthy();
  });

  it("lists this Mac's calendars once the person allows them, even when Desk comes back to the front before they answered", async () => {
    hub.sources = { mac: true, caldav: false };
    hub.mac = { access: "granted", calendars: [{ id: "ek-home", name: "Home", source: "iCloud", kind: "icloud", colour: 2, writable: true }] };
    let answer = () => {};
    native.answering = new Promise((r) => (answer = r));
    const d = await sheet("mac");
    fireEvent.click(within(d).getByRole("button", { name: "Allow Desk to see your calendars" }));
    await settled();
    act(() => void window.dispatchEvent(new Event("focus")));
    await settled();
    expect(native.calls.filter(([c]) => c === "calendar_access")).toHaveLength(1);
    answer();
    await settled();
    await settled();
    expect(within(d).getByRole("region", { name: "iCloud" })).toBeTruthy();
    expect(within(d).queryByRole("button", { name: /Allow Desk/ })).toBeNull();
  });

  it("lists this Mac's calendars once the person allows them, even when Desk says they changed before the answer", async () => {
    hub.sources = { mac: true, caldav: false };
    hub.mac = { access: "granted", calendars: [{ id: "ek-home", name: "Home", source: "iCloud", kind: "icloud", colour: 2, writable: true }] };
    let answer = () => {};
    native.answering = new Promise((r) => (answer = r));
    const d = await sheet("mac");
    fireEvent.click(within(d).getByRole("button", { name: "Allow Desk to see your calendars" }));
    await settled();
    act(() => native.listeners.get("mac-calendars-changed")?.());
    await settled();
    await settled();
    answer();
    await settled();
    await settled();
    expect(within(d).getByRole("region", { name: "iCloud" })).toBeTruthy();
    expect(within(d).queryByRole("button", { name: /Allow Desk/ })).toBeNull();
  });

  it("reads this Mac's calendars again when Desk says they changed", async () => {
    hub.sources = { mac: true, caldav: false };
    native.access = "granted";
    hub.mac = { access: "granted", calendars: [] };
    const d = await sheet("mac");
    expect(d.textContent).toContain("Desk can see this computer’s calendars, but its Calendar app has none.");
    hub.mac = { access: "granted", calendars: [{ id: "ek-home", name: "Home", source: "iCloud", kind: "icloud", colour: 2, writable: true }] };
    act(() => native.listeners.get("mac-calendars-changed")?.());
    await settled();
    await settled();
    expect(within(d).getByRole("region", { name: "iCloud" })).toBeTruthy();
    expect(d.textContent).not.toContain("its Calendar app has none");
  });

  it("tells a Mac without calendars apart from calendars that couldn't be read, each with a way to try again", async () => {
    hub.sources = { mac: true, caldav: false };
    native.access = "granted";
    hub.macDown = "Open Desk on your Mac: its calendars are reached through Desk while it's open.";
    const d = await sheet("mac");
    expect(within(d).getByRole("alert").textContent).toContain("Open Desk on your Mac");
    expect(d.textContent).not.toContain("its Calendar app has none");
    hub.macDown = null;
    hub.mac = { access: "granted", calendars: [] };
    fireEvent.click(within(d).getByRole("button", { name: "Try again" }));
    await settled();
    await settled();
    expect(within(d).queryByRole("alert")).toBeNull();
    expect(d.textContent).toContain("its Calendar app has none");
    hub.mac = { access: "granted", calendars: [{ id: "ek-home", name: "Home", source: "iCloud", kind: "icloud", colour: 2, writable: true }] };
    fireEvent.click(within(d).getByRole("button", { name: "Check again" }));
    await settled();
    await settled();
    expect(within(d).getByRole("region", { name: "iCloud" })).toBeTruthy();
  });

  it("says what the carrier of this Mac's calendars sees when it differs from what the page heard", async () => {
    hub.sources = { mac: true, caldav: false };
    native.access = "granted";
    hub.mac = { access: "writeOnly", calendars: [] };
    const d = await sheet("mac");
    expect(d.textContent).toContain("Desk may only add events on this computer, not see them.");
    expect(within(d).getByRole("button", { name: "Open System Settings" })).toBeTruthy();
  });

  it("connects iCloud with an app-specific password, saying Apple's refusal in words", async () => {
    hub.sources = { mac: false, caldav: true };
    const d = await sheet("caldav");
    expect(d.textContent).toContain("Open Sign-In and Security › App-Specific Passwords.");
    const password = within(d).getByLabelText("App-specific password");
    expect(password.getAttribute("type")).toBe("password");
    fireEvent.change(within(d).getByLabelText("Apple ID"), { target: { value: "me@icloud.com" } });
    fireEvent.change(password, { target: { value: "wrong" } });
    fireEvent.click(within(d).getByRole("button", { name: "Connect" }));
    await settled();
    expect(within(d).getByRole("alert").textContent).toBe(WRONG_PASSWORD);
    fireEvent.change(password, { target: { value: "abcd-efgh-ijkl-mnop" } });
    fireEvent.click(within(d).getByRole("button", { name: "Connect" }));
    await settled();
    expect(hub.calls.filter((c) => c.method === "POST").at(-1)?.body).toEqual({ apple_id: "me@icloud.com", password: "abcd-efgh-ijkl-mnop" });
    expect(within(d).queryByLabelText("App-specific password")).toBeNull();
    fireEvent.click(within(d).getByRole("button", { name: "Home" }));
    await settled();
    expect(hub.calls.filter((c) => c.method === "POST").at(-1)?.body).toEqual({ caldav: { account: "me@icloud.com", calendar: "/cal/home/", name: "Home", colour: 3 } });
  });

  it("keeps several Apple IDs side by side, each with its calendars and its own Disconnect", async () => {
    hub.sources = { mac: false, caldav: true };
    hub.icloud = { accounts: [{ account: "me@icloud.com", calendars: [{ id: "/cal/work/", name: "Work", colour: 4, writable: true, added: "work" }] }] };
    const d = await sheet("caldav");
    const mine = within(d).getByRole("region", { name: "me@icloud.com" });
    expect(within(mine).getByRole("button", { name: "Work" }).getAttribute("aria-pressed")).toBe("true");
    expect(within(d).queryByLabelText("Apple ID")).toBeNull();
    fireEvent.click(within(d).getByRole("button", { name: "Connect another Apple ID" }));
    fireEvent.click(within(d).getByRole("button", { name: "Cancel" }));
    expect(within(d).queryByLabelText("Apple ID")).toBeNull();
    fireEvent.click(within(d).getByRole("button", { name: "Connect another Apple ID" }));
    fireEvent.change(within(d).getByLabelText("Apple ID"), { target: { value: "family@icloud.com" } });
    fireEvent.change(within(d).getByLabelText("App-specific password"), { target: { value: "abcd-efgh-ijkl-mnop" } });
    fireEvent.click(within(d).getByRole("button", { name: "Connect" }));
    await settled();
    expect(within(d).getByRole("region", { name: "me@icloud.com" })).toBeTruthy();
    const family = within(d).getByRole("region", { name: "family@icloud.com" });
    fireEvent.click(within(family).getByRole("button", { name: "Disconnect" }));
    await settled();
    expect(hub.calls.find((c) => c.method === "DELETE")?.path).toBe("/api/desk/calendars/icloud?account=family%40icloud.com");
    expect(within(d).queryByRole("region", { name: "family@icloud.com" })).toBeNull();
    fireEvent.click(within(within(d).getByRole("region", { name: "me@icloud.com" })).getByRole("button", { name: "Disconnect" }));
    await settled();
    expect(within(d).getByLabelText("Apple ID")).toBeTruthy();
  });

  it("hands the rest to Desk, and closes with Escape", async () => {
    const d = await sheet("google");
    fireEvent.change(within(d).getByLabelText("Ask Desk"), { target: { value: "add the school holidays" } });
    fireEvent.click(within(d).getByRole("button", { name: "Ask Desk" }));
    expect(asked.sent).toEqual(["Please set up my calendars in Desk: add the school holidays"]);
    expect(store.useCalendars.getState().adding).toBeNull();
    act(() => store.openAdding("ics"));
    fireEvent.keyDown(screen.getByRole("dialog", { name: "Add a calendar" }), { key: "Escape" });
    expect(store.useCalendars.getState().adding).toBeNull();
  });
});

describe("free time shown in a conversation", () => {
  const ME = "0b8f6d1e-2c3a-4b5d-8e9f-0a1b2c3d4e5f";
  const card = {
    from: "2026-12-24T00:00:00+00:00",
    to: "2026-12-25T00:00:00+00:00",
    zone: "Europe/London",
    minutes: "60",
    people: "sam@example.com",
  };
  const frees = () => hub.calls.filter((c) => c.path === "/api/desk/calendars/free");

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-24T08:00:00Z"));
    hub.calendars = [{ ...WORK, writable: true }, { ...PLANS }, { ...HOLIDAYS }];
    hub.slots = [
      { start: "2026-12-24T10:00:00Z", end: "2026-12-24T12:00:00Z" },
      { start: "2026-12-24T15:00:00Z", end: "2026-12-24T16:00:00Z" },
    ];
    hub.busy = [{ start: "2026-12-24T09:00:00Z", end: "2026-12-24T10:00:00Z", title: "Standup", calendar: "work" }];
    hub.teammates = [{ email: "sam@example.com", busy: [{ start: "2026-12-24T13:00:00Z", end: "2026-12-24T15:00:00Z" }] }];
  });
  afterEach(() => vi.useRealTimers());

  const drawn = async (attributes: Record<string, string> = card) => {
    render(<FreeCard attributes={attributes} label="Free time, Thursday 24 December" />);
    await settled();
    return screen.getByRole("region", { name: "Free time, Thursday 24 December" });
  };

  it("draws the day from your calendars and your teammates', with the times free for everyone", async () => {
    const shownCard = await drawn();
    expect(frees()[0]?.body).toEqual({
      from: "2026-12-24T00:00:00.000Z",
      to: "2026-12-25T00:00:00.000Z",
      zone: "Europe/London",
      weekends: false,
      minutes: 60,
      people: ["sam@example.com"],
    });
    expect(shownCard.textContent).toContain("Thu 24 December · 09:00–17:00");
    expect(shownCard.textContent).not.toContain("times in");
    expect(shownCard.querySelector(".cal-card-busy")?.getAttribute("title")).toBe("Standup · Work");
    expect(shownCard.querySelector(".cal-card-busy.is-theirs")).toBeTruthy();
    expect(within(shownCard).getByRole("button", { name: "Free for everyone, 10:00–12:00" }).getAttribute("aria-pressed")).toBe("true");
    expect(within(shownCard).getByRole("button", { name: "Hold 10:00–11:00" })).toBeTruthy();
    expect(within(shownCard).getByRole("combobox")).toHaveProperty("value", "work");
    fireEvent.click(within(shownCard).getByRole("button", { name: "Free for everyone, 15:00–16:00" }));
    expect(within(shownCard).getByRole("button", { name: "Hold 15:00–16:00" })).toBeTruthy();
  });

  it("holds the time picked at once on a Desk calendar, with Undo", async () => {
    const shownCard = await drawn({ ...card, people: "", calendar: `desk:${ME}`, title: "Focus" });
    fireEvent.change(within(shownCard).getByRole("combobox"), { target: { value: "plans" } });
    fireEvent.click(within(shownCard).getByRole("button", { name: "Hold 10:00–11:00" }));
    await settled();
    expect(changes()[0]?.body).toEqual({
      create: { calendar: "plans", when: { start: "2026-12-24T10:00:00Z", end: "2026-12-24T11:00:00.000Z", zone: "Europe/London" }, title: "Focus", hold: true },
    });
    expect(shownCard.querySelector(".cal-done")?.textContent).toContain("Held Thu 24 December, 10:00–11:00 on Plans.");
    expect(hub.events.some((o) => o.title === "Focus")).toBe(true);
    fireEvent.click(within(shownCard).getByRole("button", { name: "Undo" }));
    await settled();
    expect(hub.events.some((o) => o.title === "Focus")).toBe(false);
    expect(shownCard.querySelector(".cal-done")?.textContent).toContain("Taken back.");
  });

  it("asks before inviting from a Google calendar, and says so once you let it", async () => {
    const shownCard = await drawn({ ...card, title: "Planning" });
    fireEvent.click(within(shownCard).getByRole("button", { name: "Send invite" }));
    await settled();
    expect(changes()[0]?.body).toMatchObject({ create: { calendar: "work", title: "Planning", invite: ["sam@example.com"] } });
    expect(shownCard.querySelector(".cal-asking")?.textContent).toContain("Waiting for your go-ahead: invited sam@example.com");
    hub.decide("act-1", true);
    await act(() => store.calendarsMoved(local));
    await settled();
    expect(shownCard.querySelector(".cal-asking")).toBeNull();
    expect(shownCard.querySelector(".cal-done")?.textContent).toContain("Invited sam@example.com to Thu 24 December, 10:00–11:00 on Work.");
  });

  it("invites only from a Google calendar", async () => {
    const shownCard = await drawn();
    fireEvent.change(within(shownCard).getByRole("combobox"), { target: { value: "plans" } });
    expect(within(shownCard).getByRole("button", { name: "Send invite" })).toHaveProperty("disabled", true);
    expect(shownCard.textContent).toContain("Invitations go from a Google calendar.");
  });

  it("reads again when your calendars change, and not as its message draws again", async () => {
    const view = render(<FreeCard attributes={card} label="Free time" />);
    await settled();
    view.rerender(<FreeCard attributes={{ ...card }} label="Free time" />);
    await settled();
    expect(frees()).toHaveLength(1);
    hub.busy = [];
    await act(() => store.calendarsMoved(local));
    await settled();
    expect(frees()).toHaveLength(2);
    expect(document.querySelector(".cal-card-busy:not(.is-theirs)")).toBeNull();
  });

  it("says who Google can't see, and when there's no free time", async () => {
    hub.slots = [];
    hub.teammates = [{ email: "sam@example.com", busy: [], problem: "Google can't see when sam@example.com is busy, so they aren't counted." }];
    const shownCard = await drawn();
    expect(shownCard.textContent).toContain("No free time of 60 minutes for everyone then. Google can't see when sam@example.com is busy");
    expect(within(shownCard).getByRole("button", { name: "Hold" })).toHaveProperty("disabled", true);
  });

  it("gives its times in the zone it asks for when that isn't yours", async () => {
    const shownCard = await drawn({ ...card, zone: "America/New_York" });
    expect(shownCard.textContent).toContain("times in America/New_York");
  });

  it("says what's wrong with a card it can't draw, and one for a day gone by", async () => {
    render(<FreeCard attributes={{ ...card, zone: "Mars/Olympus" }} label="Free time" />);
    expect(screen.getByRole("region", { name: "Free time" }).textContent).toBe("This free-time card can’t be drawn: “Mars/Olympus” isn’t a time zone Desk knows.");
    cleanup();
    vi.setSystemTime(new Date("2026-12-26T08:00:00Z"));
    render(<FreeCard attributes={card} label="Free time" />);
    expect(screen.getByRole("region", { name: "Free time" }).textContent).toBe("This was for Thu 24 December, which has passed.");
    expect(frees()).toEqual([]);
  });

  it("opens Calendars on its week with Find a free time on", async () => {
    useDesk.setState({ view: "home" } as never);
    const shownCard = await drawn();
    fireEvent.click(within(shownCard).getByRole("button", { name: "Open in Calendars" }));
    expect(useDesk.getState().view).toBe("calendars");
    expect(store.useCalendars.getState()).toMatchObject({ anchor: "2026-12-24", mode: "week", free: true });
  });

  it("is drawn from an agent's reply, a Library item's directive left to Library", () => {
    const draw = conversationDirective("dw");
    const leaf = (name: string) => ({ kind: "leaf", name, attributes: card, labelText: "Free time" }) as never;
    render(<>{draw(leaf("calendar"))}</>);
    expect(screen.getByRole("region", { name: "Free time" })).toBeTruthy();
    expect(draw({ ...(leaf("calendar") as object), kind: "container" } as never)).toBeNull();
  });
});
