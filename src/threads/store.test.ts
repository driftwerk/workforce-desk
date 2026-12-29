import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChat } from "../chat/store";
import { FEATURES } from "../chat/types";
import type { ListedThread, ThreadRow } from "./list";
import { act, renderHook } from "@testing-library/react";
import { HubError } from "../hub/client";
import { useDesk } from "../hub/store";
import { useUi } from "../shell/ui";
import { forgetThread, goneFrom, MOVED_DEBOUNCE_MS, oneThreadOpen, PAGE, readDm, readOlder, refreshThreads, selectThread, threadsLast, threadsMoved, threadsOpen, useChatAgent, useListing, useThreads } from "./store";

// The view's state: open or folded, the thread open, and each agent's
// threads read a page at a time, or whole from an older hub.

const pages = vi.hoisted(() => ({ calls: [] as { agent: string; before?: string; limit?: number }[], threads: [] as ListedThread[] }));
const history = vi.hoisted(() => ({ calls: 0 }));
const around = vi.hoisted(() => ({ calls: [] as string[], read: (_id: string): unknown[] | Error => [] }));
const replies = vi.hoisted(() => ({ calls: [] as string[], read: (_channel: string): { messages: unknown[]; more: boolean } | Error => ({ messages: [], more: false }) }));
const slow = vi.hoisted(() => ({ gate: null as Promise<void> | null }));

vi.mock("../chat/thread", async (orig) => ({
  ...(await orig<typeof import("../chat/thread")>()),
  fetchThreadPage: async (_hub: unknown, agent: string, p: { before?: string; limit?: number }) => {
    pages.calls.push({ agent, ...p });
    await slow.gate;
    const all = pages.threads.filter((t) => !p.before || t.lastAt < p.before);
    return p.limit ? all.slice(0, p.limit) : all;
  },
}));
vi.mock("../chat/history", async (orig) => ({
  ...(await orig<typeof import("../chat/history")>()),
  fetchHistory: async () => {
    history.calls++;
    return { messages: [{ id: "t-0", role: "user", content: "check the release notes", at: "", status: "complete", tools: [] }], more: false };
  },
  readConversation: async (_hub: unknown, _agent: string, at: { channel: string }) => {
    replies.calls.push(at.channel);
    const read = replies.read(at.channel);
    if (read instanceof Error) throw read;
    return read;
  },
}));
vi.mock("../chat/search", async (orig) => ({
  ...(await orig<typeof import("../chat/search")>()),
  readAround: async (_hub: unknown, _agent: string, id: string) => {
    around.calls.push(id);
    const read = around.read(id);
    if (read instanceof Error) throw read;
    return { around: id, messages: read, more: false, moreAfter: false };
  },
}));
const said = (id: string, content: string, over: Record<string, unknown> = {}) => ({ id, role: "assistant", content, at: "", status: "complete", tools: [], ...over });

const minute = (n: number) => new Date(Date.UTC(2026, 11, 26, 12) - n * 60_000).toISOString();
const thread = (i: number, name: string | null = `Thread ${i}`): ListedThread => ({
  parent: `t-${i}`,
  replies: 2,
  lastAt: minute(i),
  authors: ["agent"],
  working: false,
  name,
  snippet: null,
  mark: null,
  helper: null,
  origin: null,
  unread: null,
  anchor: null,
  summary: null,
  line: null,
});

const hubWith = (features: string[]) =>
  useChat.setState({
    hubs: [{ id: "h", label: "Hub", url: "http://hub.test", local: false }] as never,
    roster: [{ hubId: "h", id: "kestrel", name: "Kestrel", model: null, provider: null, isDefault: false }] as never,
    hubFeatures: { h: new Set(features) },
  });

const fresh = useThreads.getState();
beforeEach(() => {
  useThreads.setState(fresh, true);
  pages.calls = [];
  history.calls = 0;
  around.calls = [];
  around.read = () => [];
  replies.calls = [];
  replies.read = () => ({ messages: [], more: false });
  slow.gate = null;
});
afterEach(() => vi.useRealTimers());

describe("open and picked", () => {
  it("opens the thread picked without the list, keeping what it had loaded for the same one", () => {
    selectThread({ kind: "dm", hub: "h", agent: "kestrel", parent: "t-1" });
    expect(useThreads.getState()).toMatchObject({ open: false, selected: { parent: "t-1" }, kept: true });
    useThreads.setState({ opened: { id: "t-1" } as never });
    const asks = useThreads.getState().stageAsks;
    selectThread({ kind: "dm", hub: "h", agent: "kestrel", parent: "t-1" });
    expect(useThreads.getState(), "picked again, it asks for the stage a covering list holds").toMatchObject({ opened: { id: "t-1" }, stageAsks: asks + 1 });
    selectThread(null);
    expect(useThreads.getState()).toMatchObject({ open: false, selected: null, opened: null, kept: false });
  });

  it("keeps one thread open: one opened beside a room or a DM closes the view's, and the view's closes it", () => {
    const stop = oneThreadOpen();
    selectThread({ kind: "dm", hub: "h", agent: "kestrel", parent: "t-1" });
    useUi.getState().setDmThread("h/kestrel", "t-2");
    expect(useThreads.getState().selected).toBeNull();
    useUi.getState().setRoomThread("r", "p");
    expect(useUi.getState()).toMatchObject({ roomThreads: { r: "p" }, dmThreads: {} });
    selectThread({ kind: "room", room: "r", thread: "q" });
    expect(useUi.getState()).toMatchObject({ roomThreads: {}, dmThreads: {} });
    expect(useThreads.getState().selected).toMatchObject({ thread: "q" });
    useUi.getState().setRoomThread("r", null);
    expect(useThreads.getState().selected).toMatchObject({ thread: "q" });
    stop();
  });

  it("forgets a thread gone without opening the view", () => {
    const ref = { kind: "dm", hub: "h", agent: "kestrel", parent: "t-1" } as const;
    useThreads.setState({ open: false, selected: ref });
    forgetThread({ ...ref, parent: "t-2" });
    expect(useThreads.getState().selected).toEqual(ref);
    forgetThread(ref);
    expect(useThreads.getState()).toMatchObject({ open: false, selected: null });
  });

  it("comes back after a restart folded or open, on the last thread without opening it", () => {
    useThreads.setState({ open: true, selected: { kind: "room", room: "r", thread: "p" } });
    const saved = [threadsOpen.read(), threadsLast.read()];
    useThreads.setState(fresh, true);
    threadsLast.write(saved[1]);
    expect(useThreads.getState()).toMatchObject({ open: false, selected: { kind: "room", room: "r", thread: "p" } });
    threadsOpen.write(saved[0]);
    expect(useThreads.getState().open).toBe(true);
    threadsLast.write({ kind: "dm", hub: 3 });
    threadsOpen.write("yes");
    expect(useThreads.getState()).toMatchObject({ open: false, selected: null });
  });
});

describe("readDm", () => {
  it("reads a page at a time from a hub that pages, and stops at its end", async () => {
    hubWith([FEATURES.threads]);
    pages.threads = Array.from({ length: PAGE + 10 }, (_, i) => thread(i));
    await readDm("h/kestrel");
    expect(useThreads.getState().dms["h/kestrel"]).toMatchObject({ more: true, oldest: minute(PAGE - 1), state: "ready", paged: true });
    await readOlder();
    expect(pages.calls).toEqual([
      { agent: "kestrel", limit: PAGE },
      { agent: "kestrel", limit: PAGE, before: minute(PAGE - 1) },
    ]);
    expect(useThreads.getState().dms["h/kestrel"]).toMatchObject({ more: false, oldest: minute(PAGE + 9) });
    expect(useThreads.getState().dms["h/kestrel"]!.threads).toHaveLength(PAGE + 10);
    await readOlder();
    expect(pages.calls).toHaveLength(2);
  });

  it("keeps older pages when the newest is read again", async () => {
    hubWith([FEATURES.threads]);
    pages.threads = Array.from({ length: PAGE + 5 }, (_, i) => thread(i));
    await readDm("h/kestrel");
    await readDm("h/kestrel", true);
    await readDm("h/kestrel");
    expect(useThreads.getState().dms["h/kestrel"]).toMatchObject({ more: false });
    expect(useThreads.getState().dms["h/kestrel"]!.threads).toHaveLength(PAGE + 5);
  });

  it("reads an older hub's list whole, once, and names its threads from the DM", async () => {
    hubWith([]);
    pages.threads = [thread(0, null), thread(1)];
    await readDm("h/kestrel");
    await readDm("h/kestrel", true);
    expect(pages.calls).toEqual([{ agent: "kestrel" }]);
    expect(useThreads.getState().dms["h/kestrel"]).toMatchObject({ more: false, paged: false });
    await vi.waitFor(() => expect(useThreads.getState().anchors["h/kestrel#t-0"]).toEqual({ text: "check the release notes", mine: true, note: false }));
    await readDm("h/kestrel");
    expect(history.calls).toBe(1);
    expect(around.calls).toEqual([]);
  });

  it("reads around each thread start its DM's newest page hasn't, a few at a time", async () => {
    hubWith([]);
    pages.threads = [thread(0, null), thread(7, null), thread(8, null), thread(9, null)];
    const words: Record<string, string> = { "t-7": "rotate the signing key", "t-8": "why is the nightly slow", "t-9": "the date column is US format" };
    around.read = (id) => [said(id, words[id]!), ...(id === "t-7" ? [said("t-8", words["t-8"]!)] : [])];
    await readDm("h/kestrel");
    await vi.waitFor(() => expect(Object.keys(useThreads.getState().reading)).toEqual([]));
    const { anchors } = useThreads.getState();
    expect(["t-0", "t-7", "t-8", "t-9"].map((p) => anchors[`h/kestrel#${p}`]?.text)).toEqual(["check the release notes", ...Object.values(words)]);
    expect(around.calls.sort()).toEqual(["t-7", "t-8", "t-9"]);
  });

  it("reads no words for a thread its hub sums up or gives the first line of, and takes a summary come on a thread unchanged since", async () => {
    hubWith([FEATURES.dmThreads, FEATURES.threads]);
    pages.threads = [thread(0, null), { ...thread(7, null), summary: "Signing key" }, { ...thread(8, null), line: "why is the nightly slow" }];
    history.calls = 0;
    around.calls = [];
    await readDm("h/kestrel");
    await vi.waitFor(() => expect(Object.keys(useThreads.getState().reading)).toEqual([]));
    expect(history.calls).toBe(1);
    expect(around.calls).toEqual([]);
    pages.threads = pages.threads.map((t) => (t.parent === "t-0" ? { ...t, summary: "Release notes", line: "check the release notes" } : t));
    await readDm("h/kestrel");
    expect(useThreads.getState().dms["h/kestrel"]!.threads[0]).toMatchObject({ summary: "Release notes", line: "check the release notes" });
  });

  it("looks no more for a start its hub doesn't have, but again for one that couldn't be read", async () => {
    hubWith([]);
    pages.threads = [thread(5, null), thread(6, null)];
    around.read = (id) => (id === "t-5" ? new HubError(400, "around names no message of this conversation") : new Error("offline"));
    await readDm("h/kestrel");
    await vi.waitFor(() => expect(useThreads.getState().anchors["h/kestrel#t-5"]).toBeNull());
    expect(useThreads.getState().anchors["h/kestrel#t-6"]).toBeUndefined();
    around.read = (id) => [said(id, "found it")];
    await readDm("h/kestrel");
    await vi.waitFor(() => expect(useThreads.getState().anchors["h/kestrel#t-6"]?.text).toBe("found it"));
    expect(around.calls.filter((c) => c === "t-5")).toHaveLength(1);
  });

  it("reads the replies of a thread whose start is a working note, hiding one of notes alone", async () => {
    hubWith([]);
    pages.threads = [thread(5, null), thread(6, null)];
    around.read = (id) => [said(id, "Working note, 27 December, about 09:40: reading the loader", { note: true })];
    replies.read = (channel) =>
      channel.endsWith("t-5")
        ? { messages: [{ id: "r1", from: "agent", text: "checking", mark: { note: true } }, { id: "r2", from: "agent", text: "The loader retries twice on a timeout" }], more: false }
        : { messages: [{ id: "r3", from: "agent", text: "still looking", mark: { note: true } }], more: false };
    useChat.setState({ histories: {} });
    await readDm("h/kestrel");
    await vi.waitFor(() => expect(useThreads.getState().replies["h/kestrel#t-6"]).toBeDefined());
    expect(useThreads.getState().replies["h/kestrel#t-5"]?.read).toEqual({ first: "The loader retries twice on a timeout", count: 1, whole: true });
    const { result } = renderHook(() => useListing());
    expect(result.current.rows.map((r) => [r.key, r.name, r.replies])).toEqual([["h/kestrel#t-5", "The loader retries twice on a timeout", 1]]);
  });

  it("lists a thread of notes alone again once something is said in it", async () => {
    hubWith([]);
    pages.threads = [thread(6, null)];
    around.read = (id) => [said(id, "Working note — reading the loader", { note: true })];
    replies.read = () => ({ messages: [{ id: "r3", from: "agent", text: "still looking", mark: { note: true } }], more: false });
    useChat.setState({ histories: {} });
    await readDm("h/kestrel");
    await vi.waitFor(() => expect(useThreads.getState().replies["h/kestrel#t-6"]).toBeDefined());
    const { result } = renderHook(() => useListing());
    expect(result.current.rows).toEqual([]);
    pages.threads = [{ ...thread(6, null), replies: 3, lastAt: minute(0) }];
    replies.read = () => ({ messages: [{ id: "r3", from: "agent", text: "still looking", mark: { note: true } }, { id: "r4", from: "agent", text: "The loader retries twice" }], more: false });
    await readDm("h/kestrel");
    await vi.waitFor(() => expect(result.current.rows.map((r) => [r.name, r.replies])).toEqual([["The loader retries twice", 1]]));
  });

  it("on a hub that pages, reads the start of a thread whose listing says an agent began it, hiding one of notes alone", async () => {
    hubWith([FEATURES.threads]);
    const at = minute(1);
    pages.threads = [
      { ...thread(7, null), anchor: { who: "agent", text: "Working note — reading the loader", at } },
      { ...thread(8, null), anchor: { who: "agent", text: "Working note — still looking", at } },
    ];
    around.read = (id) => [said(id, "Working note — reading the loader", { note: true })];
    replies.read = (channel) =>
      channel.endsWith("t-7") ? { messages: [{ id: "r1", from: "agent", text: "The loader retries twice on a timeout" }], more: false } : { messages: [{ id: "r2", from: "agent", text: "hm", mark: { note: true } }], more: false };
    useChat.setState({ histories: {} });
    await readDm("h/kestrel");
    await vi.waitFor(() => expect(useThreads.getState().replies["h/kestrel#t-8"]).toBeDefined());
    const { result } = renderHook(() => useListing());
    expect(result.current.rows.map((r) => [r.key, r.name])).toEqual([["h/kestrel#t-7", "The loader retries twice on a timeout"]]);
  });

  it("drops what an older hub no longer lists", async () => {
    hubWith([]);
    pages.threads = [thread(0), thread(1)];
    await readDm("h/kestrel");
    pages.threads = [thread(1)];
    await readDm("h/kestrel");
    expect(useThreads.getState().dms["h/kestrel"]!.threads.map((t) => t.parent)).toEqual(["t-1"]);
  });

  it("starts paging again when more changed than a page holds", async () => {
    hubWith([FEATURES.threads]);
    pages.threads = Array.from({ length: PAGE + 10 }, (_, i) => thread(i + 100));
    await readDm("h/kestrel");
    await readOlder();
    expect(useThreads.getState().dms["h/kestrel"]).toMatchObject({ more: false });
    pages.threads = [...Array.from({ length: PAGE }, (_, i) => thread(i)), ...pages.threads];
    await readDm("h/kestrel");
    expect(useThreads.getState().dms["h/kestrel"]).toMatchObject({ more: true, oldest: minute(PAGE - 1) });
    expect(useThreads.getState().dms["h/kestrel"]!.threads).toHaveLength(PAGE);
  });

  it("keeps what it read when the newest page joins up with it", async () => {
    hubWith([FEATURES.threads]);
    pages.threads = Array.from({ length: PAGE + 10 }, (_, i) => thread(i + 100));
    await readDm("h/kestrel");
    await readOlder();
    pages.threads = [thread(0), ...pages.threads];
    await readDm("h/kestrel");
    expect(useThreads.getState().dms["h/kestrel"]).toMatchObject({ more: false });
    expect(useThreads.getState().dms["h/kestrel"]!.threads).toHaveLength(PAGE + 11);
  });

  it("keeps a list of exactly a page read out when its newest is read again", async () => {
    hubWith([FEATURES.threads]);
    pages.threads = Array.from({ length: PAGE }, (_, i) => thread(i));
    await readDm("h/kestrel");
    await readOlder();
    expect(useThreads.getState().dms["h/kestrel"]).toMatchObject({ more: false });
    await readDm("h/kestrel");
    expect(useThreads.getState().dms["h/kestrel"]).toMatchObject({ more: false });
    expect(pages.calls).toHaveLength(3);
  });

  it("reads again an older hub's list and those that failed when asked to refresh, not a paging hub's", async () => {
    hubWith([FEATURES.threads]);
    useChat.setState({
      roster: [
        { hubId: "h", id: "kestrel", name: "Kestrel", model: null, provider: null, isDefault: false },
        { hubId: "h", id: "bramble", name: "Bramble", model: null, provider: null, isDefault: false },
        { hubId: "h", id: "ines", name: "Ines", model: null, provider: null, isDefault: false },
      ] as never,
    });
    const feed = (agent: string, paged: boolean, state: "ready" | "failed") => ({ hub: "h", agent, threads: [], more: false, oldest: null, state, paged });
    useThreads.setState({ dms: { "h/kestrel": feed("kestrel", true, "ready"), "h/bramble": feed("bramble", false, "ready"), "h/ines": feed("ines", true, "failed") } });
    refreshThreads();
    await vi.waitFor(() => expect(pages.calls.map((c) => c.agent).sort()).toEqual(["bramble", "ines"]));
  });

  it("reads once more for any number of asks while a read is under way", async () => {
    hubWith([FEATURES.threads]);
    pages.threads = [thread(0)];
    let open = () => {};
    slow.gate = new Promise((r) => (open = r));
    const first = readDm("h/kestrel");
    await vi.waitFor(() => expect(pages.calls).toHaveLength(1));
    const reads = [first, readDm("h/kestrel"), readDm("h/kestrel"), readDm("h/kestrel")];
    open();
    await Promise.all(reads);
    expect(pages.calls).toHaveLength(2);
  });

  it("pages once its hub starts to, after reading it whole", async () => {
    hubWith([]);
    pages.threads = Array.from({ length: PAGE + 10 }, (_, i) => thread(i));
    await readDm("h/kestrel");
    expect(useThreads.getState().dms["h/kestrel"]).toMatchObject({ more: false, paged: false });
    hubWith([FEATURES.threads]);
    await readDm("h/kestrel");
    expect(useThreads.getState().dms["h/kestrel"]).toMatchObject({ more: true, paged: true });
    await readOlder();
    expect(pages.calls.at(-1)).toMatchObject({ before: expect.any(String) });
  });

  it("reads nothing for an agent no longer listed", async () => {
    hubWith([FEATURES.threads]);
    await readDm("h/gone");
    expect(pages.calls).toEqual([]);
  });
});

describe("threadsMoved", () => {
  it("reads an agent's threads once for a burst of changes", async () => {
    vi.useFakeTimers();
    hubWith([FEATURES.dmThreads, FEATURES.threads]);
    useThreads.setState({ dms: { "h/kestrel": { hub: "h", agent: "kestrel", threads: [], more: false, oldest: null, state: "ready", paged: true } } });
    pages.threads = [thread(0)];
    threadsMoved("h", "kestrel");
    threadsMoved("h");
    threadsMoved("h", "kestrel");
    await vi.advanceTimersByTimeAsync(MOVED_DEBOUNCE_MS - 1);
    expect(pages.calls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(pages.calls).toHaveLength(1);
  });

  it("reads again as far down as was read, so a mark down the list is fresh", async () => {
    hubWith([FEATURES.dmThreads, FEATURES.threads]);
    pages.threads = Array.from({ length: PAGE + 10 }, (_, i) => ({ ...thread(i), mark: null }));
    await readDm("h/kestrel");
    await readOlder();
    vi.useFakeTimers();
    pages.calls = [];
    pages.threads = pages.threads.map((t, i) => (i === PAGE + 5 ? { ...t, mark: "needs" } : t));
    threadsMoved("h", "kestrel");
    await vi.advanceTimersByTimeAsync(MOVED_DEBOUNCE_MS);
    expect(pages.calls).toHaveLength(2);
    expect(useThreads.getState().dms["h/kestrel"]).toMatchObject({ more: false, state: "ready" });
    expect(useThreads.getState().dms["h/kestrel"]!.threads).toHaveLength(PAGE + 10);
    expect(useThreads.getState().dms["h/kestrel"]!.threads[PAGE + 5]!.mark).toBe("needs");
  });

});

describe("useListing", () => {
  it("names a hub whose agents couldn't be read, and doesn't wait on its threads", () => {
    hubWith([FEATURES.dmThreads, FEATURES.threads]);
    useChat.setState({ roster: [], rosterErrors: { h: "unreachable" } });
    useDesk.setState({ hub: null });
    useThreads.setState({ dms: { "h/kestrel": { hub: "h", agent: "kestrel", threads: [thread(0)], more: true, oldest: minute(0), state: "ready", paged: true } } });
    const { result } = renderHook(() => useListing());
    expect(result.current).toMatchObject({ unreachable: ["Hub"], complete: true, cursor: null });
    useChat.setState({ rosterErrors: {} });
  });

  it("lists one agent's threads alone where asked, paging and naming only its hub", () => {
    useChat.setState({
      hubs: [
        { id: "h", label: "Hub", url: "http://hub.test", local: false },
        { id: "g", label: "Other hub", url: "http://g.test", local: false },
      ] as never,
      roster: [
        { hubId: "h", id: "kestrel", name: "Kestrel", isDefault: false },
        { hubId: "g", id: "wren", name: "Wren", isDefault: false },
      ] as never,
      hubFeatures: { h: new Set([FEATURES.dmThreads, FEATURES.threads]), g: new Set([FEATURES.dmThreads, FEATURES.threads]) },
      rosterErrors: { g: "unreachable" },
    });
    useThreads.setState({
      dms: {
        "h/kestrel": { hub: "h", agent: "kestrel", threads: [thread(1)], more: false, oldest: minute(1), state: "ready", paged: true },
        "g/wren": { hub: "g", agent: "wren", threads: [thread(2)], more: true, oldest: minute(2), state: "ready", paged: true },
      },
    });
    const { result } = renderHook(() => useListing("h/kestrel"));
    expect(result.current.rows.map((r) => r.key)).toEqual(["h/kestrel#t-1"]);
    expect(result.current).toMatchObject({ complete: true, unreachable: [] });
    useChat.setState({ rosterErrors: {} });
  });
});

describe("useChatAgent", () => {
  it("is the agent whose chat main shows, on its chat tab, where its hub has DM threads, boss or not; none on every other screen", () => {
    hubWith([FEATURES.dmThreads]);
    useChat.setState({ activeAgent: "h/kestrel" });
    useDesk.setState({ view: "rooms", activeRoom: null });
    const { result, rerender } = renderHook(() => useChatAgent());
    expect(result.current).toBe("h/kestrel");
    act(() => useDesk.setState({ activeRoom: "r1" }));
    expect(result.current).toBeNull();
    for (const view of ["dashboard", "grids", "board", "library"] as const) {
      act(() => useDesk.setState({ view, activeRoom: null }));
      expect(result.current, view).toBeNull();
    }
    act(() => useDesk.setState({ view: "rooms" }));
    expect(result.current).toBe("h/kestrel");
    act(() => useUi.getState().openSettings());
    expect(result.current, "Settings").toBeNull();
    act(() => useUi.getState().closeSettings());
    expect(result.current).toBe("h/kestrel");
    act(() => useUi.getState().setAgentTab("h/kestrel", "settings"));
    expect(result.current, "its settings tab").toBeNull();
    act(() => useUi.getState().setAgentTab("h/kestrel", "chat"));
    expect(result.current).toBe("h/kestrel");
    act(() => useChat.setState({ hubFeatures: { h: new Set() } }));
    rerender();
    expect(result.current, "a hub without DM threads").toBeNull();
  });
});

describe("goneFrom", () => {
  const ref = { kind: "dm", hub: "h", agent: "kestrel", parent: "t-9" } as const;
  const feed = (more: boolean, state: "ready" | "loading" = "ready") => ({ "h/kestrel": { hub: "h", agent: "kestrel", threads: [], more, oldest: null, state, paged: true } });
  const agents = new Set(["h/kestrel"]);

  it("is gone only once settled without it, unless kept", () => {
    expect(goneFrom(ref, feed(false), agents, [])).toBe(true);
    expect(goneFrom(ref, feed(true), agents, [])).toBe(false);
    expect(goneFrom(ref, feed(false, "loading"), agents, [])).toBe(false);
    expect(goneFrom(ref, feed(false), agents, [{ ref } as ThreadRow])).toBe(false);
    expect(goneFrom(ref, feed(false), agents, [], true)).toBe(false);
  });

  it("is gone with its agent, unknown while agents aren't read, and a room's thread is never the view's", () => {
    expect(goneFrom(ref, feed(true), new Set(), [])).toBe(true);
    expect(goneFrom(ref, feed(true), null, [])).toBe(false);
    expect(goneFrom({ kind: "room", room: "x", thread: "p" }, feed(true), null, [])).toBe(true);
  });
});
