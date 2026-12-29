import { act, cleanup, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyConversation } from "../chat/conversation";
import { useChat } from "../chat/store";
import { threadKey } from "../chat/thread";
import { FEATURES } from "../chat/types";
import { useDesk, VIEWS } from "../hub/store";
import type { ListedThread } from "./list";
import { useUi } from "../shell/ui";
import { selectThread, setThreadsOpen, stageWanted, useThreads } from "./store";
import { helperChild } from "./testing";
import { ThreadsDock, useOtherColumns, useThreadPanel, useThreadsLayout, useThreadUnloaded } from "./ThreadsView";
import { BAR_PX, stageMin, ThreadsPlace } from "./layout";
import { SIDE_WIDTH } from "../shell/sideWidth";

// The view on the far right of an agent's chat: folded to its slim bar,
// open as a list, and back, on whichever hub it lists from.

vi.mock("@workforce/rich", () => ({
  RichHostProvider: ({ children }: { children: ReactNode }) => children,
  RichMarkdown: ({ text }: { text: string }) => text,
}));

const listed = vi.hoisted(() => ({ threads: [] as ListedThread[], of: {} as Record<string, ListedThread[]> }));
vi.mock("../chat/thread", async (orig) => ({
  ...(await orig<typeof import("../chat/thread")>()),
  fetchThreadPage: async (_hub: unknown, agent: string) => listed.of[agent] ?? listed.threads,
}));
vi.mock("../chat/history", async (orig) => ({
  ...(await orig<typeof import("../chat/history")>()),
  fetchHistory: async () => ({ messages: [], more: false }),
}));
vi.mock("../chat/search", async (orig) => ({
  ...(await orig<typeof import("../chat/search")>()),
  readAround: async (_hub: unknown, _agent: string, id: string) => ({
    around: id,
    messages: [{ id, role: "user", content: `hey, can you look at ${id}'s words`, at: "", status: "complete", tools: [] }],
    more: false,
    moreAfter: false,
  }),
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
  summary: null,
  line: null,
  ...extra,
});

/** A hub with `features` and its agent Kestrel, whose chat main shows. */
const hub = (features: string[]) => {
  useChat.setState({
    hubs: [{ id: "h", label: "Hub", url: "http://hub.test", local: false }] as never,
    roster: [{ hubId: "h", id: "kestrel", name: "Kestrel", model: null, provider: null, isDefault: false }] as never,
    rosterRead: true,
    activeAgent: "h/kestrel",
    hubFeatures: { h: new Set([FEATURES.dmThreads, ...features]) },
  });
  useDesk.setState({ view: "rooms", activeRoom: null });
};

/** The thread open on the stage's far right, with `columns` more open
 *  there, and the dock beyond them, as Desk's window places them. */
function Dock({ columns = 0 }: { columns?: number }) {
  const thread = useThreadPanel(columns);
  const layout = useThreadsLayout(columns + (thread ? 1 : 0), !!thread);
  return (
    <ThreadsPlace.Provider value={layout}>
      {thread?.element}
      <ThreadsDock layout={layout} />
    </ThreadsPlace.Provider>
  );
}

Element.prototype.scrollIntoView = () => {};

const fresh = useThreads.getState();
beforeEach(() => {
  useThreads.setState(fresh, true);
  listed.of = {};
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
    expect(await screen.findByText("Look at a's words")).toBeTruthy();
    expect(await screen.findByText("Look at b's words")).toBeTruthy();
    expect(screen.queryByText("A thread")).toBeNull();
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

  it("goes with the agent's chat, leaving no gap, and comes back as it was left", async () => {
    hub([FEATURES.threads]);
    listed.threads = [thread("a")];
    useThreads.setState({ open: true, selected: { kind: "dm", hub: "h", agent: "kestrel", parent: "a" } });
    const { container } = render(<Dock />);
    await screen.findByPlaceholderText("Reply in thread");
    expect(container.querySelector(".threads")).toBeTruthy();
    act(() => useDesk.setState({ view: "board" }));
    expect(container.innerHTML).toBe("");
    expect(useThreads.getState()).toMatchObject({ open: true, selected: { parent: "a" } });
    act(() => useDesk.setState({ view: "rooms" }));
    expect(container.querySelector(".threads")).toBeTruthy();
    expect(await screen.findByPlaceholderText("Reply in thread")).toBeTruthy();
    act(() => setThreadsOpen(false));
    act(() => useDesk.setState({ activeRoom: "r1" }));
    expect(screen.queryByRole("complementary", { name: "Threads, closed" })).toBeNull();
    act(() => useDesk.setState({ activeRoom: null }));
    expect(screen.getByRole("complementary", { name: "Threads, closed" })).toBeTruthy();
  });

  it("is on no screen but an agent's chat", async () => {
    hub([FEATURES.threads]);
    listed.threads = [thread("a")];
    useThreads.setState({ open: true, selected: { kind: "dm", hub: "h", agent: "kestrel", parent: "a" } });
    const { container } = render(<Dock />);
    await screen.findAllByText("Name of a");
    for (const view of VIEWS.filter((v) => v !== "rooms")) {
      act(() => useDesk.setState({ view }));
      expect(container.innerHTML, view).toBe("");
    }
    act(() => useDesk.setState({ view: "rooms", activeRoom: "r1" }));
    expect(container.innerHTML, "a room").toBe("");
    act(() => useDesk.setState({ activeRoom: null }));
    act(() => useUi.getState().setAgentTab("h/kestrel", "settings"));
    expect(container.innerHTML, "the agent's settings").toBe("");
    act(() => useUi.getState().setAgentTab("h/kestrel", "chat"));
    act(() => useChat.setState({ activeAgent: null }));
    expect(container.innerHTML, "no agent").toBe("");
    act(() => useChat.setState({ activeAgent: "h/kestrel" }));
    expect(await screen.findAllByText("Name of a")).toHaveLength(2);
    expect(document.querySelectorAll(".thread-panel")).toHaveLength(1);
  });

  it("opens and closes with its shortcut over the agent's chat, and is left be on other screens", async () => {
    hub([FEATURES.threads]);
    listed.threads = [thread("a")];
    useThreads.setState({ open: false });
    render(<Dock />);
    await screen.findByRole("complementary", { name: "Threads, closed" });
    const press = () => fireEvent.keyDown(window, { code: "Backslash", key: "\\", metaKey: true });
    press();
    expect(useThreads.getState().open).toBe(true);
    press();
    expect(useThreads.getState().open).toBe(false);
    act(() => useDesk.setState({ view: "dashboard" }));
    press();
    expect(useThreads.getState().open).toBe(false);
  });

  it("lists the open agent's threads alone, and closes one of another agent's when its chat goes", async () => {
    hub([FEATURES.threads]);
    useChat.setState({
      roster: [
        { hubId: "h", id: "kestrel", name: "Kestrel", isDefault: true },
        { hubId: "h", id: "wren", name: "Wren", isDefault: false },
      ] as never,
    });
    listed.of = { kestrel: [thread("k1")], wren: [thread("w1")] };
    useThreads.setState({ open: true, selected: { kind: "dm", hub: "h", agent: "kestrel", parent: "k1" } });
    render(<Dock />);
    await screen.findByPlaceholderText("Reply in thread");
    expect(screen.getAllByText("Name of k1").length).toBeGreaterThan(0);
    expect(screen.queryByText("Name of w1")).toBeNull();
    act(() => useChat.setState({ activeAgent: "h/wren" }));
    expect(await screen.findByText("Name of w1")).toBeTruthy();
    expect(screen.queryByText("Name of k1")).toBeNull();
    expect(document.querySelector(".thread-panel")).toBeNull();
    expect(useThreads.getState().selected).toBeNull();
  });

  it("gives another agent's chat the stage when it is picked while the list covers main", async () => {
    hub([FEATURES.threads]);
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 800 });
    useChat.setState({
      roster: [
        { hubId: "h", id: "kestrel", name: "Kestrel", isDefault: true },
        { hubId: "h", id: "wren", name: "Wren", isDefault: false },
      ] as never,
    });
    listed.of = { kestrel: [thread("k1")], wren: [thread("w1")] };
    useThreads.setState({ open: true });
    render(<Dock />);
    await screen.findByText("Name of k1");
    act(() => useChat.setState({ activeAgent: "h/wren" }));
    expect(useThreads.getState().open).toBe(false);
    expect(await screen.findByRole("complementary", { name: "Threads, closed" })).toBeTruthy();
  });

  it("shows in an ordinary agent's chat with no threads yet, saying how to start one", async () => {
    hub([]);
    listed.threads = [];
    useThreads.setState({ open: true });
    render(<Dock />);
    expect(await screen.findByText("No threads with Kestrel yet")).toBeTruthy();
    expect(screen.getByText(/Hover over a message and pick Reply in thread to start one/)).toBeTruthy();
  });

  it("gives the stage back when a column opens on it while it's covered, not when one shows late or comes back", async () => {
    hub([FEATURES.threads]);
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 800 });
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
    expect(useThreads.getState()).toMatchObject({ open: false, selected: { parent: "b" } });
  });

  it("gives the stage back when what it covers is asked for again", async () => {
    hub([FEATURES.threads]);
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 800 });
    listed.threads = [thread("a")];
    useThreads.setState({ open: true, selected: { kind: "dm", hub: "h", agent: "kestrel", parent: "a" } });
    render(<Dock columns={2} />);
    await screen.findByPlaceholderText("Reply in thread");
    act(() => stageWanted());
    expect(useThreads.getState()).toMatchObject({ open: false, selected: { parent: "a" } });
  });
});

describe("the one thread open, on the far right", () => {
  it("opens a row's thread as the one panel, another row's in its place, and closes it", async () => {
    hub([FEATURES.threads]);
    listed.threads = [thread("a"), thread("b")];
    useThreads.setState({ open: true });
    render(<Dock />);
    fireEvent.click(await screen.findByRole("button", { name: /^Name of a,/ }));
    expect(await screen.findByPlaceholderText("Reply in thread")).toBeTruthy();
    expect(document.querySelectorAll(".thread-panel")).toHaveLength(1);
    expect(document.querySelector(".thread-panel h2")!.textContent).toBe("Name of a");
    fireEvent.click(screen.getByRole("button", { name: /^Name of b,/ }));
    await vi.waitFor(() => expect(document.querySelector(".thread-panel h2")!.textContent).toBe("Name of b"));
    expect(document.querySelectorAll(".thread-panel")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Close the thread" }));
    expect(document.querySelector(".thread-panel")).toBeNull();
    expect(useThreads.getState().selected).toBeNull();
  });

  it("fills the stage where a column would crowd main, closing as it goes back, not on a wide window", async () => {
    hub([FEATURES.threads]);
    listed.threads = [thread("a"), thread("b")];
    useUi.setState({ panelFocus: null });
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 800 });
    useThreads.setState({ open: true });
    render(<Dock />);
    fireEvent.click(await screen.findByRole("button", { name: /^Name of a,/ }));
    await screen.findByPlaceholderText("Reply in thread");
    expect(useUi.getState().panelFocus).toMatchObject({ kind: "thread" });
    act(() => useUi.getState().unfocusPanel());
    expect(useThreads.getState().selected, "back to main closes it, leaving main whole").toBeNull();
    expect(document.querySelector(".thread-panel")).toBeNull();
    fireEvent.click(screen.getAllByRole("button", { name: /^Open Threads/ })[0]!);
    fireEvent.click(await screen.findByRole("button", { name: /^Name of a,/ }));
    expect(useUi.getState().panelFocus).toMatchObject({ kind: "thread" });
    act(() => useUi.getState().unfocusPanel());
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
    act(() => window.dispatchEvent(new Event("resize")));
    act(() => selectThread({ kind: "dm", hub: "h", agent: "kestrel", parent: "b" }));
    expect(useUi.getState().panelFocus).toBeNull();
  });

  it("fills the stage where the thread would crowd main beside the folded bar or the other columns", async () => {
    hub([FEATURES.threads]);
    listed.threads = [thread("a"), thread("b")];
    useUi.setState({ panelFocus: null });
    Object.defineProperty(window, "innerWidth", { configurable: true, value: SIDE_WIDTH + stageMin(1) + BAR_PX - 1 });
    const { rerender } = render(<Dock />);
    await screen.findByRole("complementary", { name: "Threads, closed" });
    act(() => selectThread({ kind: "dm", hub: "h", agent: "kestrel", parent: "a" }));
    expect(useUi.getState().panelFocus).toMatchObject({ kind: "thread" });
    act(() => useUi.getState().unfocusPanel());
    Object.defineProperty(window, "innerWidth", { configurable: true, value: SIDE_WIDTH + stageMin(1) + BAR_PX });
    act(() => window.dispatchEvent(new Event("resize")));
    act(() => selectThread({ kind: "dm", hub: "h", agent: "kestrel", parent: "b" }));
    expect(useUi.getState().panelFocus).toBeNull();
    act(() => selectThread(null));
    rerender(<Dock columns={1} />);
    act(() => selectThread({ kind: "dm", hub: "h", agent: "kestrel", parent: "a" }));
    expect(useUi.getState().panelFocus).toMatchObject({ kind: "thread" });
  });

  it("fills the stage with a thread put back before the session beside it shows, counting the session from its id", async () => {
    function Restored() {
      const others = useOtherColumns();
      const thread = useThreadPanel(others);
      const layout = useThreadsLayout(others + (thread ? 1 : 0), !!thread);
      return (
        <ThreadsPlace.Provider value={layout}>
          {thread?.element}
          <ThreadsDock layout={layout} />
        </ThreadsPlace.Provider>
      );
    }
    hub([FEATURES.threads]);
    listed.threads = [thread("a")];
    useUi.setState({ panelFocus: null });
    useDesk.setState({ openId: "s1" });
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1200 });
    useThreads.setState({ selected: { kind: "dm", hub: "h", agent: "kestrel", parent: "a" } });
    try {
      render(<Restored />);
      await screen.findByPlaceholderText("Reply in thread");
      expect(useUi.getState().panelFocus).toMatchObject({ kind: "thread" });
    } finally {
      useDesk.setState({ openId: null });
    }
  });

  it("gives way to a thread opened beside a DM, and takes its place when picked again", async () => {
    hub([FEATURES.threads]);
    listed.threads = [thread("a")];
    useThreads.setState({ open: true, selected: { kind: "dm", hub: "h", agent: "kestrel", parent: "a" } });
    render(<Dock />);
    await screen.findByPlaceholderText("Reply in thread");
    act(() => useUi.getState().setDmThread("h/kestrel", "a"));
    expect(useThreads.getState().selected).toBeNull();
    act(() => selectThread({ kind: "dm", hub: "h", agent: "kestrel", parent: "a" }));
    expect(useUi.getState().dmThreads).toEqual({});
    expect(document.querySelectorAll(".thread-panel")).toHaveLength(1);
  });

  it("heads the thread with what it's about, from its loaded start, never as just a thread", async () => {
    hub([FEATURES.threads]);
    listed.threads = [thread("p", { name: null, snippet: null })];
    useChat.setState({ histories: { "h/kestrel": { messages: [{ id: "p", role: "user", content: "#ok so rotate the signing key tonight?", at, status: "complete", tools: [] }], more: false, state: "ready" } } as never });
    useThreads.setState({ open: true, selected: { kind: "dm", hub: "h", agent: "kestrel", parent: "p" } });
    render(<Dock />);
    await vi.waitFor(() => expect(document.querySelector(".thread-panel h2")!.textContent).toBe("Rotate the signing key tonight?"));
    useChat.setState({ histories: {} });
  });
});

describe("the thread in the list's place, where both don't fit", () => {
  const middling = () => Object.defineProperty(window, "innerWidth", { configurable: true, value: 1200 });
  const resize = (w: number) => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: w });
    act(() => window.dispatchEvent(new Event("resize")));
  };
  const list = () => document.querySelector<HTMLElement>(".threads")!;
  const a = { kind: "dm", hub: "h", agent: "kestrel", parent: "a" } as const;

  it("swaps a row's thread in for the list, focus with it, and goes back to the list and its row", async () => {
    hub([FEATURES.threads]);
    listed.threads = [thread("a"), thread("b")];
    middling();
    useThreads.setState({ open: true });
    render(<Dock />);
    const row = await screen.findByRole("button", { name: /^Name of a,/ });
    row.focus();
    fireEvent.click(row);
    await screen.findByPlaceholderText("Reply in thread");
    expect(list().hidden).toBe(true);
    const back = screen.getByRole("button", { name: "Back to Threads" });
    expect(document.activeElement).toBe(back);
    fireEvent.click(back);
    expect(useThreads.getState()).toMatchObject({ open: true, selected: null });
    expect(document.querySelector(".thread-panel")).toBeNull();
    expect(list().hidden).toBe(false);
    await vi.waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: /^Name of a,/ })));
  });

  it("keeps the list beside the thread in a wide window, with no way back", async () => {
    hub([FEATURES.threads]);
    listed.threads = [thread("a")];
    useThreads.setState({ open: true, selected: a });
    render(<Dock />);
    await screen.findByPlaceholderText("Reply in thread");
    expect(list().hidden).toBe(false);
    expect(screen.queryByRole("button", { name: "Back to Threads" })).toBeNull();
    resize(1200);
    expect(list().hidden).toBe(true);
    expect(screen.getByRole("button", { name: "Back to Threads" })).toBeTruthy();
    resize(1440);
    expect(list().hidden).toBe(false);
    expect(useThreads.getState().selected).toMatchObject({ parent: "a" });
  });

  it("folds rather than cover the thread open as the window narrows, keeping the thread", async () => {
    hub([FEATURES.threads]);
    listed.threads = [thread("a")];
    middling();
    useThreads.setState({ open: true, selected: a });
    render(<Dock />);
    await screen.findByPlaceholderText("Reply in thread");
    resize(1000);
    expect(useThreads.getState()).toMatchObject({ open: false, selected: { parent: "a" } });
    expect(document.querySelector(".thread-panel")).not.toBeNull();
    expect(await screen.findByRole("complementary", { name: "Threads, closed" })).toBeTruthy();
  });

  it("folds where it wouldn't fit beside the columns even without the thread, its bar the way back", async () => {
    hub([FEATURES.threads]);
    listed.threads = [thread("a")];
    middling();
    useThreads.setState({ open: true });
    render(<Dock columns={1} />);
    fireEvent.click(await screen.findByRole("button", { name: /^Name of a,/ }));
    await screen.findByPlaceholderText("Reply in thread");
    expect(useThreads.getState()).toMatchObject({ open: false, selected: { parent: "a" } });
    expect(screen.queryByRole("button", { name: "Back to Threads" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Close the thread" }));
    expect(await screen.findByRole("complementary", { name: "Threads, closed" })).toBeTruthy();
  });

  it("opens from its bar or its shortcut in the thread's place, closing the thread", async () => {
    hub([FEATURES.threads]);
    listed.threads = [thread("a")];
    middling();
    useThreads.setState({ open: true, selected: a });
    render(<Dock />);
    await screen.findByPlaceholderText("Reply in thread");
    expect(useThreads.getState().selected, "put back as it was left").toMatchObject({ parent: "a" });
    const press = () => fireEvent.keyDown(window, { code: "Backslash", key: "\\", metaKey: true });
    press();
    expect(await screen.findByRole("complementary", { name: "Threads, closed" })).toBeTruthy();
    expect(document.querySelector(".thread-panel")).not.toBeNull();
    fireEvent.click(screen.getAllByRole("button", { name: /^Open Threads/ })[0]!);
    expect(useThreads.getState()).toMatchObject({ open: true, selected: null });
    expect(list().hidden).toBe(false);
    act(() => selectThread(a));
    press();
    press();
    expect(useThreads.getState()).toMatchObject({ open: true, selected: null });
  });

  it("swaps in a thread opened beside the DM too, its way back closing it", async () => {
    hub([FEATURES.threads]);
    listed.threads = [thread("a")];
    middling();
    useThreads.setState({ open: true });
    render(<Dock />);
    await screen.findByRole("button", { name: /^Name of a,/ });
    act(() => useUi.getState().setDmThread("h/kestrel", "a"));
    expect(list().hidden).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Back to Threads" }));
    expect(useUi.getState().dmThreads).toEqual({});
    expect(list().hidden).toBe(false);
  });
});

describe("a row's full line", () => {
  const LONG = "Rotate the signing key tonight before the release goes out to every team";
  it("shows in a popup on hover, gone as the pointer leaves", async () => {
    hub([FEATURES.threads]);
    listed.threads = [thread("a", { name: LONG })];
    useThreads.setState({ open: true });
    render(<Dock />);
    const row = await screen.findByRole("button", { name: /^Rotate the signing key/ });
    expect(row.querySelector(".threads-name")!.textContent).not.toBe(LONG);
    fireEvent.mouseEnter(row);
    const tip = await screen.findByRole("tooltip");
    expect(tip.textContent).toBe(LONG);
    expect(row.getAttribute("aria-describedby")).toBe(tip.id);
    fireEvent.mouseLeave(row);
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("names a row by its hub's summary, its popup and its thread's header saying its whole first line", async () => {
    const line = `rotate the signing key tonight, ${"then tell every team that ships on Friday ".repeat(8)}`.trim();
    hub([FEATURES.threads]);
    listed.threads = [thread("a", { summary: "Rotate the signing key", line })];
    useThreads.setState({ open: true });
    render(<Dock />);
    const row = await screen.findByRole("button", { name: /^Rotate the signing key,/ });
    expect(row.querySelector(".threads-name")!.textContent).toBe("Rotate the signing key");
    fireEvent.mouseEnter(row);
    expect((await screen.findByRole("tooltip")).textContent).toBe(line);
    fireEvent.mouseLeave(row);
    fireEvent.click(row);
    await screen.findByPlaceholderText("Reply in thread");
    const head = document.querySelector(".thread-panel h2")!;
    expect(head.textContent).toBe("Rotate the signing key");
    expect(head.getAttribute("title")).toBe(line);
  });

  it("shows on no focus a click gives", async () => {
    hub([FEATURES.threads]);
    listed.threads = [thread("a", { name: LONG })];
    useThreads.setState({ open: true });
    render(<Dock />);
    const row = await screen.findByRole("button", { name: /^Rotate the signing key/ });
    fireEvent.mouseDown(row);
    act(() => row.focus());
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("shows on keyboard focus at once, and Escape hides it without closing the list", async () => {
    hub([FEATURES.threads]);
    listed.threads = [thread("a", { name: LONG })];
    useThreads.setState({ open: true });
    render(<Dock />);
    const row = await screen.findByRole("button", { name: /^Rotate the signing key/ });
    fireEvent.keyDown(document.body, { key: "Tab" });
    act(() => row.focus());
    expect((await screen.findByRole("tooltip")).textContent).toBe(LONG);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("tooltip")).toBeNull();
    expect(useThreads.getState().open).toBe(true);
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
