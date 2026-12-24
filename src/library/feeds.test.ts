import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HubAccount } from "../chat/types";
import { LIBRARY_FEATURE, type FeedRead, type FeedsRead } from "./api";
import { BUILTIN_FEEDS } from "./builtins";

type Asked = { feeds: { id: string; fingerprint?: string }[] };
const asked = vi.hoisted(() => [] as { hub: string; path: string; body: { feeds: { id: string; fingerprint?: string }[] } }[]);
const answer = vi.hoisted(() => ({ next: (_body: { feeds: { id: string; fingerprint?: string }[] }): unknown => ({ feeds: [], missing: [] }) }));
vi.mock("../hub/client", async (original) => ({
  ...(await original<typeof import("../hub/client")>()),
  hubCall: vi.fn(async (hub: { id: string }, _method: string, path: string, body: Asked) => {
    asked.push({ hub: hub.id, path, body });
    return answer.next(body);
  }),
}));

const { useChat } = await import("../chat/store");
const { feedKey, feedRefs, linksOf, feedsBack, feedsGone, feedsUnreachable, READ_MAX, readMoved, readWatched, resetFeeds, useFeedRefs, useFeeds, watchFeeds, WATCH_EVERY_MS } =
  await import("./feeds");

const dw = { id: "dw", url: "http://dw", label: "DW", local: false, revision: "t" } as HubAccount;
const FRAME = { columns: [{ key: "n", label: "Errors", type: "number" as const }], rows: [[3]] };
const read = (id: string, over: Partial<FeedRead> = {}): FeedRead => ({
  id,
  frame: FRAME,
  rows: 1,
  fingerprint: `fp-${id}`,
  error: null,
  fetched_at: "2026-12-22T13:47:00Z",
  refreshing: false,
  sealed: false,
  ...over,
});
const answering = (f: (ids: string[]) => FeedsRead) => {
  answer.next = (body) => f(body.feeds.map((x) => x.id));
};
const frameOf = (id: string) => useFeeds.getState().frames[feedKey("dw", id)];

beforeEach(() => {
  asked.length = 0;
  resetFeeds();
  useChat.setState({ hubs: [dw] });
  answering((ids) => ({ feeds: ids.map((id) => read(id)), missing: [] }));
});
afterEach(() => {
  resetFeeds();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("watched feeds", () => {
  it("are read at once, and keep each feed's frame and fingerprint", async () => {
    const stop = watchFeeds("dw", ["a", "b"]);
    await vi.waitFor(() => expect(frameOf("a")).toMatchObject({ frame: FRAME, fingerprint: "fp-a", missing: false }));
    expect(asked[0]).toMatchObject({ hub: "dw", path: "/api/desk/library/feeds/read", body: { feeds: [{ id: "a" }, { id: "b" }] } });
    stop();
  });

  it("keep the helper a feed waits for, and none from a hub that doesn't say", async () => {
    answering((ids) => ({ feeds: ids.map((id) => read(id, id === "a" ? { frame: null, error: "pr-board needs your OK before it can fetch this.", grant: "pr-board" } : {})), missing: [] }));
    const stop = watchFeeds("dw", ["a", "b"]);
    await vi.waitFor(() => expect(frameOf("a")).toMatchObject({ grant: "pr-board", error: "pr-board needs your OK before it can fetch this." }));
    expect(frameOf("b")?.grant).toBeNull();
    stop();
  });

  it("send the fingerprints Desk has, and keep the frame when the hub says it's the same", async () => {
    const stop = watchFeeds("dw", ["a"]);
    await vi.waitFor(() => expect(frameOf("a")?.frame).toEqual(FRAME));
    answering((ids) => ({ feeds: ids.map((id) => read(id, { frame: null, same: true, refreshing: true })), missing: [] }));
    await readWatched("dw");
    expect(asked.at(-1)!.body).toEqual({ feeds: [{ id: "a", fingerprint: "fp-a" }] });
    expect(frameOf("a")).toMatchObject({ frame: FRAME, refreshing: true });
    stop();
  });

  it("read again only the built-in feeds a change moves", async () => {
    answering((ids) => ({
      feeds: ids.map((id) => read(id, id === "sessions" ? { signals: ["floor_changed", "made_up_changed"] } : id === "plans" ? { signals: ["usage_changed"] } : {})),
      missing: [],
    }));
    const stop = watchFeeds("dw", ["sessions", "plans", "errors"]);
    await vi.waitFor(() => expect(frameOf("plans")?.movedBy).toEqual(["usage"]));
    expect(frameOf("sessions")?.movedBy).toEqual(["floor"]);
    expect(frameOf("errors")?.movedBy).toEqual([]);
    const before = asked.length;
    await readMoved("dw", "floor");
    expect(asked.slice(before).map((a) => a.body.feeds.map((f) => f.id))).toEqual([["sessions"]]);
    await readMoved("dw", "pipelines");
    expect(asked.length).toBe(before + 1);
    stop();
  });

  it("take a new frame when the data changed", async () => {
    const stop = watchFeeds("dw", ["a"]);
    await vi.waitFor(() => expect(frameOf("a")?.frame).toEqual(FRAME));
    const next = { ...FRAME, rows: [[9]] };
    answering((ids) => ({ feeds: ids.map((id) => read(id, { frame: next, fingerprint: "fp-2" })), missing: [] }));
    await readWatched("dw");
    expect(frameOf("a")).toMatchObject({ frame: next, fingerprint: "fp-2" });
    stop();
  });

  it("mark a feed the hub no longer has as missing", async () => {
    answering(() => ({ feeds: [], missing: ["a"] }));
    const stop = watchFeeds("dw", ["a"]);
    await vi.waitFor(() => expect(frameOf("a")?.missing).toBe(true));
    stop();
  });

  it("are read again every minute while watched, and no more once nothing watches them", async () => {
    vi.useFakeTimers();
    const stop = watchFeeds("dw", ["a"]);
    await vi.advanceTimersByTimeAsync(0);
    expect(asked).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(WATCH_EVERY_MS);
    expect(asked).toHaveLength(2);
    expect(asked[1]!.body.feeds).toEqual([{ id: "a", fingerprint: "fp-a" }]);
    stop();
    await vi.advanceTimersByTimeAsync(WATCH_EVERY_MS * 3);
    expect(asked).toHaveLength(2);
  });

  it("are counted: a feed two watch stays watched until both stop, and only a new one is read at once", async () => {
    vi.useFakeTimers();
    const first = watchFeeds("dw", ["a"]);
    await vi.advanceTimersByTimeAsync(0);
    const second = watchFeeds("dw", ["a", "b"]);
    await vi.advanceTimersByTimeAsync(0);
    expect(asked.map((a) => a.body.feeds.map((f) => f.id))).toEqual([["a"], ["b"]]);
    first();
    await vi.advanceTimersByTimeAsync(WATCH_EVERY_MS);
    expect(asked.at(-1)!.body.feeds.map((f) => f.id)).toEqual(["a", "b"]);
    second();
    const before = asked.length;
    await vi.advanceTimersByTimeAsync(WATCH_EVERY_MS);
    expect(asked).toHaveLength(before);
  });

  it("show as unreachable while their hub's link is down, keeping their frames, and are read again once it's back", async () => {
    const stop = watchFeeds("dw", ["a"]);
    await vi.waitFor(() => expect(frameOf("a")).toBeDefined());
    feedsUnreachable("dw");
    expect(useFeeds.getState().unreachable).toEqual({ dw: true });
    expect(frameOf("a")?.frame).toEqual(FRAME);
    const before = asked.length;
    await feedsBack("dw");
    expect(useFeeds.getState().unreachable).toEqual({});
    expect(asked).toHaveLength(before + 1);
    stop();
  });

  it("go with a hub that's no longer followed", async () => {
    const stop = watchFeeds("dw", ["a"]);
    await vi.waitFor(() => expect(frameOf("a")).toBeDefined());
    feedsUnreachable("dw");
    feedsGone("dw");
    expect(useFeeds.getState()).toMatchObject({ frames: {}, unreachable: {} });
    stop();
  });

  it("drop an answer from a hub that was unpaired while it was asked", async () => {
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    answer.next = async (body) => {
      await gate;
      return { feeds: body.feeds.map((f) => read(f.id)), missing: [] };
    };
    const stop = watchFeeds("dw", ["a"]);
    useChat.setState({ hubs: [] });
    feedsGone("dw");
    release();
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 0));
    expect(useFeeds.getState().frames).toEqual({});
    stop();
  });

  it("are asked after at most READ_MAX at a time, as the hub takes them", async () => {
    const ids = Array.from({ length: READ_MAX + 1 }, (_, i) => `f${i}`);
    const stop = watchFeeds("dw", ids);
    await vi.waitFor(() => expect(frameOf(`f${READ_MAX}`)).toBeDefined());
    expect(asked.map((a) => a.body.feeds.length)).toEqual([READ_MAX, 1]);
    expect(frameOf("f0")?.frame).toEqual(FRAME);
    stop();
  });

  it("keep what they had when a read fails", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const stop = watchFeeds("dw", ["a"]);
    await vi.waitFor(() => expect(frameOf("a")).toBeDefined());
    answer.next = () => {
      throw new Error("offline");
    };
    await readWatched("dw");
    expect(frameOf("a")?.frame).toEqual(FRAME);
    stop();
  });

  describe("built in on this computer's hub", () => {
    const here = { id: "here", url: "http://here", label: "This computer", local: true, revision: "t" } as HubAccount;
    const SESSIONS = BUILTIN_FEEDS.sessions;
    const at = (hub: string, id: string) => useFeeds.getState().frames[feedKey(hub, id)];
    const reads = () => asked.map((a) => `${a.hub}:${a.body.feeds.map((f) => f.id).join(",")}`);

    beforeEach(() => {
      useChat.setState({ hubs: [here, dw], hubFeatures: { here: new Set([LIBRARY_FEATURE]), dw: new Set([LIBRARY_FEATURE]) } });
      answering((ids) => ({
        feeds: ids.map((id) =>
          read(id, id === SESSIONS ? { signals: ["floor_changed"], frame: { columns: [{ key: "name", label: "Who", type: "text" }], rows: [["one"]] } } : {}),
        ),
        missing: [],
      }));
    });

    it("are read on every hub with a Library, and again as each says they moved", async () => {
      vi.useFakeTimers();
      const stop = watchFeeds("here", [SESSIONS, "a"]);
      await vi.advanceTimersByTimeAsync(0);
      expect(reads()).toEqual([`here:${SESSIONS},a`, `dw:${SESSIONS}`]);
      expect(at("dw", SESSIONS)?.movedBy).toEqual(["floor"]);
      asked.length = 0;
      await readMoved("dw", "floor");
      expect(reads()).toEqual([`dw:${SESSIONS}`]);
      asked.length = 0;
      await feedsBack("dw");
      expect(reads()).toEqual([`dw:${SESSIONS}`]);
      asked.length = 0;
      await vi.advanceTimersByTimeAsync(WATCH_EVERY_MS);
      expect(reads()).toEqual([`here:${SESSIONS},a`, `dw:${SESSIONS}`]);
      stop();
      asked.length = 0;
      await vi.advanceTimersByTimeAsync(WATCH_EVERY_MS);
      expect(asked).toEqual([]);
    });

    it("read the agenda on this computer's hub alone, and again as your calendars change", async () => {
      const AGENDA = BUILTIN_FEEDS.agenda;
      answering((ids) => ({ feeds: ids.map((id) => read(id, { signals: ["calendars_changed"] })), missing: [] }));
      vi.useFakeTimers();
      const stop = watchFeeds("here", [AGENDA]);
      await vi.advanceTimersByTimeAsync(0);
      expect(reads()).toEqual([`here:${AGENDA}`]);
      expect(at("here", AGENDA)?.movedBy).toEqual(["calendars"]);
      asked.length = 0;
      await readMoved("here", "calendars");
      expect(reads()).toEqual([`here:${AGENDA}`]);
      asked.length = 0;
      await vi.advanceTimersByTimeAsync(WATCH_EVERY_MS);
      expect(reads()).toEqual([`here:${AGENDA}`]);
      stop();
    });

    it("show every hub's rows, and only their own on another hub", async () => {
      const { result, unmount } = renderHook(() => useFeedRefs({ [SESSIONS]: { hubId: "here", feedId: SESSIONS }, a: { hubId: "here", feedId: "a" } }));
      await vi.waitFor(() => expect(result.current.feeds[SESSIONS]?.frame?.rows).toEqual([["one"], ["one"]]));
      expect(result.current.feeds.a?.frame).toEqual(FRAME);
      const theirs = renderHook(() => useFeedRefs({ [SESSIONS]: { hubId: "dw", feedId: SESSIONS } }));
      await vi.waitFor(() => expect(theirs.result.current.feeds[SESSIONS]?.frame?.rows).toEqual([["one"]]));
      act(() => useChat.setState({ hubFeatures: { here: new Set([LIBRARY_FEATURE]) } }));
      expect(result.current.feeds[SESSIONS]?.frame?.rows).toEqual([["one"]]);
      theirs.unmount();
      unmount();
    });
  });
});

describe("where a widget's feeds are read", () => {
  const link = { hub: "team", feed: "theirs" };
  const links = linksOf({ id: "w", wired: [{ kind: "feed", id: "a", name: "A", tool: null, refresh: null, linked: link }, { kind: "feed", id: "b", name: "B", tool: "x.read", refresh: null }] });

  it("follows a linked feed to its hub only on your own hub", () => {
    expect(links).toEqual({ a: link });
    expect(feedRefs("local", true, ["a", "b"], links)).toEqual({ a: { hubId: "team", feedId: "theirs" }, b: { hubId: "local", feedId: "b" } });
    expect(feedRefs("dw", false, ["a", "b"], links)).toEqual({ a: { hubId: "dw", feedId: "a" }, b: { hubId: "dw", feedId: "b" } });
  });

  it("knows a linked feed's own link", () => {
    expect(linksOf({ id: "f", wired: [{ kind: "linked", ...link }] })).toEqual({ f: link });
  });
});
