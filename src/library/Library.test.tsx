import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HubAccount } from "../chat/types";
import { HubError } from "../hub/client";
import type { FeedRead, Item } from "./api";

vi.mock("../restore/boot", () => ({ deskState: { get: () => undefined, set: () => undefined, remove: () => undefined } }));
const asks = vi.hoisted(() => ({ said: [] as string[], can: true }));
vi.mock("../ui/askDesk", () => ({
  useCanAskDesk: () => asks.can,
  askDeskTo: (text: string) => {
    asks.said.push(text);
    return true;
  },
}));

/** A hub's Library for tests, answering its routes as the hub does. */
class LibraryHub {
  items: Item[] = [];
  calls: { method: string; path: string; body?: unknown }[] = [];
  refuse: string | null = null;
  feeds: Record<string, Partial<FeedRead>> = {};
  /** Holds the next answer back until it settles. */
  gate: Promise<void> | null = null;
  async held(method: string, path: string, body?: unknown): Promise<unknown> {
    const gate = this.gate;
    this.gate = null;
    const answer = this.answer(method, path, body);
    await gate;
    return answer;
  }
  answer(method: string, path: string, body?: unknown): unknown {
    this.calls.push({ method, path, body });
    const url = new URL(path, "http://hub");
    if (method === "GET" && url.pathname === "/api/desk/library") {
      const status = url.searchParams.get("status");
      const q = (url.searchParams.get("q") ?? "").toLowerCase();
      return { items: this.items.filter((i) => (!status || i.status === status) && (!q || i.name.toLowerCase().includes(q))) };
    }
    if (method === "POST" && url.pathname === "/api/desk/library/feeds/read") {
      const asked = (body as { feeds: { id: string }[] }).feeds;
      return {
        feeds: asked.map(({ id }) => ({ id, frame: FRAME, rows: 1, fingerprint: "fp", error: null, fetched_at: AT, refreshing: false, sealed: false, ...this.feeds[id] })),
        missing: [],
      };
    }
    const [, id, act] = /^\/api\/desk\/library\/([^/]+)(?:\/(publish))?$/.exec(url.pathname) ?? [];
    const item = this.items.find((x) => x.id === id);
    if (!item) throw new HubError(404, "That isn’t in your Library any more.");
    if (method === "GET") return { entry: item, spec: item.spec, draft: null, data: item.kind === "feed" ? { frame: FRAME, rows: 1, fetched_at: AT, error: null, refreshing: false, sealed: false } : null };
    if (this.refuse) throw new HubError(409, this.refuse);
    if (method === "DELETE") {
      this.items = this.items.filter((x) => x !== item);
      return {};
    }
    if (act === "publish") Object.assign(item, (body as { draft?: boolean }).draft ? { status: "draft", published: null } : { status: "published", published: item.version });
    return { entry: item };
  }
}

const hubs = vi.hoisted(() => new Map<string, LibraryHub>());
vi.mock("../hub/client", async (original) => ({
  ...(await original<typeof import("../hub/client")>()),
  hubCall: vi.fn(async (hub: { id: string }, method: string, path: string, body?: unknown) => hubs.get(hub.id)!.held(method, path, body)),
}));

const { useChat } = await import("../chat/store");
const { useDesk } = await import("../hub/store");
const { LIBRARY_FEATURE } = await import("./api");
const { Library, SEARCH_WAIT_MS } = await import("./Library");
const { LibraryRow } = await import("./LibraryRow");
const { openLibraryItem, readLibrary, resetLibrary, useLibrary } = await import("./store");
const { feedsUnreachable, resetFeeds } = await import("./feeds");

const AT = "2026-12-22T13:47:00Z";
const FRAME = { columns: [{ key: "n", label: "Errors", type: "number" as const }], rows: [[42]] };
const FEED_ID = "0b8f6a3e-1c2d-4e5f-8a9b-0c1d2e3f4a5b";
const dw = { id: "dw", url: "http://dw", label: "DW", local: true, revision: "t" } as HubAccount;
let hub: LibraryHub;
const settled = () => act(async () => new Promise((r) => setTimeout(r, 0)));

const item = (id: string, over: Partial<Item> = {}): Item => ({
  id,
  kind: "widget",
  name: `Widget ${id}`,
  description: `What ${id} shows.`,
  status: "draft",
  version: 1,
  published: null,
  shared: false,
  mine: true,
  agent: "desk",
  updated_at: AT,
  spec: { title: `Widget ${id}`, parts: [{ feed: FEED_ID, view: { kind: "stat", value: "n" } }] },
  wired: [{ kind: "feed", id: FEED_ID, name: "Hub errors", tool: "datadog.metrics_query", refresh: { mode: "every", every_secs: 3600 } }],
  used_by: [],
  ...over,
});

const errorsFeed = item(FEED_ID, {
  kind: "feed",
  name: "Hub errors",
  status: "published",
  published: 1,
  spec: {},
  wired: [{ kind: "tool", tool: "datadog.metrics_query", refresh: { mode: "every", every_secs: 3600 } }],
  used_by: [
    { id: "w1", kind: "widget", name: "Error rate" },
    { id: "w2", kind: "widget", name: "Error budget" },
  ],
});

const mount = async () => {
  render(<Library />);
  await settled();
  await settled();
};
const aside = () => screen.getByRole("complementary", { name: "Details" });
const listCalls = () => hub.calls.filter((c) => c.method === "GET" && c.path.startsWith("/api/desk/library") && !/library\/[^?]/.test(c.path));

beforeEach(() => {
  hub = new LibraryHub();
  hubs.set("dw", hub);
  resetLibrary();
  resetFeeds();
  asks.said.length = 0;
  asks.can = true;
  useChat.setState({ hubs: [dw], hubFeatures: { dw: new Set([LIBRARY_FEATURE]) } });
  useDesk.setState({ view: "library" });
});
afterEach(() => {
  cleanup();
  resetFeeds();
  vi.useRealTimers();
});

describe("the Library", () => {
  it("is a screen of the main area, its header below the top bar", async () => {
    await mount();
    const main = screen.getByRole("main", { name: "Library" });
    expect(main.classList).toContain("screen");
    expect(main.querySelector("header")?.classList).toContain("screen-head");
    expect(aside().classList).toContain("screen-side");
  });

  it("lists widgets first, with each tab's count, and switches tabs", async () => {
    hub.items = [item("w1"), item("w2", { status: "published", published: 1 }), errorsFeed];
    await mount();
    const tabs = screen.getByRole("tablist", { name: "Kind" });
    expect(within(tabs).getAllByRole("tab").map((t) => t.textContent)).toEqual(["Widgets 2", "Apps 0", "Feeds 1"]);
    expect(within(tabs).getByRole("tab", { name: /Widgets/ }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("button", { name: /Widget w1/ })).toBeTruthy();
    fireEvent.click(within(tabs).getByRole("tab", { name: /Apps/ }));
    expect(screen.getByText("No apps yet. Ask Desk to make one.")).toBeTruthy();
    fireEvent.click(within(tabs).getByRole("tab", { name: /Feeds/ }));
    expect(screen.getByRole("button", { name: /Hub errors/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Widget w1/ })).toBeNull();
  });

  it("opens at an item, on its own kind's tab, reading the whole Library when a search hides it", async () => {
    hub.items = [item("w1"), errorsFeed];
    useLibrary.setState({ query: { status: null, q: "w1" } });
    await mount();
    await act(() => openLibraryItem(FEED_ID, "dw"));
    expect(useLibrary.getState().query).toEqual({ status: null, q: "" });
    expect(screen.getByRole("tablist", { name: "Kind" }).querySelector("[aria-selected='true']")?.textContent).toBe("Feeds 1");
    expect(within(aside()).getByRole("heading", { name: "Hub errors" })).toBeTruthy();
  });

  it("moves between tabs with the arrow keys, Home and End, one tab in the Tab order", async () => {
    hub.items = [item("w1"), errorsFeed];
    await mount();
    const tab = (name: RegExp) => within(screen.getByRole("tablist", { name: "Kind" })).getByRole("tab", { name });
    expect([/Widgets/, /Apps/, /Feeds/].map((n) => tab(n).tabIndex)).toEqual([0, -1, -1]);
    expect(screen.getByRole("tabpanel", { name: /Widgets/ })).toBeTruthy();
    fireEvent.keyDown(tab(/Widgets/), { key: "ArrowLeft" });
    expect(tab(/Feeds/).getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(tab(/Feeds/));
    expect(screen.getByRole("tabpanel", { name: /Feeds/ })).toBeTruthy();
    fireEvent.keyDown(tab(/Feeds/), { key: "Home" });
    expect(document.activeElement).toBe(tab(/Widgets/));
    fireEvent.keyDown(tab(/Widgets/), { key: "ArrowRight" });
    expect(screen.getByText("No apps yet. Ask Desk to make one.").getAttribute("role")).toBe("tabpanel");
    fireEvent.keyDown(tab(/Apps/), { key: "End" });
    expect(tab(/Feeds/).tabIndex).toBe(0);
  });

  it("says each card's status in words", async () => {
    hub.items = [item("w1"), item("w2", { status: "published", published: 1 }), item("w3", { status: "published", published: 1, version: 2 })];
    await mount();
    expect(within(screen.getByRole("button", { name: /Widget w1/ })).getByText("Draft")).toBeTruthy();
    expect(within(screen.getByRole("button", { name: /Widget w2/ })).getByText("Published")).toBeTruthy();
    expect(within(screen.getByRole("button", { name: /Widget w3/ })).getByText("Published, with draft changes")).toBeTruthy();
  });

  it("sends what's typed in the search as q, once typing stops", async () => {
    hub.items = [item("alpha"), item("beta")];
    await mount();
    vi.useFakeTimers();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search the Library" }), { target: { value: "alp" } });
    fireEvent.change(screen.getByRole("searchbox", { name: "Search the Library" }), { target: { value: "alpha" } });
    await act(async () => vi.advanceTimersByTimeAsync(SEARCH_WAIT_MS));
    vi.useRealTimers();
    await settled();
    expect(listCalls().at(-1)!.path).toBe("/api/desk/library?q=alpha");
    expect(listCalls().filter((c) => c.path.includes("q=alp"))).toHaveLength(1);
    expect(screen.queryByRole("button", { name: /Widget beta/ })).toBeNull();
    expect(screen.getByRole("button", { name: /Widget alpha/ })).toBeTruthy();
  });

  it("sends the status filter, pressed in, and says when nothing matches", async () => {
    hub.items = [item("w1")];
    await mount();
    const group = screen.getByRole("group", { name: "Status" });
    fireEvent.click(within(group).getByRole("button", { name: "Published" }));
    await settled();
    expect(listCalls().at(-1)!.path).toBe("/api/desk/library?status=published");
    expect(within(group).getByRole("button", { name: "Published" }).getAttribute("aria-pressed")).toBe("true");
    expect(within(group).getByRole("button", { name: "All" }).getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByText("Nothing here matches that.")).toBeTruthy();
  });

  it("shows a widget's wiring, where it's used and its look, and previews it live", async () => {
    hub.items = [item("w1")];
    await mount();
    const details = aside();
    expect(within(details).getByText("Feed: Hub errors")).toBeTruthy();
    expect(within(details).getByText("datadog.metrics_query · every hour")).toBeTruthy();
    expect(within(details).getByText("Not on a dashboard yet")).toBeTruthy();
    expect(within(details).getByText("Follows the dashboard’s theme.")).toBeTruthy();
    await vi.waitFor(() => expect(hub.calls.some((c) => c.path === "/api/desk/library/feeds/read")).toBe(true));
    const preview = within(details).getByRole("region", { name: "Widget w1" });
    expect(within(preview).getByText("datadog.metrics_query")).toBeTruthy();
  });

  it("shows a feed's own tool, the widgets that show it, and its data", async () => {
    hub.items = [errorsFeed];
    await mount();
    fireEvent.click(screen.getByRole("tab", { name: /Feeds/ }));
    await settled();
    const details = aside();
    expect(within(details).getByText("Reads with datadog.metrics_query")).toBeTruthy();
    expect(within(details).getByText("every hour")).toBeTruthy();
    expect(within(details).getByText("Shown by 2 widgets: Error rate, Error budget")).toBeTruthy();
    await vi.waitFor(() => expect(within(details).getByRole("columnheader", { name: "Errors" })).toBeTruthy());
    expect(within(details).getByRole("cell", { name: "42" })).toBeTruthy();
  });

  it("says a widget that can't be shown, never crashing", async () => {
    hub.items = [item("w1", { spec: { parts: [] } })];
    await mount();
    expect(within(aside()).getByText(/This widget can’t be shown: /)).toBeTruthy();
  });

  it("says when a feed's last fetch failed, and what it still shows", async () => {
    hub.items = [errorsFeed];
    hub.feeds[FEED_ID] = { error: "Datadog isn’t connected for you any more. Ask Desk to connect it again." };
    await mount();
    fireEvent.click(screen.getByRole("tab", { name: /Feeds/ }));
    await vi.waitFor(() => expect(within(aside()).getByText(/^Datadog isn’t connected for you any more\. Ask Desk to connect it again\. Showing what it had at /)).toBeTruthy());
  });

  it("greys a hub that can't be reached, and its changes can't be made", async () => {
    hub.items = [item("w1")];
    await mount();
    act(() => feedsUnreachable("dw"));
    expect(within(aside()).getByText("Can’t reach this workspace right now, so it can’t be changed.")).toBeTruthy();
    expect((within(aside()).getByRole("button", { name: "Publish" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("publishes a draft, then takes it back to a draft, reading the Library again each time", async () => {
    hub.items = [item("w1")];
    await mount();
    const before = listCalls().length;
    fireEvent.click(within(aside()).getByRole("button", { name: "Publish" }));
    await settled();
    expect(hub.calls).toContainEqual({ method: "POST", path: "/api/desk/library/w1/publish", body: {} });
    expect(listCalls().length).toBe(before + 1);
    expect(within(aside()).getByText("Published")).toBeTruthy();
    fireEvent.click(within(aside()).getByRole("button", { name: "Back to draft" }));
    await settled();
    expect(hub.calls).toContainEqual({ method: "POST", path: "/api/desk/library/w1/publish", body: { draft: true } });
    expect(within(aside()).getByText("Draft")).toBeTruthy();
  });

  it("offers someone else's shared item to look at, never to change", async () => {
    hub.items = [item("w1", { status: "published", published: 1, shared: true, mine: false })];
    await mount();
    expect(within(aside()).getByText("Shared with you. Only the person who made it can change it.")).toBeTruthy();
    for (const name of ["Publish", "Back to draft", "Change it with Desk", "Delete…"]) {
      expect(within(aside()).queryByRole("button", { name })).toBeNull();
    }
  });

  it("offers Publish for draft changes to a published item", async () => {
    hub.items = [item("w1", { status: "published", published: 1, version: 2 })];
    await mount();
    expect(within(aside()).getByRole("button", { name: "Publish" })).toBeTruthy();
    expect(within(aside()).getByRole("button", { name: "Back to draft" })).toBeTruthy();
  });

  it("deletes once asked to confirm, and its details close", async () => {
    hub.items = [item("w1"), item("w2")];
    await mount();
    fireEvent.click(within(aside()).getByRole("button", { name: "Delete…" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("Delete “Widget w1”?")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    await settled();
    expect(hub.calls).toContainEqual({ method: "DELETE", path: "/api/desk/library/w1?force=true", body: undefined });
    expect(screen.queryByRole("button", { name: /Widget w1/ })).toBeNull();
    expect(within(aside()).getByRole("heading", { name: "Widget w2" })).toBeTruthy();
  });

  it("shows the hub's refusal in its words", async () => {
    hub.items = [item("w1")];
    hub.refuse = "Only the person who made it can publish it.";
    await mount();
    fireEvent.click(within(aside()).getByRole("button", { name: "Publish" }));
    await settled();
    expect(within(aside()).getByRole("alert").textContent).toBe("Only the person who made it can publish it.");
  });

  it("asks Desk to make one, or to change the one picked, in words", async () => {
    hub.items = [item("w1")];
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Ask Desk to make one…" }));
    fireEvent.click(within(aside()).getByRole("button", { name: "Change it with Desk" }));
    expect(asks.said).toEqual([
      "I’d like a new widget for my Library. Ask me what it should show and where its data comes from, then make it.",
      "I’d like to change the widget “Widget w1” in my Library on DW. Ask me what to change, then change it.",
    ]);
  });

  it("offers no Desk buttons when there's no Desk agent to ask", async () => {
    asks.can = false;
    hub.items = [item("w1")];
    await mount();
    expect(screen.queryByRole("button", { name: "Ask Desk to make one…" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Change it with Desk" })).toBeNull();
  });

  it("says when no workspace keeps a Library", async () => {
    useChat.setState({ hubFeatures: { dw: new Set() } });
    await mount();
    expect(screen.getByText(/None of your workspaces keeps a Library yet/)).toBeTruthy();
  });

  it("keeps only the latest read when an older one answers last", async () => {
    hub.items = [item("w1")];
    let release = () => {};
    hub.gate = new Promise((r) => (release = r));
    const older = readLibrary(dw);
    useLibrary.setState((s) => ({ query: { ...s.query, q: "nothing" } }));
    await readLibrary(dw);
    release();
    await older;
    expect(useLibrary.getState().items.dw).toEqual([]);
  });
});

describe("the Library's row", () => {
  it("shows only while a hub keeps a Library, and opens it", () => {
    useDesk.setState({ view: "rooms" });
    useChat.setState({ hubFeatures: { dw: new Set() } });
    const { rerender } = render(<LibraryRow />);
    expect(screen.queryByRole("button", { name: "Library" })).toBeNull();
    act(() => useChat.setState({ hubFeatures: { dw: new Set([LIBRARY_FEATURE]) } }));
    rerender(<LibraryRow />);
    fireEvent.click(screen.getByRole("button", { name: "Library" }));
    expect(useDesk.getState().view).toBe("library");
    expect(screen.getByRole("button", { name: "Library" }).getAttribute("aria-current")).toBe("page");
  });
});
