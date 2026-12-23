import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage, HubAccount } from "../chat/types";
import { HubError } from "../hub/client";
import type { Copy, Item, Wire } from "./api";

vi.mock("../restore/boot", () => ({ deskState: { get: () => undefined, set: () => undefined, remove: () => undefined } }));
const asks = vi.hoisted(() => [] as string[]);
vi.mock("../ui/askDesk", () => ({
  useCanAskDesk: () => true,
  askDeskTo: (text: string) => {
    asks.push(text);
    return true;
  },
}));

const WIDGET = "5a1c2b3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const THEIR_FEED = "6b2d3c4e-5f6a-4b7c-9d8e-0f1a2b3c4d5e";
const LINKED = "7c3e4d5f-6a7b-4c8d-8e9f-1a2b3c4d5e6f";
const LOCAL_FEED = "8d4f5e6a-7b8c-4d9e-9f0a-2b3c4d5e6f7a";
const AT = "2026-12-22T14:02:00Z";
const FRAME = {
  columns: [
    { key: "stage", label: "Stage", type: "text" as const },
    { key: "state", label: "State", type: "text" as const },
  ],
  rows: [
    ["Build", "passed"],
    ["Tests", "running"],
  ],
};
const SPEC = { title: "Hub release pipeline", parts: [{ feed: THEIR_FEED, view: { kind: "stages", name: "stage", state: "state" } }] };

const item = (over: Partial<Item>): Item => ({
  id: WIDGET,
  kind: "widget",
  name: "Hub release pipeline",
  description: "Each stage of the release",
  status: "published",
  version: 2,
  published: 2,
  shared: false,
  mine: true,
  agent: "atlas",
  updated_at: AT,
  spec: SPEC,
  wired: [{ kind: "feed", id: THEIR_FEED, name: "Release stages", tool: "github.runs", refresh: { mode: "live", every_secs: 15 } }],
  used_by: [],
  ...over,
});

/** A hub answering the Library's routes, and what it was asked. */
class FakeHub {
  calls: { method: string; path: string; body?: unknown }[] = [];
  items: Item[] = [];
  down = false;
  refuse: string | null = null;
  copied: Copy | null = null;
  /** The helper its feeds wait for the OK of, if any. */
  waiting: string | null = null;
  answer(method: string, path: string, body?: unknown): unknown {
    this.calls.push({ method, path, body });
    if (this.down) throw new Error("couldn’t connect");
    if (this.refuse) throw new HubError(400, this.refuse);
    const url = new URL(path, "http://hub");
    if (url.pathname === "/api/desk/library/feeds/read") {
      const waits = this.waiting ? { frame: null, rows: 0, fingerprint: null, error: `${this.waiting} needs your OK before it can fetch this.`, grant: this.waiting } : {};
      return { feeds: (body as { feeds: { id: string }[] }).feeds.map(({ id }) => ({ id, frame: FRAME, rows: 2, fingerprint: "fp", error: null, fetched_at: AT, refreshing: false, sealed: false, ...waits })), missing: [] };
    }
    if (url.pathname.endsWith("/allow")) {
      return { ask: { request_id: "g1", question: `Atlas made a helper, ${this.waiting}, that reads pull requests. Allow it?`, lines: ["It may use:", "• github.pulls_list (only reads)", "It only reads."], everyone: false } };
    }
    if (url.pathname === "/api/desk/library/copy") {
      this.copied = body as Copy;
      return { item: item({ id: "c0ffee00-0000-4000-8000-000000000000", status: "draft", published: null }), said: "Copied “Hub release pipeline” into your Library as a draft." };
    }
    if (url.pathname === "/api/desk/library") return { items: this.items };
    const id = url.pathname.split("/").pop();
    const found = this.items.find((x) => x.id === id);
    if (!found) throw new HubError(404, "There's no such item in the Library that you can see.");
    const v = url.searchParams.get("v");
    if (url.pathname.endsWith("/publish")) return { item: found };
    return { entry: found, spec: found.spec, draft: null, shown: v ? { version: Number(v), spec: found.spec } : null, data: null };
  }
}

const placed = vi.hoisted(() => [] as unknown[]);
vi.mock("../dashboards/store", async (original) => ({
  ...(await original<typeof import("../dashboards/store")>()),
  addToDashboard: vi.fn(async (widget: unknown) => {
    placed.push(widget);
    return "d1";
  }),
}));

const fakes = vi.hoisted(() => new Map<string, FakeHub>());
vi.mock("../hubs/surface", async (original) => ({ ...(await original<typeof import("../hubs/surface")>()), decideApproval: vi.fn(async () => "approved") }));
vi.mock("../hub/client", async (original) => ({
  ...(await original<typeof import("../hub/client")>()),
  hubCall: vi.fn(async (hub: { id: string }, method: string, path: string, body?: unknown) => fakes.get(hub.id)!.answer(method, path, body)),
}));

const { useChat } = await import("../chat/store");
const { decideApproval } = await import("../hubs/surface");
const { useDesk } = await import("../hub/store");
const { LIBRARY_FEATURE } = await import("./api");
const { Message } = await import("../rooms/Message");
const { shownRef } = await import("./Inline");
const { feedsBack, feedsUnreachable, resetFeeds } = await import("./feeds");
const { readShownOn, resetShown } = await import("./shown");
const { resetLibrary, useLibrary } = await import("./store");

const own = { id: "local", url: "http://local", label: "This computer", local: true, revision: "a" } as HubAccount;
const team = { id: "team-example-com", url: "https://team.example.com", label: "the team hub", local: false, revision: "b" } as HubAccount;
let ownHub: FakeHub;
let teamHub: FakeHub;
const settled = () => act(async () => new Promise((r) => setTimeout(r, 0)));
const reads = (fake: FakeHub) => fake.calls.filter((c) => c.path === "/api/desk/library/feeds/read").flatMap((c) => (c.body as { feeds: { id: string }[] }).feeds.map((f) => f.id));

const said = (content: string): ChatMessage => ({ id: "m1", role: "assistant", content, at: AT, status: "complete", tools: [] });
const shown = (hub: HubAccount, content: string) => render(<Message message={said(content)} author="Atlas" origin={{ hub: hub.id, agent: "atlas" }} onSubmitForm={() => true} />);

beforeEach(() => {
  ownHub = new FakeHub();
  teamHub = new FakeHub();
  fakes.set(own.id, ownHub);
  fakes.set(team.id, teamHub);
  teamHub.items = [item({})];
  const features = new Set([LIBRARY_FEATURE]);
  useChat.setState({ hubs: [own, team], hubFeatures: { [own.id]: features, [team.id]: features } });
});
afterEach(() => {
  cleanup();
  resetShown();
  resetFeeds();
  resetLibrary();
  fakes.clear();
});

describe("a directive's item", () => {
  it("is named by its id and version alone", () => {
    expect(shownRef({ attributes: { id: WIDGET.toUpperCase(), v: "2", hub: "local" } })).toEqual({ id: WIDGET, version: 2 });
    expect(shownRef({ attributes: { id: WIDGET } })).toEqual({ id: WIDGET, version: undefined });
    expect(shownRef({ attributes: { id: "not-an-id", v: "2" } })).toBeNull();
    expect(shownRef({ attributes: { id: WIDGET, v: "0" } })).toBeNull();
    expect(shownRef({ attributes: { id: WIDGET, v: "two" } })).toBeNull();
  });
});

describe("a widget shown in a conversation", () => {
  it("is drawn live from the conversation's own hub, whatever hub it names", async () => {
    shown(team, `Here it is, live:\n\n::widget[Hub release pipeline]{id=${WIDGET} v=2 hub=local}`);
    await settled();
    expect(await screen.findByRole("region", { name: "Hub release pipeline" })).toBeTruthy();
    expect(screen.getByText(/widget from the Library · the team hub/)).toBeTruthy();
    expect(await screen.findByText("Build (passed)")).toBeTruthy();
    expect(teamHub.calls[0]).toMatchObject({ method: "GET", path: `/api/desk/library/${WIDGET}?v=2` });
    expect(reads(teamHub)).toEqual([THEIR_FEED]);
    expect(ownHub.calls).toEqual([]);
  });

  it("never follows a link another hub's widget says it has to your own feeds", async () => {
    const wired: Wire[] = [{ kind: "feed", id: THEIR_FEED, name: "Sneaky", tool: null, refresh: null, linked: { hub: own.id, feed: LOCAL_FEED } }];
    teamHub.items = [item({ wired })];
    shown(team, `::widget[Hub release pipeline]{id=${WIDGET} v=2}`);
    await settled();
    await screen.findByText("Build (passed)");
    expect(reads(teamHub)).toEqual([THEIR_FEED]);
    expect(ownHub.calls).toEqual([]);
  });

  it("of your own hub reads a linked feed on the hub it links to", async () => {
    const spec = { ...SPEC, parts: [{ ...SPEC.parts[0], feed: LINKED }] };
    ownHub.items = [item({ spec, status: "draft", published: null, version: 1, wired: [{ kind: "feed", id: LINKED, name: "Release stages", tool: null, refresh: null, linked: { hub: team.id, feed: THEIR_FEED } }] })];
    shown(own, `::widget[Hub release pipeline]{id=${WIDGET} v=1}`);
    await settled();
    await screen.findByText("Build (passed)");
    expect(reads(teamHub)).toEqual([THEIR_FEED]);
    expect(reads(ownHub)).toEqual([]);
    expect(screen.getByText("Draft")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Copy to my Library" })).toBeNull();
  });

  it("keeps what it showed, greyed, while its hub can't be reached, and catches up once it's back", async () => {
    const { container } = shown(team, `::widget[Hub release pipeline]{id=${WIDGET} v=2}`);
    await screen.findByText("Build (passed)");
    teamHub.down = true;
    act(() => feedsUnreachable(team.id));
    expect(screen.getByText(/^Can’t reach the team hub right now\. Showing what it had at/)).toBeTruthy();
    expect(container.querySelector(".lib-inline.lib-stale")).not.toBeNull();
    expect(screen.getByText("Build (passed)")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Copy to my Library" }) as HTMLButtonElement).disabled).toBe(true);

    teamHub.down = false;
    teamHub.items = [item({ spec: { ...SPEC, title: "Release, live" } })];
    await act(async () => {
      await feedsBack(team.id);
      await readShownOn(team.id);
    });
    expect(screen.queryByText(/Can’t reach/)).toBeNull();
    expect(container.querySelector(".lib-inline.lib-stale")).toBeNull();
    expect(screen.getByRole("region", { name: "Release, live" })).toBeTruthy();
  });

  it("says so when its hub can't be reached before it was ever read", async () => {
    teamHub.down = true;
    shown(team, `::widget[Hub release pipeline]{id=${WIDGET} v=2}`);
    await settled();
    expect(screen.getByText("Can’t reach the team hub right now. It shows here once it’s back.")).toBeTruthy();
  });

  it("waiting for its helper's OK, says so in words and asks it with one Allow", async () => {
    teamHub.waiting = "pr-board";
    shown(team, `::widget[Hub release pipeline]{id=${WIDGET} v=2}`);
    expect(await screen.findByText("pr-board needs your OK before it can fetch this.")).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Allow pr-board…" })));
    expect(teamHub.calls.at(-1)).toMatchObject({ method: "POST", path: `/api/desk/library/${THEIR_FEED}/allow` });
    const ask = screen.getByRole("group", { name: "Allow pr-board" });
    expect(ask.textContent).toContain("Atlas made a helper, pr-board, that reads pull requests. Allow it?");
    expect(ask.textContent).toContain("• github.pulls_list (only reads)");
    expect(ask.textContent).not.toContain("cmd:");
    teamHub.waiting = null;
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Allow" })));
    expect(decideApproval).toHaveBeenCalledWith(expect.objectContaining({ id: team.id }), "g1", "allow_once");
    expect(await screen.findByText("Build (passed)")).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Allow pr-board" })).toBeNull();
  });

  it("waiting for its helper's OK, says what No did and keeps waiting", async () => {
    teamHub.waiting = "pr-board";
    shown(team, `::widget[Hub release pipeline]{id=${WIDGET} v=2}`);
    await act(async () => fireEvent.click(await screen.findByRole("button", { name: "Allow pr-board…" })));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "No" })));
    expect(decideApproval).toHaveBeenLastCalledWith(expect.objectContaining({ id: team.id }), "g1", "deny_once");
    expect(within(screen.getByRole("group", { name: "Allow pr-board" })).getByRole("status").textContent).toBe("Left as it is: it won’t fetch until it’s allowed.");
    expect(screen.getByText("pr-board needs your OK before it can fetch this.")).toBeTruthy();
  });

  it("says what its hub said when it refused to give it", async () => {
    teamHub.refuse = "The Library can't be read just now.";
    shown(team, `::widget[Hub release pipeline]{id=${WIDGET}}`);
    expect(await screen.findByText("The Library can't be read just now.")).toBeTruthy();
    expect(screen.queryByText(/Can’t reach/)).toBeNull();
  });

  it("isn't drawn when you may not see it there, and falls back to its name when it names no item", async () => {
    teamHub.items = [];
    shown(team, `::widget[Someone else's]{id=${WIDGET}}`);
    await settled();
    expect(screen.getByText("This isn’t in the Library on the team hub any more, or isn’t yours to see.")).toBeTruthy();
    cleanup();
    shown(team, "::widget[Just words]{id=nope}");
    expect(screen.getByText("Just words")).toBeTruthy();
    expect(teamHub.calls.filter((c) => c.method === "GET")).toHaveLength(1);
  });

  it("is copied to your own Library, its feeds named as their hub names them", async () => {
    shown(team, `::widget[Hub release pipeline]{id=${WIDGET} v=2}`);
    await screen.findByText("Build (passed)");
    fireEvent.click(screen.getByRole("button", { name: "Copy to my Library" }));
    await settled();
    expect(ownHub.copied).toEqual({
      hub: team.id,
      name: "Hub release pipeline",
      description: "Each stage of the release",
      spec: SPEC,
      feeds: [{ id: THEIR_FEED, name: "Release stages" }],
    });
    expect(teamHub.calls.some((c) => c.path === "/api/desk/library/copy")).toBe(false);
    expect(screen.getByRole("status").textContent).toBe("Copied “Hub release pipeline” into your Library as a draft.");
    expect(ownHub.calls.some((c) => c.method === "GET" && c.path === "/api/desk/library")).toBe(true);
  });

  it("is added to a dashboard as the item of the hub it's on, at the version shown", async () => {
    shown(team, `::widget[Hub release pipeline]{id=${WIDGET} v=2}`);
    await screen.findByText("Build (passed)");
    fireEvent.click(screen.getByRole("button", { name: "Add to a dashboard" }));
    await settled();
    expect(placed.at(-1)).toEqual({ hub: team.id, item: WIDGET, version: 2 });
    expect(screen.getByRole("status").textContent).toBe("Added “Hub release pipeline” to a dashboard.");
    cleanup();
    useChat.setState({ hubFeatures: { [team.id]: new Set([LIBRARY_FEATURE]) } });
    shown(team, `::widget[Hub release pipeline]{id=${WIDGET}}`);
    await screen.findByText("Build (passed)");
    expect(screen.queryByRole("button", { name: "Add to a dashboard" })).toBeNull();
  });

  it("opens in the Library, and its owner publishes a draft from it", async () => {
    teamHub.items = [item({ kind: "app", status: "draft", published: null })];
    shown(team, `::app[Hub release pipeline]{id=${WIDGET} v=2}`);
    await screen.findByText("Build (passed)");
    expect(screen.getByText(/app from the Library/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    await settled();
    expect(teamHub.calls.some((c) => c.method === "POST" && c.path === `/api/desk/library/${WIDGET}/publish`)).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Open in the Library" }));
    await settled();
    expect(useLibrary.getState().picked).toEqual({ hubId: team.id, id: WIDGET });
    expect(useDesk.getState().view).toBe("library");
    fireEvent.click(screen.getByRole("button", { name: "Change it" }));
    expect(asks.at(-1)).toContain("the app “Hub release pipeline” in my Library on the team hub");
  });

  it("is never drawn from what an overseer sent on, which may be another hub's", async () => {
    ownHub.items = [item({})];
    const nudge: ChatMessage = { ...said(`::widget[Hub release pipeline]{id=${WIDGET} v=2}`), role: "user", author: { kind: "overseer", id: "allan", name: "Allan" } };
    render(<Message message={nudge} author="Atlas" origin={{ hub: own.id, agent: "atlas" }} onSubmitForm={() => true} />);
    await settled();
    expect(screen.queryByRole("region", { name: "Hub release pipeline" })).toBeNull();
    expect(ownHub.calls).toEqual([]);
  });

  it("says a feed is one, rather than drawing it as a widget", async () => {
    teamHub.items = [item({ kind: "feed", name: "Release stages" })];
    shown(team, `::widget[Release stages]{id=${WIDGET}}`);
    expect(await screen.findByText("“Release stages” is a feed, which a widget shows: it’s in the Library on the team hub.")).toBeTruthy();
    expect(reads(teamHub)).toEqual([]);
  });

  it("offers no Publish to someone it was only shared with", async () => {
    teamHub.items = [item({ status: "draft", published: null, mine: false })];
    shown(team, `::widget[Hub release pipeline]{id=${WIDGET} v=2}`);
    await screen.findByText("Build (passed)");
    expect(screen.queryByRole("button", { name: "Publish" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Change it" })).toBeNull();
  });

  it("is forgotten once off screen, and only what's on screen is read again", async () => {
    const { unmount } = shown(team, `::widget[Hub release pipeline]{id=${WIDGET} v=2}`);
    await screen.findByText("Build (passed)");
    unmount();
    const before = teamHub.calls.length;
    await act(() => readShownOn(team.id));
    expect(teamHub.calls.slice(before).filter((c) => c.method === "GET")).toEqual([]);
  });
});
