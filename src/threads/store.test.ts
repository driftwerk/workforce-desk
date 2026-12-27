import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChat } from "../chat/store";
import { FEATURES } from "../chat/types";
import type { ListedThread, ThreadRow } from "./list";
import { renderHook } from "@testing-library/react";
import { HubError } from "../hub/client";
import { useDesk } from "../hub/store";
import { forgetThread, goneFrom, MOVED_DEBOUNCE_MS, PAGE, readDm, readOlder, readRooms, refreshThreads, ROOM_PAGE, selectThread, showRoomThread, threadsLast, threadsMoved, threadsOpen, useListing, useThreads } from "./store";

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
  it("opens on the thread picked, keeping what it had loaded for the same one", () => {
    selectThread({ kind: "dm", hub: "h", agent: "kestrel", parent: "t-1" });
    expect(useThreads.getState()).toMatchObject({ open: true, selected: { parent: "t-1" } });
    useThreads.setState({ opened: { id: "t-1" } as never, open: false });
    selectThread({ kind: "dm", hub: "h", agent: "kestrel", parent: "t-1" });
    expect(useThreads.getState()).toMatchObject({ open: true, opened: { id: "t-1" } });
    selectThread(null);
    expect(useThreads.getState()).toMatchObject({ open: true, selected: null, opened: null });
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
    expect(useThreads.getState().replies["h/kestrel#t-5"]).toEqual({ first: "The loader retries twice on a timeout", count: 1, whole: true });
    const { result } = renderHook(() => useListing());
    expect(result.current.rows.map((r) => [r.key, r.name, r.replies])).toEqual([["h/kestrel#t-5", "The loader retries twice on a timeout", 1]]);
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

describe("room threads", () => {
  it("starts again when more replies came than a page holds, and joins up otherwise", async () => {
    let replies = Array.from({ length: ROOM_PAGE + 20 }, (_, i) => ({ id: `m${i}`, roomId: "r", threadId: "p", createdAt: minute(i + 200) }));
    const search = vi.fn(async (f: { before?: string }, limit: number) => replies.filter((m) => !f.before || m.createdAt < f.before).slice(0, limit).map((message) => ({ message })));
    useDesk.setState({ hub: { search, roomMessage: async () => ({ id: "p", roomId: "r" }) } as never, timelines: {} });
    await readRooms();
    await readRooms(true);
    expect(useThreads.getState().rooms).toMatchObject({ more: false });
    replies = [{ id: "new", roomId: "r", threadId: "p", createdAt: minute(0) }, ...replies];
    await readRooms();
    expect(useThreads.getState().rooms.replies).toHaveLength(ROOM_PAGE + 21);
    replies = [...Array.from({ length: ROOM_PAGE }, (_, i) => ({ id: `n${i}`, roomId: "r", threadId: "p", createdAt: minute(i - 200) })), ...replies];
    await readRooms();
    expect(useThreads.getState().rooms).toMatchObject({ more: true });
    expect(useThreads.getState().rooms.replies).toHaveLength(ROOM_PAGE);
    useDesk.setState({ hub: null });
  });

  it("goes on paging past a full page that holds a message in no thread", async () => {
    const hits = [{ id: "top", roomId: "r", createdAt: minute(0) }, ...Array.from({ length: ROOM_PAGE + 5 }, (_, i) => ({ id: `m${i}`, roomId: "r", threadId: "p", createdAt: minute(i + 1) }))];
    const search = vi.fn(async (f: { before?: string }, limit: number) => hits.filter((m) => !f.before || m.createdAt < f.before).slice(0, limit).map((message) => ({ message })));
    useDesk.setState({ hub: { search, roomMessage: async () => ({ id: "p", roomId: "r" }) } as never, timelines: {} });
    await readRooms();
    expect(useThreads.getState().rooms).toMatchObject({ more: true });
    useDesk.setState({ hub: null });
  });

  it("forgets one its hub no longer has, and keeps one it couldn't read", async () => {
    const roomMessage = vi.fn().mockRejectedValueOnce(new HubError(500, "busy")).mockRejectedValueOnce(new HubError(404, "no such message"));
    useDesk.setState({ hub: { roomMessage } as never, timelines: {} });
    const ref = { kind: "room", room: "r", thread: "p" } as const;
    useThreads.setState({ open: false, selected: ref });
    await showRoomThread("r", "p");
    expect(useThreads.getState().selected).toEqual(ref);
    await showRoomThread("r", "p");
    expect(useThreads.getState()).toMatchObject({ open: false, selected: null });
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
});

describe("goneFrom", () => {
  const ref = { kind: "dm", hub: "h", agent: "kestrel", parent: "t-9" } as const;
  const feed = (more: boolean, state: "ready" | "loading" = "ready") => ({ dms: { "h/kestrel": { hub: "h", agent: "kestrel", threads: [], more, oldest: null, state, paged: true } }, rooms: { replies: [], more: false, oldest: null, state: "ready" as const } });
  const known = { agents: new Set(["h/kestrel"]), rooms: new Set(["r"]) };

  it("is gone only once settled without it", () => {
    expect(goneFrom(ref, feed(false), known, [])).toBe(true);
    expect(goneFrom(ref, feed(true), known, [])).toBe(false);
    expect(goneFrom(ref, feed(false, "loading"), known, [])).toBe(false);
    expect(goneFrom(ref, feed(false), known, [{ ref } as ThreadRow])).toBe(false);
    expect(goneFrom(ref, feed(false), known, [], true)).toBe(false);
  });

  it("is gone with its agent or room, unknown while those aren't read", () => {
    expect(goneFrom(ref, feed(true), { agents: new Set(), rooms: null }, [])).toBe(true);
    expect(goneFrom({ kind: "room", room: "x", thread: "p" }, feed(true), known, [])).toBe(true);
    expect(goneFrom({ kind: "room", room: "x", thread: "p" }, feed(true), { agents: null, rooms: null }, [])).toBe(false);
  });
});
