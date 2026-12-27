import { act, cleanup, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyConversation } from "../chat/conversation";
import { useChat } from "../chat/store";
import { threadKey } from "../chat/thread";
import { FEATURES } from "../chat/types";
import { useDashboards } from "../dashboards/store";
import { HubError } from "../hub/client";
import { useDesk } from "../hub/store";
import type { RoomMessage } from "../hub/types";
import type { ListedThread } from "./list";
import { useUi } from "../shell/ui";
import { ROOM_PAGE, selectThread, stageWanted, useThreads } from "./store";
import { helperChild } from "./testing";
import { ThreadsDock, useThreadsLayout, useThreadUnloaded } from "./ThreadsView";

// The view between the sidebar and main: folded to its slim bar, open as a
// list, and back, on whichever hub it lists from.

vi.mock("@workforce/rich", () => ({
  RichHostProvider: ({ children }: { children: ReactNode }) => children,
  RichMarkdown: ({ text }: { text: string }) => text,
}));

const listed = vi.hoisted(() => ({ threads: [] as ListedThread[] }));
vi.mock("../chat/thread", async (orig) => ({
  ...(await orig<typeof import("../chat/thread")>()),
  fetchThreadPage: async () => listed.threads,
}));
vi.mock("../chat/history", async (orig) => ({
  ...(await orig<typeof import("../chat/history")>()),
  fetchHistory: async () => ({ messages: [], more: false }),
}));

const helpers = vi.hoisted(() => ({ stop: vi.fn(async () => undefined), resume: vi.fn(async () => ({ lifted: null as string | null, said: null as string | null })) }));
vi.mock("../chat/channels", async (orig) => ({
  ...(await orig<typeof import("../chat/channels")>()),
  stopHelper: helpers.stop,
  resumeHelper: helpers.resume,
}));

const at = new Date().toISOString();
const thread = (parent: string, extra: Partial<ListedThread> = {}): ListedThread => ({
  parent,
  replies: 3,
  lastAt: at,
  authors: ["agent"],
  working: false,
  name: `Name of ${parent}`,
  snippet: { who: "agent", text: `Latest in ${parent}`, at },
  mark: null,
  helper: null,
  origin: null,
  unread: null,
  anchor: null,
  ...extra,
});

const hub = (features: string[]) =>
  useChat.setState({
    hubs: [{ id: "h", label: "Hub", url: "http://hub.test", local: false }] as never,
    roster: [{ hubId: "h", id: "kestrel", name: "Kestrel", model: null, provider: null, isDefault: false }] as never,
    rosterRead: true,
    hubFeatures: { h: new Set([FEATURES.dmThreads, ...features]) },
  });

/** The dock, with `columns` open on the stage's right. */
function Dock({ columns = 0 }: { columns?: number }) {
  return <ThreadsDock layout={useThreadsLayout(columns)} />;
}

Element.prototype.scrollIntoView = () => {};

const fresh = useThreads.getState();
beforeEach(() => {
  useThreads.setState(fresh, true);
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
});
afterEach(cleanup);

describe("ThreadsDock", () => {
  it("opens from its slim bar, folds back to it, and opens again", async () => {
    hub([FEATURES.threads]);
    listed.threads = [thread("a", { mark: "needs" }), thread("b", { mark: "running" })];
    render(<Dock />);
    const bar = await screen.findByRole("complementary", { name: "Threads, closed" });
    expect(await within(bar).findByText("need you", { exact: false })).toBeTruthy();
    fireEvent.click(within(bar).getAllByRole("button", { name: /^Open Threads/ })[0]!);
    expect(await screen.findByText("Name of a")).toBeTruthy();
    expect(screen.queryByRole("complementary", { name: "Threads, closed" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Close Threads" }));
    expect(useThreads.getState().open).toBe(false);
    fireEvent.click(screen.getAllByRole("button", { name: /^Open Threads/ })[1]!);
    expect(useThreads.getState().open).toBe(true);
  });

  it("opens on the list when the last thread open is gone", async () => {
    hub([FEATURES.threads]);
    listed.threads = [thread("a")];
    useThreads.setState({ open: true, selected: { kind: "dm", hub: "h", agent: "retired-agent", parent: "x" } });
    render(<Dock />);
    await act(async () => undefined);
    expect(useThreads.getState().selected).toBeNull();
    expect(await screen.findByText("Name of a")).toBeTruthy();
  });

  it("stays folded when the last thread open is gone, forgetting it", async () => {
    hub([FEATURES.threads]);
    listed.threads = [thread("a")];
    useThreads.setState({ open: false, selected: { kind: "dm", hub: "h", agent: "retired-agent", parent: "x" } });
    render(<Dock />);
    await act(async () => undefined);
    expect(useThreads.getState()).toMatchObject({ open: false, selected: null });
  });

  it("keeps the last thread while its hub's agents can't be read", async () => {
    hub([FEATURES.threads]);
    listed.threads = [];
    useChat.setState({ roster: [], rosterErrors: { h: "unreachable" } });
    const ref = { kind: "dm", hub: "h", agent: "kestrel", parent: "x" } as const;
    useThreads.setState({ open: false, selected: ref });
    render(<Dock />);
    await act(async () => undefined);
    expect(useThreads.getState().selected).toEqual(ref);
    useChat.setState({ rosterErrors: {} });
  });

  it("lists an older hub's threads without the tabs it can't answer", async () => {
    hub([]);
    listed.threads = [thread("a", { name: null, snippet: null }), thread("b", { name: null, snippet: null, working: true })];
    useThreads.setState({ open: true });
    render(<Dock />);
    const tabs = await screen.findByRole("tablist");
    expect(await within(tabs).findByRole("tab", { name: /Running/ })).toBeTruthy();
    expect(within(tabs).queryByRole("tab", { name: /Needs you/ })).toBeNull();
    expect(within(tabs).queryByRole("tab", { name: /Mine/ })).toBeNull();
    expect(screen.getAllByText("A thread")).toHaveLength(2);
  });

  it("sends a reply from the open thread into that thread", async () => {
    hub([FEATURES.threads]);
    listed.threads = [thread("a")];
    const send = vi.fn(() => true);
    useChat.setState({ send, connected: true, watchDm: () => undefined, release: () => undefined } as never);
    useThreads.setState({ open: true, selected: { kind: "dm", hub: "h", agent: "kestrel", parent: "a" } });
    render(<Dock />);
    const box = await screen.findByPlaceholderText("Reply in thread");
    fireEvent.change(box, { target: { value: "go ahead" } });
    fireEvent.submit(box.closest("form")!);
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith(threadKey("h/kestrel", "a"), "go ahead"));
  });

  it("gives main back when something else is picked while it's covered", async () => {
    hub([FEATURES.threads]);
    listed.threads = [thread("a")];
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1200 });
    useDesk.setState({ view: "rooms", activeRoom: null });
    useThreads.setState({ open: true, selected: { kind: "dm", hub: "h", agent: "kestrel", parent: "a" } });
    render(<Dock />);
    await screen.findByPlaceholderText("Reply in thread");
    act(() => useDesk.setState({ view: "board" }));
    expect(useThreads.getState()).toMatchObject({ open: true, selected: null });
  });

  it("stays open while main is still loading what it shows", async () => {
    hub([FEATURES.threads]);
    listed.threads = [thread("a")];
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 800 });
    useDesk.setState({ view: "dashboard" });
    useDashboards.setState({ dashboards: [] });
    useThreads.setState({ open: true, selected: null });
    render(<Dock />);
    await screen.findByText("Name of a");
    act(() => useDashboards.setState({ dashboards: [{ id: "d1", name: "Overview" }] as never }));
    expect(useThreads.getState().open).toBe(true);
    act(() => useDesk.setState({ view: "board" }));
    expect(useThreads.getState().open).toBe(false);
  });

  it("says when a room thread couldn't be read, and tries again", async () => {
    hub([FEATURES.threads]);
    listed.threads = [];
    const parent = { id: "p", roomId: "r", author: "you", content: "the parent", createdAt: at, replyCount: 1 } as RoomMessage;
    const roomMessage = vi.fn().mockRejectedValueOnce(new HubError(500, "busy")).mockResolvedValue(parent);
    const search = vi.fn(async () => []);
    useDesk.setState({ hub: { roomMessage, search, roomMessages: async () => [] } as never, connected: true, loaded: true, timelines: {}, rooms: { r: { id: "r", name: "ops" } } as never, openThread: async () => undefined } as never);
    useThreads.setState({ open: true, selected: { kind: "room", room: "r", thread: "p" } });
    render(<Dock />);
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    await vi.waitFor(() => expect(roomMessage).toHaveBeenCalledTimes(2));
    expect(screen.queryByText("This thread couldn’t be read.", { exact: false })).toBeNull();
    useDesk.setState({ hub: null, rooms: {}, timelines: {} } as never);
  });

  it("pages on through replies that add no thread, to the end", async () => {
    hub([FEATURES.threads]);
    listed.threads = [];
    const ago = (n: number) => new Date(Date.now() - n * 60_000).toISOString();
    const parent = { id: "p", roomId: "r", author: "you", content: "the parent", createdAt: ago(999), replyCount: 250, lastReplyAt: ago(0) } as RoomMessage;
    const replies = Array.from({ length: 250 }, (_, i) => ({ id: `m${i}`, roomId: "r", threadId: "p", author: "you", content: `reply ${i}`, createdAt: ago(i) }) as RoomMessage);
    const search = vi.fn(async (f: { before?: string }, limit: number) =>
      replies.filter((m) => !f.before || m.createdAt < f.before).slice(0, limit).map((message) => ({ roomId: "r", message, snippet: "" })),
    );
    useDesk.setState({ hub: { search, roomMessage: async () => parent } as never, connected: true, loaded: true, timelines: {}, rooms: { r: { id: "r", name: "ops" } } as never } as never);
    useThreads.setState({ open: true });
    render(<Dock />);
    await vi.waitFor(() => expect(screen.queryByText("Loading more threads…")).toBeNull());
    expect(search).toHaveBeenCalledTimes(Math.ceil(250 / ROOM_PAGE));
    expect(screen.getByText("the parent")).toBeTruthy();
    useDesk.setState({ hub: null, rooms: {}, timelines: {} } as never);
  });

  it("gives the stage back when a column opens on it while it's covered, not when one shows late or comes back", async () => {
    hub([FEATURES.threads]);
    listed.threads = [thread("a"), thread("b")];
    useDesk.setState({ view: "rooms", activeRoom: null, openId: null });
    useChat.setState({ activeAgent: "h/kestrel", panelAgent: "h/kestrel" });
    useUi.setState({ dmThreads: { "h/kestrel": "a" } });
    const a = { kind: "dm", hub: "h", agent: "kestrel", parent: "a" } as const;
    useThreads.setState({ open: true, selected: a });
    const { rerender } = render(<Dock columns={2} />);
    await screen.findByPlaceholderText("Reply in thread");
    act(() => selectThread({ ...a, parent: "b" }));
    rerender(<Dock columns={3} />);
    expect(useThreads.getState().selected).toMatchObject({ parent: "b" });
    act(() => useChat.setState({ roster: [], rosterRead: false }));
    act(() => hub([FEATURES.threads]));
    expect(useThreads.getState().selected).toMatchObject({ parent: "b" });
    act(() => useDesk.setState({ openId: "s1" }));
    expect(useThreads.getState()).toMatchObject({ open: true, selected: null });
  });

  it("gives the stage back when what it covers is asked for again", async () => {
    hub([FEATURES.threads]);
    listed.threads = [thread("a")];
    useThreads.setState({ open: true, selected: { kind: "dm", hub: "h", agent: "kestrel", parent: "a" } });
    render(<Dock columns={2} />);
    await screen.findByPlaceholderText("Reply in thread");
    act(() => stageWanted());
    expect(useThreads.getState()).toMatchObject({ open: true, selected: null });
  });
});

describe("a helper's thread", () => {
  const open = (features: string[], over: Parameters<typeof helperChild>[0], extra: Record<string, unknown> = {}) => {
    hub([FEATURES.threads]);
    listed.threads = [thread("row-1")];
    useChat.setState({
      connected: true,
      watchDm: () => undefined,
      release: () => undefined,
      loadChannels: async () => undefined,
      channels: { "h/kestrel": [helperChild(over)] },
      threads: {},
      histories: {},
      conversations: { "h/kestrel": { ...emptyConversation(), connected: true, features: new Set(features) } },
      ...extra,
    } as never);
    useThreads.setState({ open: true, selected: { kind: "dm", hub: "h", agent: "kestrel", parent: "row-1" } });
    render(<Dock />);
  };
  const asked = { id: "row-1", role: "user" as const, content: "restore the backup", at, status: "complete" as const, tools: [] };
  const answer = { id: "ans-1", role: "assistant" as const, content: "Restored, and the row counts match.", at, status: "complete" as const, tools: [], told: true, replyTo: "row-1" };
  beforeEach(() => {
    helpers.stop.mockClear();
    helpers.resume.mockClear();
  });

  it("stops a helper at work", async () => {
    open([FEATURES.threadsAreHelpers], { running: true });
    fireEvent.click(await screen.findByRole("button", { name: "Stop" }));
    await vi.waitFor(() => expect(helpers.stop).toHaveBeenCalledWith(expect.anything(), "kestrel", "c-1"));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("resumes a paused helper, saying what holds it when nothing was lifted", async () => {
    helpers.resume.mockResolvedValueOnce({ lifted: null, said: "Your plan's limit holds it until 18:00." });
    open([FEATURES.threadsAreHelpers], { paused: "limit", pausedSaid: "Paused at its plan's limit." });
    fireEvent.click(await screen.findByRole("button", { name: "Resume" }));
    expect((await screen.findByRole("status")).textContent).toBe("Your plan's limit holds it until 18:00.");
    expect(helpers.resume).toHaveBeenCalledWith(expect.anything(), "kestrel", "c-1");
  });

  it("stops a helper at work that needs you too", async () => {
    open([FEATURES.threadsAreHelpers], { needs: 1, running: true });
    fireEvent.click(await screen.findByRole("button", { name: "Stop" }));
    await vi.waitFor(() => expect(helpers.stop).toHaveBeenCalled());
  });

  it("says why it is paused on a line of its own", async () => {
    open([FEATURES.threadsAreHelpers], { paused: "failing", pausedSaid: "Its turns failed twice: permission denied on the vault path." });
    await screen.findByRole("button", { name: "Resume" });
    expect(document.querySelector(".threads-pane-state")!.textContent!.trim()).toBe("Failed · 0 replies");
    expect(document.querySelector(".threads-pane-said")!.textContent).toBe("Its turns failed twice: permission denied on the vault path.");
  });

  it("draws no answer read with its first message on an older hub", async () => {
    open([], { state: "archived" });
    act(() => useThreads.setState({ opened: asked, openedAnswers: [answer] }));
    await screen.findByPlaceholderText("Reply in thread");
    expect(screen.queryByText("Restored, and the row counts match.")).toBeNull();
  });

  it("says nothing more once a Resume finds it running", async () => {
    open([FEATURES.threadsAreHelpers], { paused: "stop" });
    useChat.setState({ loadChannels: async () => useChat.setState({ channels: { "h/kestrel": [helperChild({ running: true })] } }) } as never);
    fireEvent.click(await screen.findByRole("button", { name: "Resume" }));
    await vi.waitFor(() => expect(helpers.resume).toHaveBeenCalled());
    expect(await screen.findByRole("button", { name: "Stop" })).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("says a refusal in plain words", async () => {
    helpers.stop.mockRejectedValueOnce(new Error("refused"));
    open([FEATURES.threadsAreHelpers], { queued: true });
    fireEvent.click(await screen.findByRole("button", { name: "Stop" }));
    expect((await screen.findByRole("status")).textContent).toBeTruthy();
  });

  it("agrees in its header and its count on an answer read with its first message, once in the thread", async () => {
    open([FEATURES.threadsAreHelpers], { state: "archived", replies: 1 });
    act(() => useThreads.setState({ opened: asked, openedAnswers: [answer] }));
    await vi.waitFor(() => expect(document.querySelector(".threads-pane-state")!.textContent!.trim()).toBe("Done · 2 replies"));
    expect(document.querySelector(".thread-count-rule")!.textContent).toContain("2 replies");
    expect(screen.getAllByText("Restored, and the row counts match.")).toHaveLength(1);
  });

  it("goes by its hub's count of replies alone in its header and its count", async () => {
    const summary = { parent: "row-1", replies: 5, lastAt: at, authors: ["agent"], working: true };
    open([FEATURES.threadsAreHelpers, FEATURES.threads], { running: true, replies: 1 }, { threads: { "h/kestrel": [summary] } });
    await screen.findByRole("button", { name: "Stop" });
    expect(document.querySelector(".threads-pane-state")!.textContent!.trim()).toBe("Running · 5 replies");
    expect(document.querySelector(".thread-count-rule")!.textContent).toContain("5 replies");
  });

  it("offers neither once it can't resume, has ended, has nothing to stop, or on an older hub", async () => {
    for (const [features, over] of [
      [[FEATURES.threadsAreHelpers], {}],
      [[FEATURES.threadsAreHelpers], { needs: 1 }],
      [[FEATURES.threadsAreHelpers], { paused: "budget", resumable: false }],
      [[FEATURES.threadsAreHelpers], { state: "archived" }],
      [[], { running: true }],
    ] as const) {
      open([...features], over);
      await screen.findByPlaceholderText("Reply in thread");
      expect(screen.queryByRole("button", { name: /^(Stop|Resume)$/ })).toBeNull();
      cleanup();
    }
  });
});

describe("what of a thread is yet to be read", () => {
  it("is all of it once a read moves nothing, and failed when a read fails", async () => {
    const key = threadKey("h/a", "p");
    const loadEarlier = vi.fn(async () => undefined);
    useChat.setState({ loadEarlier, histories: { [key]: { state: "ready", messages: [{ id: "m1" }], more: true, earlier: "idle" } } } as never);
    const { result } = renderHook(() => useThreadUnloaded({ kind: "dm", hub: "h", agent: "a", parent: "p" }, { hubId: "h", id: "a" } as never));
    expect(result.current.state).toBe("more");
    act(() => result.current.read());
    expect(loadEarlier).toHaveBeenCalledWith(key);
    expect(result.current.state).toBe("done");
    act(() => useChat.setState((s) => ({ histories: { ...s.histories, [key]: { ...s.histories[key]!, messages: [{ id: "m0" }, { id: "m1" }] as never } } })));
    expect(result.current.state).toBe("more");
    act(() => useChat.setState((s) => ({ histories: { ...s.histories, [key]: { ...s.histories[key]!, earlier: "failed" } } })));
    expect(result.current.state).toBe("failed");
  });
});
