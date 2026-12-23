import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { HubAccount } from "../chat/types";
import { HubError } from "../hub/client";
import type { Calendar, GoogleAccount, ICloud, Listing, MacListing, Occurrence, SavedView, Slot } from "./api";
import type { Pane } from "./store";

vi.mock("../restore/boot", () => ({ deskState: { get: () => undefined, set: () => undefined, setSoon: () => undefined, remove: () => undefined, watch: () => () => undefined } }));

const asked = vi.hoisted(() => ({ written: [] as string[], sent: [] as string[] }));

/** Desk's native side: whether it may see this Mac's calendars, and what it
 *  was asked. */
const native = vi.hoisted(() => ({ access: "notAsked", says: "granted", calls: [] as [string, unknown][] }));
vi.mock("../platform", async (original) => ({
  ...(await original<typeof import("../platform")>()),
  invoke: vi.fn(async (cmd: string, args?: unknown) => {
    native.calls.push([cmd, args]);
    if (cmd === "calendar_access") return native.access;
    if (cmd === "calendar_allow" && native.access === "notAsked") native.access = native.says;
    return cmd === "calendar_allow" ? native.access : undefined;
  }),
}));

const WRONG_PASSWORD = "Apple didn't accept that Apple ID and app-specific password. Check them, or make a new app-specific password.";
vi.mock("../ui/askDesk", async (original) => ({
  ...(await original<typeof import("../ui/askDesk")>()),
  writeToDesk: (text: string) => (asked.written.push(text), true),
  askDeskTo: (text: string) => (asked.sent.push(text), true),
}));

/** The hub's calendars for tests, answering the routes as the hub does: a
 *  change made with an old revision is refused with a 409, and a saved
 *  view is always given whole. */
class CalendarsHub {
  calendars: Calendar[] = [];
  views: SavedView[] = [];
  events: Occurrence[] = [];
  removed: Occurrence[] = [];
  google: GoogleAccount[] = [];
  sources: Listing["sources"] = { mac: false, caldav: false };
  mac: MacListing = { access: "notAsked", calendars: [] };
  icloud: ICloud = { accounts: [] };
  slots: Slot[] = [];
  calls: { method: string; path: string; body?: unknown }[] = [];
  private next = 0;
  answer(method: string, path: string, body?: unknown): unknown {
    this.calls.push({ method, path, body });
    const [route] = path.split("?");
    const parts = route!.replace(/^\/api\/desk\//, "").split("/").map(decodeURIComponent);
    if (parts[0] === "connections") return { connectors: [{ id: "google", name: "Google", signIn: "app", signInReady: true, app: "ready", connections: [], usedBy: [], fields: [] }] };
    const [, a, b, c, d] = parts;
    const b_ = (body ?? {}) as Record<string, unknown>;
    if (!a) {
      if (method === "GET") return structuredClone({ calendars: this.calendars, views: this.views, sources: this.sources });
      const [kind, spec] = Object.entries(b_)[0] as [string, { name?: string; colour?: number; calendar?: string }];
      const made = cal(`new-${++this.next}`, { name: spec.name ?? spec.calendar ?? "", colour: (spec.colour ?? 1) as Calendar["colour"], source: { kind } as Calendar["source"] });
      this.calendars.push(made);
      return { calendar: made };
    }
    if (a === "google") return { accounts: this.google };
    if (a === "mac") return structuredClone(this.mac);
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
    if (a === "free") return { slots: this.slots };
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
    if (b === "events") {
      if (d === "restore") {
        const back = this.removed.find((o) => o.id === c && o.occurrence === b_.occurrence);
        if (!back) throw new HubError(404, "That occurrence wasn't removed, so there's nothing to bring back.");
        this.removed = this.removed.filter((o) => o !== back);
        this.events.push(back);
        return { occurrence: back };
      }
      if (method === "POST") {
        const made = occ(`e-${++this.next}`, { calendar: a, ...(b_ as object), editable: true, revision: 1 });
        this.events.push(made);
        return { occurrence: made };
      }
      const at = new URLSearchParams(path.split("?")[1]).get("occurrence") ?? (b_.occurrence as string | undefined);
      const event = this.events.find((o) => o.id === c && (!at || o.occurrence === at));
      if (!event) throw new HubError(404, "That event is gone.");
      if (method === "DELETE") {
        if (at) this.removed.push(event);
        this.events = this.events.filter((o) => o !== event && (at || o.id !== c));
        return { removed: true };
      }
      const { revision, scope: _scope, occurrence: _occurrence, ...fields } = b_ as { revision?: number; scope?: string; occurrence?: string };
      if (revision !== undefined && revision !== event.revision) throw new HubError(409, "It changed meanwhile; here it is now.");
      Object.assign(event, fields, { revision: (event.revision ?? 1) + 1 });
      return { occurrence: event };
    }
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
    expect(pop.textContent).toContain("From Work · Google · Work");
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

  it("change a Desk calendar's event with its revision, and say when it changed meanwhile", async () => {
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Launch, 09:00 to 10:00, Plans" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Launch day" } });
    hub.events.find((o) => o.id === "Launch")!.revision = 2;
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await settled();
    expect(screen.getByRole("alert").textContent).toContain("It changed meanwhile");
    await settled();
    expect(hub.calls.findLast((c) => c.method === "PATCH")?.body).toEqual({
      title: "Launch day",
      when: { start: "2026-12-23T09:00:00.000Z", end: "2026-12-23T10:00:00.000Z", zone: "Europe/London" },
      revision: 1,
    });
  });

  it("delete a Desk calendar's event, and Undo puts it back", async () => {
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Launch, 09:00 to 10:00, Plans" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await settled();
    expect(hub.calls.find((c) => c.method === "DELETE")?.path).toBe("/api/desk/calendars/plans/events/Launch");
    expect(screen.queryByRole("button", { name: /^Launch/ })).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("Deleted from Plans.");
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await settled();
    expect(hub.calls.find((c) => c.method === "POST")?.body).toEqual({
      title: "Launch",
      when: { start: "2026-12-23T09:00:00Z", end: "2026-12-23T10:00:00Z" },
      notes: "Ship it.",
      busy: true,
    });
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
    expect(hub.calls.findLast((c) => c.method === "PATCH")?.body).toMatchObject({ title: "Launch party", revision: 2 });
    expect(screen.queryByRole("dialog", { name: "Event details" })).toBeNull();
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

  it("keep each occurrence of a repeating event apart, and change, delete or bring back only that one", async () => {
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
    hub.events = [weekly("22"), weekly("23")];
    await shown();
    const both = screen.getAllByRole("button", { name: "Standup, 09:30 to 09:45, Plans" });
    expect(both).toHaveLength(2);
    fireEvent.click(both[1]!);
    expect(both[1]!.getAttribute("aria-pressed")).toBe("true");
    expect(both[0]!.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Standup, late" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await settled();
    expect(hub.calls.findLast((c) => c.method === "PATCH")).toMatchObject({
      path: "/api/desk/calendars/plans/events/standup",
      body: { title: "Standup, late", scope: "this", occurrence: "2026-12-23T09:30:00Z", revision: 4 },
    });
    fireEvent.click(screen.getAllByRole("button", { name: /^Standup/ })[0]!);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await settled();
    expect(hub.calls.findLast((c) => c.method === "DELETE")?.path).toBe("/api/desk/calendars/plans/events/standup?scope=this&occurrence=2026-12-22T09%3A30%3A00Z");
    expect(screen.getAllByRole("button", { name: /^Standup/ })).toHaveLength(1);
    expect(screen.getByRole("status").textContent).toContain("Deleted from Plans.");
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await settled();
    expect(hub.calls.findLast((c) => c.method === "POST")).toMatchObject({
      path: "/api/desk/calendars/plans/events/standup/restore",
      body: { occurrence: "2026-12-22T09:30:00Z" },
    });
    expect(screen.getAllByRole("button", { name: /^Standup/ })).toHaveLength(2);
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
    fireEvent.change(within(form).getByLabelText("Title"), { target: { value: "Retro" } });
    fireEvent.change(within(form).getByLabelText("From day"), { target: { value: "2026-12-24" } });
    fireEvent.change(within(form).getByLabelText("From time"), { target: { value: "14:00" } });
    fireEvent.change(within(form).getByLabelText("To day"), { target: { value: "2026-12-24" } });
    fireEvent.change(within(form).getByLabelText("To time"), { target: { value: "15:00" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    await settled();
    expect(hub.calls.find((c) => c.method === "POST")).toEqual({
      method: "POST",
      path: "/api/desk/calendars/plans/events",
      body: { title: "Retro", when: { start: "2026-12-24T14:00:00.000Z", end: "2026-12-24T15:00:00.000Z", zone: "Europe/London" } },
    });
    expect(screen.getByRole("status").textContent).toContain("Added to Plans.");
    expect(screen.getByRole("button", { name: "Retro, 14:00 to 15:00, Plans" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await settled();
    expect(hub.calls.find((c) => c.method === "DELETE")?.path).toMatch(/^\/api\/desk\/calendars\/plans\/events\/e-\d+$/);
    expect(screen.queryByRole("button", { name: /^Retro/ })).toBeNull();
  });

  it("starts from an empty slot clicked in the week, and from a day in the month", async () => {
    await shown();
    const columns = document.querySelectorAll(".cal-week-col");
    fireEvent.click(columns[1]!, { clientY: 10 * 56 + 10 });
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
    hub.calendars = [{ ...WORK }];
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "+ New event" }));
    fireEvent.click(screen.getByRole("button", { name: "New Desk calendar" }));
    expect(store.useCalendars.getState().adding).toBe("new");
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
    expect(d.textContent).toContain("This computer’s settings don’t let apps see calendars; whoever manages it can change that.");
    expect(within(d).queryByRole("button", { name: "Open System Settings" })).toBeNull();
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
