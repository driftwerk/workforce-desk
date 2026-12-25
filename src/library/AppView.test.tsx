import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HubAccount } from "../chat/types";
import { HubError } from "../hub/client";
import library from "../styles/library.css?raw";
import type { Acted, Item, Undone } from "./api";

vi.mock("../restore/boot", () => ({ deskState: { get: () => undefined, set: () => undefined, remove: () => undefined } }));
vi.mock("../ui/askDesk", () => ({ useCanAskDesk: () => true, askDeskTo: () => true }));
const placed = vi.hoisted(() => [] as unknown[]);
vi.mock("../dashboards/store", async (original) => ({
  ...(await original<typeof import("../dashboards/store")>()),
  addToDashboard: vi.fn(async (item: unknown) => {
    placed.push(item);
    return "d1";
  }),
}));

/** A hub that keeps one app, answering its routes as the hub does. */
class AppHub {
  items: Item[] = [];
  calls: { method: string; path: string; body?: unknown }[] = [];
  acted: Acted = { said: "“Explain” is done for all 2.", done: 2, asked: 0, failed: [], undo: "c1" };
  undone: Undone = { said: "It’s undone for all 2.", failed: [], undo: null };
  answer(method: string, path: string, body?: unknown): unknown {
    this.calls.push({ method, path, body });
    if (method === "GET" && path.startsWith("/api/desk/library?") === false && path === "/api/desk/library") return { items: this.items };
    if (path === "/api/desk/library/feeds/read") {
      const asked = (body as { feeds: { id: string }[] }).feeds;
      return { feeds: asked.map(({ id }) => ({ id, frame: FRAME, rows: 2, fingerprint: "fp", error: null, fetched_at: AT, refreshing: false, sealed: false })), missing: [] };
    }
    if (path === `/api/desk/library/apps/${APP_ID}/act`) return this.acted;
    if (path === "/api/desk/library/undo/c1") return this.undone;
    throw new HubError(404, "No such route.");
  }
}

const hubs = vi.hoisted(() => new Map<string, AppHub>());
vi.mock("../hub/client", async (original) => ({
  ...(await original<typeof import("../hub/client")>()),
  hubCall: vi.fn(async (hub: { id: string }, method: string, path: string, body?: unknown) => hubs.get(hub.id)!.answer(method, path, body)),
}));

const { useChat } = await import("../chat/store");
const { useDesk } = await import("../hub/store");
const { APPS_FEATURE, LIBRARY_FEATURE } = await import("./api");
const { AppView, goAheadLine } = await import("./AppView");
const { AppsSection } = await import("./AppsSection");
const { readLibrary, resetLibrary, useLibrary } = await import("./store");
const { feedKey, resetFeeds, useFeeds } = await import("./feeds");

const AT = "2026-12-22T13:47:00Z";
const APP_ID = "a1";
const FEED_ID = "0b8f6a3e-1c2d-4e5f-8a9b-0c1d2e3f4a5b";
const FRAME = {
  columns: [
    { key: "id", label: "Id", type: "number" as const },
    { key: "desc", label: "Description", type: "text" as const },
  ],
  rows: [
    [7, "GITHUB.COM"],
    [8, "TRAINLINE"],
  ],
};
const dw = { id: "dw", url: "http://dw", label: "DW", local: true, revision: "t" } as HubAccount;
let hub: AppHub;
const settled = () => act(async () => new Promise((r) => setTimeout(r, 0)));

const app = (over: Partial<Item> = {}): Item => ({
  id: APP_ID,
  kind: "app",
  name: "Explain bank lines",
  description: "",
  status: "published",
  version: 2,
  published: 2,
  shared: false,
  mine: true,
  agent: "desk",
  updated_at: AT,
  spec: {
    parts: [{ feed: FEED_ID, view: { kind: "table", columns: ["desc"] } }],
    actions: [
      { name: "one", label: "Look", tool: "bank.look", for: "row", args: { id: "{row.id}" } },
      { name: "explain", label: "Explain picked lines", tool: "bank.explain", for: "picked", args: { id: "{row.id}" }, undo: { tool: "bank.unexplain", args: { id: "{row.id}" } } },
    ],
  },
  wired: [{ kind: "feed", id: FEED_ID, name: "Bank lines", tool: "bank.lines", refresh: { mode: "every", every_secs: 3600 } }],
  used_by: [],
  ...over,
});

const mount = async (item: Item, features = [LIBRARY_FEATURE, APPS_FEATURE]) => {
  hub.items = [item];
  useChat.setState({ hubs: [dw], hubFeatures: { dw: new Set(features) } });
  await act(() => readLibrary(dw));
  useLibrary.setState({ app: { hubId: "dw", id: APP_ID } });
  render(<AppView />);
  await settled();
  await settled();
};
const acts = () => hub.calls.filter((c) => c.path.endsWith("/act"));

beforeEach(() => {
  hub = new AppHub();
  hubs.set("dw", hub);
  resetLibrary();
  resetFeeds();
  useDesk.setState({ view: "apps" });
});
afterEach(() => {
  cleanup();
  resetFeeds();
});

describe("an app", () => {
  it("runs the picked rows on a click, says what it did, and undoes it", async () => {
    await mount(app());
    expect(screen.getByRole("heading", { name: "Explain bank lines" })).toBeTruthy();
    const explain = screen.getByRole("button", { name: "Explain picked lines" }) as HTMLButtonElement;
    expect(explain.disabled).toBe(true);
    fireEvent.click(await screen.findByLabelText("Pick row 2"));
    fireEvent.click(screen.getByLabelText("Pick row 1"));
    expect(screen.getByText(/^2 picked\. Your click is your go-ahead/)).toBeTruthy();
    expect(screen.getByText(/“Look” can’t be undone\./)).toBeTruthy();
    await act(async () => fireEvent.click(explain));
    await settled();
    expect(acts().map((c) => c.body)).toEqual([
      {
        version: 2,
        action: "explain",
        rows: [
          { id: 7, desc: "GITHUB.COM" },
          { id: 8, desc: "TRAINLINE" },
        ],
      },
    ]);
    const told = screen.getByRole("status");
    expect(within(told).getByText("“Explain” is done for all 2.")).toBeTruthy();
    expect((screen.getByLabelText("Pick row 1") as HTMLInputElement).checked).toBe(false);
    await act(async () => fireEvent.click(within(told).getByRole("button", { name: "Undo" })));
    await settled();
    expect(hub.calls.some((c) => c.path === "/api/desk/library/undo/c1")).toBe(true);
    expect(within(screen.getByRole("status")).getByText("It’s undone for all 2.")).toBeTruthy();
    expect(within(screen.getByRole("status")).queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("forgets the rows picked once their feed's data changes", async () => {
    await mount(app());
    fireEvent.click(await screen.findByLabelText("Pick row 1"));
    expect(screen.getByText(/^1 picked\./)).toBeTruthy();
    const key = feedKey("dw", FEED_ID);
    act(() => useFeeds.setState((s) => ({ frames: { ...s.frames, [key]: { ...s.frames[key]!, frame: { ...FRAME, rows: [[9, "BAKERY"], ...FRAME.rows] } } } })));
    expect((screen.getByLabelText("Pick row 1") as HTMLInputElement).checked).toBe(false);
    expect((screen.getByRole("button", { name: "Explain picked lines" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("acts on one row from its button, with every column of its feed", async () => {
    hub.acted = { said: "“Look” is done.", done: 1, asked: 0, failed: [], undo: null };
    await mount(app());
    const [first] = await screen.findAllByRole("button", { name: "Look" });
    await act(async () => fireEvent.click(first!));
    await settled();
    expect(acts()[0]?.body).toEqual({ version: 2, action: "one", rows: [{ id: 7, desc: "GITHUB.COM" }] });
    expect(within(screen.getByRole("status")).queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("runs the published version while a newer draft waits, and says a draft's click waits in Needs you", async () => {
    await mount(app({ status: "draft", published: null, version: 3 }));
    expect(screen.getByText(/This version is a draft, so each click waits for a go-ahead in Needs you\./)).toBeTruthy();
    cleanup();
    expect(goAheadLine(true, 0, [])).toBe("Your click is your go-ahead, so it’s done straight away unless someone else must approve it, and you can undo it for ten minutes.");
  });

  it("can't be clicked on a workspace that doesn't run apps' actions", async () => {
    await mount(app(), [LIBRARY_FEATURE]);
    expect(screen.getByText("This workspace can’t run apps’ actions yet.")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Look" }).every((b) => (b as HTMLButtonElement).disabled)).toBe(true);
  });

  it("is added to a dashboard following what's published, or a draft at its version", async () => {
    await mount(app());
    fireEvent.click(screen.getByRole("button", { name: "Add to a dashboard" }));
    await settled();
    expect(placed.at(-1)).toEqual({ hub: "dw", item: APP_ID, version: undefined });
    expect(screen.getByText("Added “Explain bank lines” to a dashboard.")).toBeTruthy();
  });

  it("says when it's gone", () => {
    render(<AppView />);
    expect(screen.getByText(/isn’t in your Library any more/)).toBeTruthy();
  });
});

describe("the sidebar's Apps", () => {
  it("lists each app, a draft marked, and opens one", async () => {
    hub.items = [app(), app({ id: "a2", name: "Security scan", status: "draft", published: null })];
    useChat.setState({ hubs: [dw], hubFeatures: { dw: new Set([LIBRARY_FEATURE, APPS_FEATURE]) } });
    await act(() => readLibrary(dw));
    useDesk.setState({ view: "dashboard" });
    render(<AppsSection />);
    const scan = screen.getByRole("button", { name: /Security scan/ });
    expect(within(scan).getByText("draft")).toBeTruthy();
    fireEvent.click(scan);
    expect(useDesk.getState().view).toBe("apps");
    expect(useLibrary.getState().app).toEqual({ hubId: "dw", id: "a2" });
    expect(scan.getAttribute("aria-current")).toBe("page");
    fireEvent.click(screen.getByRole("button", { name: "All apps in the Library" }));
    expect(useDesk.getState().view).toBe("library");
    expect(useLibrary.getState().kind).toBe("app");
  });
});

describe("the app screen's layout", () => {
  const rule = (selector: string) => new RegExp(`\\n\\${selector} \\{([^}]*)\\}`).exec(library)?.[1] ?? "";

  it("is a screen like every other, its header below the top bar", async () => {
    await mount(app());
    const main = screen.getByRole("main", { name: "Explain bank lines" });
    expect(main.classList.contains("screen")).toBe(true);
    expect(within(main).getByRole("banner").classList.contains("screen-head")).toBe(true);
  });

  it("starts its empty state below the top bar too", () => {
    render(<AppView />);
    expect(screen.getByRole("main", { name: "Apps" }).classList.contains("screen")).toBe(true);
    expect(rule(".lib-app-gone")).toContain("padding: calc(var(--title-h) + 2px)");
  });
});
