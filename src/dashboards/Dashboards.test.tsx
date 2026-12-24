import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HubAccount } from "../chat/types";
import { HubError } from "../hub/client";
import type { Item } from "../library/api";
import type { Dashboard, Plan } from "./api";

vi.mock("../restore/boot", () => ({ deskState: { get: () => undefined, set: () => undefined, remove: () => undefined } }));
vi.mock("../ui/askDesk", () => ({ useCanAskDesk: () => true, askDeskTo: () => true }));

const STALE = "Someone changed this dashboard meanwhile; here it is now.";

/** Desk's own hub for tests: your Library and your dashboards, answered as
 *  the hub answers them. */
class DashboardHub {
  items: Item[] = [];
  versions: Record<string, unknown> = {};
  dashboards: Dashboard[] = [];
  calls: { method: string; path: string; body?: unknown }[] = [];
  /** Holds the next save back until it settles. */
  gate: Promise<void> | null = null;
  async held(method: string, path: string, body?: unknown): Promise<unknown> {
    const gate = method === "PUT" ? this.gate : null;
    if (gate) this.gate = null;
    await gate;
    return this.answer(method, path, body);
  }
  answer(method: string, path: string, body?: unknown): unknown {
    this.calls.push({ method, path, body });
    const url = new URL(path, "http://hub");
    if (url.pathname === "/api/desk/library") {
      const q = (url.searchParams.get("q") ?? "").toLowerCase();
      return { items: this.items.filter((i) => !q || i.name.toLowerCase().includes(q)) };
    }
    if (url.pathname === "/api/desk/library/feeds/read") {
      return { feeds: [], missing: [] };
    }
    const one = /^\/api\/desk\/library\/([^/]+)$/.exec(url.pathname);
    if (one) {
      const item = this.items.find((i) => i.id === one[1]);
      if (!item) throw new HubError(404, "That isn’t in your Library any more.");
      const v = url.searchParams.get("v");
      return { entry: item, spec: item.spec, draft: null, shown: v ? { version: Number(v), spec: this.versions[`${item.id}@${v}`] } : null, data: null };
    }
    if (url.pathname === "/api/desk/dashboards") {
      if (method === "GET") return { dashboards: this.dashboards };
      const { name, preset } = body as { name: string; preset: string };
      const made = dashboard(`d${this.dashboards.length + 1}`, name, preset === "quarters" ? QUARTERS : HALVES);
      this.dashboards.push(made);
      return { dashboard: made };
    }
    const id = /^\/api\/desk\/dashboards\/([^/]+)$/.exec(url.pathname)![1];
    const at = this.dashboards.find((d) => d.id === id);
    if (!at) throw new HubError(404, "There's no such dashboard of yours.");
    if (method === "DELETE") {
      this.dashboards = this.dashboards.filter((d) => d !== at);
      return { removed: true };
    }
    const { revision, plan } = body as { revision: number; plan: Plan };
    if (revision !== at.revision) return { dashboard: at, stale: true, said: STALE };
    const saved = { ...at, ...plan, areas: plan.areas.filter((a) => a.rect || plan.placements.some((p) => p.area === a.id)), revision: at.revision + 1 };
    this.dashboards = this.dashboards.map((d) => (d === at ? saved : d));
    return { dashboard: saved };
  }
}

const hubs = vi.hoisted(() => new Map<string, DashboardHub>());
vi.mock("../hub/client", async (original) => ({
  ...(await original<typeof import("../hub/client")>()),
  hubCall: vi.fn(async (hub: { id: string }, method: string, path: string, body?: unknown) => hubs.get(hub.id)!.held(method, path, body)),
}));

vi.mock("../floor/store", async (original) => ({ ...(await original<typeof import("../floor/store")>()), useFloorTick: vi.fn() }));

const { useChat } = await import("../chat/store");
const { useFloorTick } = await import("../floor/store");
const { useDesk } = await import("../hub/store");
const { LIBRARY_FEATURE } = await import("../library/api");
const { NEEDS_FEATURE } = await import("../needs/api");
const { resetLibrary } = await import("../library/store");
const { resetFeeds } = await import("../library/feeds");
const { dropOnGrid, moveGridDrag, startPaneDrag, useGridDrag } = await import("../grids/drag");
const { useThemeStore } = await import("../theme/store");
const { DashboardView } = await import("./DashboardView");
const { DashboardsSection } = await import("./DashboardsSection");
const { resetShown } = await import("../library/shown");
const { addToDashboard, changeDashboard, dashboardsMoved, openDashboard, openOverview, readDashboards, resetDashboards, setEditing, shownDashboard, useDashboards } = await import("./store");

const AT = "2026-12-23T09:00:00Z";
const FEED_ID = "0b8f6a3e-1c2d-4e5f-8a9b-0c1d2e3f4a5b";
const QUARTERS = [
  { id: "q1", rect: { x: 0, y: 0, w: 6, h: 6 } },
  { id: "q2", rect: { x: 6, y: 0, w: 6, h: 6 } },
  { id: "q3", rect: { x: 0, y: 6, w: 6, h: 6 } },
  { id: "q4", rect: { x: 6, y: 6, w: 6, h: 6 } },
];
const HALVES = [
  { id: "h1", rect: { x: 0, y: 0, w: 6, h: 12 } },
  { id: "h2", rect: { x: 6, y: 0, w: 6, h: 12 } },
];

const dashboard = (id: string, name: string, areas: Dashboard["areas"] = QUARTERS, over: Partial<Dashboard> = {}): Dashboard => ({
  id,
  owner: "ann",
  name,
  areas,
  placements: [],
  theme: "desk",
  revision: 1,
  created_at: AT,
  updated_at: AT,
  ...over,
});

const widget = (id: string, over: Partial<Item> = {}): Item => ({
  id,
  kind: "widget",
  name: `Widget ${id}`,
  description: "",
  status: "published",
  version: 1,
  published: 1,
  shared: false,
  mine: true,
  agent: "desk",
  updated_at: AT,
  spec: { parts: [{ feed: FEED_ID, view: { kind: "stat", value: "n" } }] },
  wired: [{ kind: "feed", id: FEED_ID, name: "Hub errors", tool: "datadog.metrics_query", refresh: { mode: "every", every_secs: 3600 } }],
  used_by: [],
  ...over,
});

const local = { id: "local", url: "http://local", label: "This computer", local: true, revision: "t" } as HubAccount;
let hub: DashboardHub;
const settled = () => act(async () => new Promise((r) => setTimeout(r, 0)));
const saves = () => hub.calls.filter((c) => c.method === "PUT").map((c) => c.body as { revision: number; plan: Plan });

const mount = async (id: string | null = "d1") => {
  await readDashboards();
  if (id) openDashboard(id);
  render(
    <>
      <DashboardsSection />
      <DashboardView />
    </>,
  );
  await settled();
  await settled();
};

const view = () => screen.getByRole("main");
const area = (id: string) => view().querySelector<HTMLElement>(`[data-drop-area="${id}"]`)!;

beforeEach(() => {
  hub = new DashboardHub();
  hubs.set("local", hub);
  resetDashboards();
  resetShown();
  resetLibrary();
  resetFeeds();
  useChat.setState({ hubs: [local], hubFeatures: { local: new Set([LIBRARY_FEATURE]) } });
  useDesk.setState({ view: "library" });
});
afterEach(() => {
  cleanup();
  resetFeeds();
});

describe("dashboards", () => {
  it("lists yours in the sidebar, and a new one opens to be laid out", async () => {
    hub.dashboards = [dashboard("d1", "Money")];
    await mount(null);
    const side = screen.getByRole("list", { name: "Dashboards" });
    expect(within(side).getAllByRole("button").map((b) => b.textContent)).toEqual(["Money", "", "+ New dashboard"]);
    fireEvent.click(within(side).getByRole("button", { name: "+ New dashboard" }));
    await settled();
    expect(hub.calls).toContainEqual({ method: "POST", path: "/api/desk/dashboards", body: { name: "My dashboard", preset: "quarters" } });
    expect(useDesk.getState().view).toBe("dashboard");
    expect(screen.getByRole("heading", { name: "My dashboard" })).toBeTruthy();
    expect(screen.getByRole("complementary", { name: "Add to this dashboard" })).toBeTruthy();
    expect(within(side).getByRole("button", { name: "My dashboard" }).getAttribute("aria-current")).toBe("page");
  });

  it("is a screen of the main area, its header and drawer below the top bar, as is its note before there's one", async () => {
    await mount(null);
    expect(view().classList).toContain("screen");
    fireEvent.click(within(screen.getByRole("list", { name: "Dashboards" })).getByRole("button", { name: "+ New dashboard" }));
    await settled();
    expect(view().classList).toContain("screen");
    expect(screen.getByRole("heading", { name: "My dashboard" }).closest("header")?.classList).toContain("screen-head");
    expect(screen.getByRole("complementary", { name: "Add to this dashboard" }).classList).toContain("screen-side");
  });

  it("shows each placed widget in its area, with how many of each kind and its draft or version", async () => {
    hub.items = [widget("w1"), widget("w2", { status: "draft", published: null }), widget("w3", { kind: "app", name: "Explain lines" })];
    hub.versions["w3@2"] = { parts: [{ feed: FEED_ID, view: { kind: "text", text: "n" } }] };
    hub.dashboards = [
      dashboard("d1", "Money", QUARTERS, {
        placements: [
          { area: "q1", hub: "local", item: "w1", follow: "published" },
          { area: "q2", hub: "local", item: "w2", follow: "published" },
          { area: "q3", hub: "local", item: "w3", follow: "2" },
        ],
      }),
    ];
    await mount();
    expect(within(area("q1")).getByRole("region", { name: "Widget w1" })).toBeTruthy();
    expect(within(area("q2")).getByText("Draft")).toBeTruthy();
    expect(within(area("q3")).getByText("Version 2")).toBeTruthy();
    expect(hub.calls.some((c) => c.path === "/api/desk/library/w3?v=2")).toBe(true);
    expect(within(view()).getByText("2 widgets · 1 app · updated live")).toBeTruthy();
    expect(area("q4").getAttribute("aria-label")).toBe("Empty area");
  });

  it("says when what an area shows was removed, or is on a hub Desk isn't linked to, and takes it off", async () => {
    hub.dashboards = [
      dashboard("d1", "Money", QUARTERS, {
        placements: [
          { area: "q1", hub: "local", item: "gone", follow: "published" },
          { area: "q2", hub: "team-hub", item: "w9", follow: "published" },
        ],
      }),
    ];
    await mount();
    expect(within(area("q1")).getByText("This was removed from the Library.")).toBeTruthy();
    expect(within(area("q2")).getByText("This is on a hub Desk isn’t linked to any more.")).toBeTruthy();
    fireEvent.click(within(area("q1")).getByRole("button", { name: "Remove" }));
    await settled();
    expect(saves().at(-1)).toEqual({ revision: 1, plan: expect.objectContaining({ placements: [{ area: "q2", hub: "team-hub", item: "w9", follow: "published" }] }) });
  });

  it("takes the dashboard as it is now when someone saved it meanwhile, and says so", async () => {
    hub.dashboards = [dashboard("d1", "Money")];
    await mount();
    hub.dashboards = [dashboard("d1", "Money and work", HALVES, { revision: 4 })];
    await act(() => changeDashboard("d1", (plan) => ({ ...plan, theme: "harbour" })));
    expect(screen.getByRole("heading", { name: "Money and work" })).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe(STALE);
    expect(useDashboards.getState().dashboards[0]!.revision).toBe(4);
  });

  it("saves changes made while one is saved together, over the revision that save made", async () => {
    hub.dashboards = [dashboard("d1", "Money")];
    await mount();
    let open!: () => void;
    hub.gate = new Promise((r) => (open = r));
    let first!: Promise<void>;
    act(() => {
      first = changeDashboard("d1", (plan) => ({ ...plan, theme: "harbour" }));
      void changeDashboard("d1", (plan) => ({ ...plan, name: "Money 2" }));
      void changeDashboard("d1", (plan) => ({ ...plan, name: "Money 3" }));
    });
    expect(screen.getByRole("heading", { name: "Money 3" })).toBeTruthy();
    open();
    await act(() => first);
    await settled();
    expect(saves().map((s) => [s.revision, s.plan.name, s.plan.theme])).toEqual([
      [1, "Money", "harbour"],
      [2, "Money 3", "harbour"],
    ]);
    expect(useDashboards.getState().dashboards[0]).toMatchObject({ name: "Money 3", revision: 3 });
  });

  it("draws itself in its own theme, and in Desk's when that theme is gone", async () => {
    hub.dashboards = [dashboard("d1", "Money")];
    await mount();
    expect(view().style.getPropertyValue("--bg")).toBe("");
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "night" } });
    await settled();
    expect(saves().at(-1)!.plan.theme).toBe("night");
    expect(view().style.getPropertyValue("--bg")).not.toBe("");
    expect(view().dataset.theme).toBe("dark");
    useThemeStore.setState({ custom: [] });
    await act(() => changeDashboard("d1", (plan) => ({ ...plan, theme: "gone-theme" })));
    expect(view().style.getPropertyValue("--bg")).toBe("");
    expect(screen.getByText("The theme “gone-theme” isn’t on this Desk any more, so it’s drawn in Desk’s own.")).toBeTruthy();
  });

  it("lays out by a preset, parking what doesn't fit, and moves an edge a step at a time", async () => {
    hub.dashboards = [
      dashboard("d1", "Money", QUARTERS, {
        placements: [
          { area: "q1", hub: "local", item: "w1", follow: "published" },
          { area: "q4", hub: "local", item: "w2", follow: "published" },
        ],
      }),
    ];
    hub.items = [widget("w1"), widget("w2")];
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Edit layout" }));
    const layouts = screen.getByRole("radiogroup", { name: "Layout" });
    expect(within(layouts).getByRole("radio", { name: "2 × 2" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(within(layouts).getByRole("radio", { name: "One area" }));
    await settled();
    const one = saves().at(-1)!.plan;
    expect(one.areas).toEqual([
      { id: "q1", rect: { x: 0, y: 0, w: 12, h: 12 } },
      { id: "q4", rect: null },
    ]);
    expect(within(screen.getByRole("region", { name: "Kept aside (1)" })).getByText("Widget w2")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Put back" }));
    await settled();
    const edge = screen.getByRole("separator", { name: "Resize areas" });
    fireEvent.keyDown(edge, { key: edge.getAttribute("aria-orientation") === "vertical" ? "ArrowRight" : "ArrowDown" });
    await settled();
    const moved = saves().at(-1)!.plan.areas.map((a) => a.rect);
    expect(moved.every((r) => r !== null)).toBe(true);
    expect(moved.map((r) => r!.w * r!.h).sort((a, b) => a - b)).toEqual([60, 84]);
  });

  it("adds from the drawer by a click into the next free area, or by a drop on an area's edge", async () => {
    hub.dashboards = [dashboard("d1", "Money", HALVES, { placements: [{ area: "h1", hub: "local", item: "w1", follow: "published" }] })];
    hub.items = [widget("w1"), widget("w2"), widget("w3"), widget("f1", { kind: "feed", name: "A feed" })];
    await mount();
    setEditing(true);
    await settled();
    await act(async () => new Promise((r) => setTimeout(r, 300)));
    const drawer = screen.getByRole("complementary", { name: "Add to this dashboard" });
    expect(within(drawer).queryByText("A feed")).toBeNull();
    expect(within(drawer).getByRole("button", { name: /Widget w1/ }).textContent).toContain("on this dashboard");
    fireEvent.click(within(drawer).getByRole("button", { name: /Widget w2/ }));
    await settled();
    expect(saves().at(-1)!.plan.placements).toContainEqual({ area: "h2", hub: "local", item: "w2", follow: "published" });
    act(() => dropOnGrid({ kind: "area", dashboard: "d1", area: "h1", zone: "bottom" }, { kind: "library", hub: "local", item: "w3", follow: "published" }));
    await settled();
    const plan = saves().at(-1)!.plan;
    const w3 = plan.placements.find((p) => p.item === "w3")!;
    expect(plan.areas.find((a) => a.id === w3.area)!.rect).toEqual({ x: 0, y: 6, w: 6, h: 6 });
    expect(plan.areas.find((a) => a.id === "h1")!.rect).toEqual({ x: 0, y: 0, w: 6, h: 6 });
  });

  it("follows a card dragged from the drawer with its chip, and Esc lets it go", () => {
    startPaneDrag(undefined, { kind: "library", hub: "local", item: "w1", follow: "published" }, "Widget w1", 10, 10);
    moveGridDrag(40, 50);
    expect(useGridDrag.getState().at).toEqual({ x: 40, y: 50 });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(useGridDrag.getState().item).toBeNull();
  });

  it("adds a widget from elsewhere to your only dashboard, a new one when you have none, and asks which of several", async () => {
    await expect(addToDashboard({ hub: "local", item: "w1" })).resolves.toBe("d1");
    expect(hub.dashboards[0]!.name).toBe("My dashboard");
    expect(hub.dashboards[0]!.placements).toEqual([{ area: "q1", hub: "local", item: "w1", follow: "published" }]);
    await addToDashboard({ hub: "team-hub", item: "w2", version: 3 });
    expect(hub.dashboards[0]!.placements).toContainEqual({ area: "q2", hub: "team-hub", item: "w2", follow: "3" });
    hub.dashboards.push(dashboard("d2", "Work"));
    await act(() => dashboardsMoved(local));
    await expect(addToDashboard({ hub: "local", item: "w3" })).rejects.toThrow("You have several dashboards; say which one.");
    await expect(addToDashboard({ hub: "local", item: "w3" }, "d2")).resolves.toBe("d2");
  });

  it("names what's kept aside when it opens, and says when a rename takes a name in use", async () => {
    hub.items = [widget("w1"), widget("w2")];
    hub.dashboards = [
      dashboard("d1", "Money", [{ id: "q1", rect: { x: 0, y: 0, w: 12, h: 12 } }, { id: "q4", rect: null }], {
        placements: [
          { area: "q1", hub: "local", item: "w1", follow: "published" },
          { area: "q4", hub: "local", item: "w2", follow: "published" },
        ],
      }),
      dashboard("d2", "Work"),
    ];
    await mount();
    setEditing(true);
    await settled();
    expect(within(screen.getByRole("region", { name: "Kept aside (1)" })).getByText("Widget w2")).toBeTruthy();
    fireEvent.click(within(screen.getByRole("list", { name: "Dashboards" })).getByRole("button", { name: "Money options" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename…" }));
    const field = screen.getByRole("textbox", { name: "Rename Money" });
    fireEvent.change(field, { target: { value: "work" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await settled();
    expect(screen.getByText("You already have a dashboard called “work”; choose another name.")).toBeTruthy();
    expect(saves()).toEqual([]);
  });

  it("deletes a dashboard once asked to confirm, and shows the Overview in its place", async () => {
    hub.dashboards = [dashboard("d0", "Overview"), dashboard("d1", "Money")];
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Money options" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete dashboard…" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete dashboard" }));
    await settled();
    expect(hub.calls).toContainEqual({ method: "DELETE", path: "/api/desk/dashboards/d1", body: undefined });
    expect(useDashboards.getState().dashboards.map((d) => d.id)).toEqual(["d0"]);
    expect(useDesk.getState().view).toBe("dashboard");
    expect(view().getAttribute("aria-label")).toBe("Overview");
  });
});

describe("the Overview, where Desk starts", () => {
  it("is what shows while no dashboard is picked: the one named Overview, whatever its case, as the hub knows it, else the first", () => {
    const overview = dashboard("d0", "Overview");
    const money = dashboard("d1", "Money");
    expect(shownDashboard({ dashboards: [money, overview], open: null })?.id).toBe("d0");
    expect(shownDashboard({ dashboards: [money, overview], open: "d1" })?.id).toBe("d1");
    expect(shownDashboard({ dashboards: [money, overview], open: "gone" })?.id).toBe("d0");
    expect(shownDashboard({ dashboards: [money, dashboard("d2", "OVERVIEW")], open: null })?.id).toBe("d2");
    expect(shownDashboard({ dashboards: [money], open: null })?.id).toBe("d1");
    expect(shownDashboard({ dashboards: [], open: null })).toBeUndefined();
  });

  it("opens from anywhere, Settings closed, and carries ⌘1 in the sidebar", async () => {
    hub.dashboards = [dashboard("d1", "Money"), dashboard("d0", "Overview")];
    await mount();
    act(() => openOverview());
    expect(useDesk.getState().view).toBe("dashboard");
    expect(useDashboards.getState().open).toBeNull();
    expect(view().getAttribute("aria-label")).toBe("Overview");
    const side = screen.getByRole("list", { name: "Dashboards" });
    expect(within(side).getByRole("button", { name: "Overview" }).getAttribute("aria-keyshortcuts")).toBe("Meta+1");
    expect(within(side).getByRole("button", { name: "Money" }).getAttribute("aria-keyshortcuts")).toBeNull();
  });

  it("reads what waits on you every minute while it shows, as Desk's start", async () => {
    vi.mocked(useFloorTick).mockClear();
    hub.dashboards = [dashboard("d0", "Overview")];
    await mount(null);
    expect(vi.mocked(useFloorTick).mock.calls.every(([on]) => on)).toBe(true);
    expect(useFloorTick).toHaveBeenCalled();
  });

});

describe("a Desk without its own hub", () => {
  const remote = { id: "w", url: "https://w", label: "Work", local: false, revision: "t" } as HubAccount;
  const shell = () =>
    render(
      <>
        <DashboardsSection />
        <DashboardView />
      </>,
    );

  it("starts on what needs you on its other hubs, and on the Overview once its own hub is there", async () => {
    useChat.setState({ hubs: [remote], hubFeatures: { w: new Set([NEEDS_FEATURE]) } });
    act(() => openOverview());
    shell();
    expect(view().getAttribute("aria-label")).toBe("Needs you");
    expect(screen.getByRole("heading", { name: "Nothing needs you" })).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Dashboards" })).toBeNull();
    hub.dashboards = [dashboard("d0", "Overview")];
    act(() => useChat.setState({ hubs: [local, remote], hubFeatures: { local: new Set([LIBRARY_FEATURE]), w: new Set([NEEDS_FEATURE]) } }));
    await settled();
    await settled();
    expect(view().getAttribute("aria-label")).toBe("Overview");
  });

  it("waits for its own hub while it starts, rather than flashing what needs you", () => {
    useChat.setState({ hubs: [local, remote], hubFeatures: { w: new Set([NEEDS_FEATURE]) } });
    shell();
    expect(screen.getByText("Dashboards need Desk’s own hub, which isn’t running just now.")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Nothing needs you" })).toBeNull();
  });

  it("keeps the Overview's row, saying why, while no hub lists what needs you", () => {
    useChat.setState({ hubs: [remote], hubFeatures: {} });
    shell();
    expect(screen.getByText("Dashboards need Desk’s own hub, which isn’t running just now.")).toBeTruthy();
    expect(within(screen.getByRole("list", { name: "Dashboards" })).getByRole("button", { name: "Overview" })).toBeTruthy();
  });
});
