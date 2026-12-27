import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChat } from "../chat/store";
import { FEATURES } from "../chat/types";
import { useDesk } from "../hub/store";
import type { RoomMessage, SearchHit } from "../hub/types";
import type { ThreadRow } from "./list";
import {
  afterOf,
  anyOf,
  appendPage,
  dmFound,
  findMore,
  findTerms,
  foundOf,
  kept,
  mergeFound,
  NO_FILTERS,
  parseFound,
  roomFound,
  runFind,
  setFindText,
  summaryOf,
  useThreadFind,
  withDeadline,
  withRows,
  type FoundSource,
  type FoundThread,
} from "./search";

// Searching every thread: each hub's answer read, rooms' hits grouped, an
// older hub's DM matches, and all of it merged best match first.

type DmMatch = { id: string; from: "user" | "agent"; at: string; excerpt: string };
const asked = vi.hoisted(() => ({ urls: [] as string[], body: {} as unknown, hang: false, dm: [] as DmMatch[], dmPages: null as null | Record<string, { matches: DmMatch[]; more: boolean }> }));
vi.mock("../hub/net", async (orig) => ({
  ...(await orig<typeof import("../hub/net")>()),
  pairedHub: () => ({
    fetch: async (_method: string, url: string) => {
      asked.urls.push(url);
      if (asked.hang) return new Promise<Response>(() => undefined);
      return new Response(JSON.stringify(asked.body), { status: 200 });
    },
  }),
}));
vi.mock("../chat/search", async (orig) => ({
  ...(await orig<typeof import("../chat/search")>()),
  searchDm: async (_hub: unknown, agent: string, q: string, before?: string) => {
    asked.urls.push(`dm:${agent}:${q}${before ? `<${before}` : ""}`);
    return asked.dmPages?.[before ?? ""] ?? { matches: asked.dm, more: false };
  },
}));

const owners = new Map([
  ["main", { agent: "main", name: "Desk", main: true }],
  ["kestrel", { agent: "kestrel", name: "Kestrel", main: false }],
]);

const hubThread = (agent: string, parent: string, rank: number, matches: { id: string; at: string; kind?: string; who?: unknown }[]) => ({
  agent,
  parent,
  name: `Name of ${parent}`,
  rank,
  matches: matches.map((m) => ({ who: { kind: "agent", id: agent, name: agent === "main" ? "Desk" : "Kestrel" }, kind: "reply", excerpt: `…the rate limit in ${m.id}`, ...m })),
});

const found = (key: string, rank: number | null, at: string, extra: Partial<FoundThread> = {}): FoundThread => ({
  key,
  target: { kind: "thread", ref: { kind: "room", room: "r", thread: key } },
  name: key,
  origin: "room",
  where: "Room r",
  mark: null,
  listed: false,
  rank,
  at,
  matches: [{ id: `${key}-m`, who: "Desk", mine: false, at, kind: "reply", excerpt: "x" }],
  ...extra,
});

const source = (kind: FoundSource["kind"], label: string, state: FoundSource["state"], threads: FoundThread[], extra: Partial<FoundSource> = {}): FoundSource => ({ kind, label, state, threads, next: null, capped: false, ...extra });

describe("a hub's answer", () => {
  it("is each thread with its matches, by the agents it knows, and where the next page starts", () => {
    const page = parseFound(
      {
        threads: [
          hubThread("main", "m1", 0.6, [{ id: "r1", at: "2026-12-03T11:48:00Z" }, { id: "m1", at: "2026-12-03T10:00:00Z", kind: "anchor", who: { kind: "you", id: "you", name: "You" } }]),
          hubThread("kestrel", "k1", 0.4, [{ id: "r9", at: "2026-12-26T13:10:00Z" }]),
          hubThread("stranger", "s1", 0.9, [{ id: "x", at: "2026-12-26T13:10:00Z" }]),
          { agent: "main", parent: "m2", matches: [] },
          { agent: "main", parent: "m3", rank: "high", matches: [{ id: "bad" }, { id: "ok", at: "2026-12-01T00:00:00Z", excerpt: "words", kind: "weird" }] },
        ],
        more: true,
        next: "3f000000.1.7",
      },
      "h",
      owners,
    );
    expect(page.next).toBe("3f000000.1.7");
    expect(page.threads.map((t) => [t.key, t.origin, t.where, t.rank])).toEqual([
      ["h/main#m1", "main", "Main", 0.6],
      ["h/kestrel#k1", "dm", "Kestrel’s DM", 0.4],
      ["h/main#m3", "main", "Main", null],
    ]);
    expect(page.threads[0]!.matches.map((m) => [m.id, m.who, m.mine, m.kind])).toEqual([
      ["r1", "Desk", false, "reply"],
      ["m1", "You", true, "anchor"],
    ]);
    expect(page.threads[0]!.target).toEqual({ kind: "thread", ref: { kind: "dm", hub: "h", agent: "main", parent: "m1" } });
    expect(page.threads[2]!.matches).toEqual([{ id: "ok", at: "2026-12-01T00:00:00Z", who: "Desk", mine: false, kind: "reply", excerpt: "words" }]);
    expect(parseFound({ threads: [], more: false, next: "ignored" }, "h", owners).next).toBeNull();
    expect(parseFound(null, "h", owners)).toEqual({ threads: [], next: null });
  });

  const plain = "…a brunch, then a run and runs…";
  const marked = "…a brunch, then a \uE000run\uE001 and \uE000runs\uE001…";

  it.each([
    ["its hub's mark", marked, marked],
    ["its excerpt, with no mark", undefined, plain],
    ["its excerpt, for an empty mark", "", plain],
    ["its excerpt, for a mark that isn't text", 7, plain],
    ["its excerpt, for a match never closed", "…a brunch, then a \uE000run and runs…", plain],
    ["its excerpt, for a match never opened", "…a brunch, then a run\uE001 and runs…", plain],
    ["its excerpt, for a match within a match", "…a brunch, then a \uE000\uE000run\uE001\uE001 and runs…", plain],
    ["its excerpt, for a mark around nothing", "…a brunch, then a \uE000\uE001run and runs…", plain],
    ["its excerpt, for a mark of other words", "a \uE000run\uE001", plain],
  ])("says a match's words as %s", (_, mark, said) => {
    const match = { id: "a", at: "2026-12-03T11:48:00Z", excerpt: plain, mark };
    expect(parseFound({ threads: [{ agent: "main", parent: "m1", matches: [match] }] }, "h", owners).threads[0]!.matches[0]!.excerpt).toBe(said);
  });
});

const roomMessage = (id: string, thread: string | undefined, at: string, author = "desk"): RoomMessage => ({ id, roomId: "r1", threadId: thread, author, content: `content ${id}`, createdAt: at }) as RoomMessage;

describe("room hits", () => {
  it("are grouped by their thread in the hub's order, with no thread's hit left out", () => {
    const hits: SearchHit[] = [
      { roomId: "r1", message: roomMessage("a", "t1", "2026-12-20T10:00:00Z"), snippet: "the \uE000rate limit\uE001 again" },
      { roomId: "r1", message: roomMessage("b", "t2", "2026-12-21T10:00:00Z", "you"), snippet: "" },
      { roomId: "r1", message: roomMessage("c", "t1", "2026-12-19T10:00:00Z"), snippet: "older" },
      { roomId: "r1", message: roomMessage("d", undefined, "2026-12-22T10:00:00Z"), snippet: "not in a thread" },
    ];
    const groups = roomFound(hits, (a) => (a === "you" ? "You" : "Desk"), (_r, t) => `Thread ${t}`, () => "releases");
    expect(groups.map((g) => [g.key, g.name, g.where, g.rank, g.matches.map((m) => m.id)])).toEqual([
      ["room:r1/t1", "Thread t1", "Room releases", null, ["a", "c"]],
      ["room:r1/t2", "Thread t2", "Room releases", null, ["b"]],
    ]);
    expect(groups[1]!.matches[0]).toMatchObject({ who: "You", mine: true, excerpt: "content b" });
  });
});

describe("an older hub's DM matches", () => {
  it("are one group that opens the DM, and none when nothing matched", () => {
    const g = dmFound([{ id: "x", from: "user", at: "2026-12-20T10:00:00Z", excerpt: "rate limit" }], "h", owners.get("kestrel")!);
    expect(g).toMatchObject({ key: "dm:h/kestrel", target: { kind: "dm", hub: "h", agent: "kestrel" }, name: "Your DM with Kestrel", rank: null });
    expect(g!.matches[0]).toMatchObject({ who: "You", mine: true, kind: "message" });
    expect(dmFound([], "h", owners.get("main")!)).toBeNull();
    expect(dmFound([{ id: "y", from: "agent", at: "2026-12-20T10:00:00Z", excerpt: "e" }], "h", owners.get("main")!)?.name).toBe("Main");
  });
});

describe("merging every source", () => {
  it("keeps each source's order, compares ranks where both have one, else the newer best match", () => {
    const hubA = [found("a1", 0.9, "2026-12-01T00:00:00Z"), found("a2", 0.2, "2026-12-25T00:00:00Z")];
    const hubB = [found("b1", 0.5, "2026-12-10T00:00:00Z")];
    const rooms = [found("r1", null, "2026-12-20T00:00:00Z"), found("r2", null, "2026-11-01T00:00:00Z")];
    expect(mergeFound([hubA, hubB, rooms]).map((t) => t.key)).toEqual(["r1", "a1", "b1", "a2", "r2"]);
    expect(mergeFound([hubA, hubB]).map((t) => t.key)).toEqual(["a1", "b1", "a2"]);
    expect(mergeFound([]).length).toBe(0);
  });

  it("keeps a thread found twice once, where it first comes", () => {
    const one = found("t", 0.5, "2026-12-01T00:00:00Z");
    expect(mergeFound([[one], [{ ...one, rank: 0.1 }]]).length).toBe(1);
  });

  it("is told by the list each thread's mark, where it lives and its name", () => {
    const row = { key: "a1", mark: "done", origin: "retired", where: "Old channel", name: "Invoice sync" } as ThreadRow;
    const [t] = withRows([found("a1", 0.9, "2026-12-01T00:00:00Z", { name: "A thread" })], new Map([["a1", row]]));
    expect(t).toMatchObject({ mark: "done", listed: true, origin: "retired", where: "Old channel", name: "Invoice sync" });
  });

  it("leaves finished threads out when asked", () => {
    const sources = {
      s: source("threads", "Hub", "ready", [found("a", 0.5, "2026-12-01T00:00:00Z", { mark: "done" }), found("b", 0.4, "2026-12-01T00:00:00Z")], { next: "c" }),
      f: source("rooms", "Laptop", "failed", []),
    };
    const all = foundOf(sources, new Map(), NO_FILTERS);
    expect(all.threads.map((t) => t.key)).toEqual(["a", "b"]);
    expect(all).toMatchObject({ more: true, next: true, loading: false, answered: true, failed: ["Laptop’s rooms"], stopped: [] });
    expect(foundOf(sources, new Map(), { ...NO_FILTERS, finished: false }).threads.map((t) => t.key)).toEqual(["b"]);
  });

  it("names a source that stopped partway apart from one that never answered, and pages on while another reads", () => {
    const all = foundOf(
      {
        a: source("threads", "Team hub", "failed", [found("a", 0.5, "2026-12-01T00:00:00Z")]),
        b: source("threads", "Old hub", "failed", []),
        c: source("rooms", "Laptop", "more", [found("c", null, "2026-12-01T00:00:00Z")]),
        d: source("threads", "Far hub", "ready", [], { next: "n" }),
      },
      new Map(),
      NO_FILTERS,
    );
    expect(all).toMatchObject({ failed: ["Old hub"], stopped: ["Team hub"], loading: false, paging: true, next: true });
    expect(foundOf({ b: source("threads", "Old hub", "failed", []) }, new Map(), NO_FILTERS).answered).toBe(false);
  });

  it("says there are more where a source held some back it can't page to", () => {
    const all = foundOf({ r: source("rooms", "Laptop", "ready", [found("r", null, "2026-12-01T00:00:00Z")], { capped: true }) }, new Map(), NO_FILTERS);
    expect(all).toMatchObject({ more: true, next: false });
  });
});

describe("a later page", () => {
  it("adds its matches to a thread already found, as an older hub's DM is found on every page", () => {
    const first = found("dm", null, "2026-12-20T00:00:00Z");
    const again = found("dm", null, "2026-12-01T00:00:00Z", { matches: [{ id: "later", who: "Desk", mine: false, at: "2026-12-01T00:00:00Z", kind: "message", excerpt: "y" }] });
    const merged = appendPage([first, found("x", null, "2026-12-19T00:00:00Z")], [again, found("y", null, "2026-11-01T00:00:00Z")]);
    expect(merged.map((t) => [t.key, t.matches.map((m) => m.id)])).toEqual([
      ["dm", ["dm-m", "later"]],
      ["x", ["x-m"]],
      ["y", ["y-m"]],
    ]);
  });
});

describe("the words marked", () => {
  it("are the words a full-text query reads: phrases unquoted, stop words and excluded words left out, stems cut", () => {
    expect(findTerms('"rate limit" -vendor or 429')).toEqual(["limit", "rate", "429"]);
    expect(findTerms("Retry-After, please")).toEqual(["please", "retry"]);
    expect(findTerms("limits limited limiting rates")).toEqual(["limit", "rate"]);
    expect(findTerms("string speed status process access proceed errors").sort()).toEqual(["access", "error", "proceed", "process", "speed", "status", "string"]);
    expect(findTerms("the rate limit is this")).toEqual(["limit", "rate"]);
    expect(findTerms("why did ci fail")).toEqual(["fail", "ci"]);
    expect(findTerms("down")).toEqual(["down"]);
    expect(findTerms("a")).toEqual([]);
    expect([anyOf("rate or limit"), anyOf("rate limit"), anyOf('"this or that" rate')]).toEqual([true, false, false]);
  });
});

describe("a deadline", () => {
  it("refuses once its time passes without an answer, and passes an answer through", async () => {
    vi.useFakeTimers();
    try {
      const late = withDeadline(new Promise(() => undefined), 1000);
      vi.advanceTimersByTime(1000);
      await expect(late).rejects.toThrow();
      await expect(withDeadline(Promise.resolve(3), 1000)).resolves.toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("what a source couldn't filter", () => {
  it("is filtered here: who said it and since when", () => {
    const t = found("t", null, "2026-12-20T00:00:00Z", {
      matches: [
        { id: "1", who: "You", mine: true, at: "2026-12-20T00:00:00Z", kind: "reply", excerpt: "" },
        { id: "2", who: "You (Finch)", mine: false, at: "2026-12-01T00:00:00Z", kind: "reply", excerpt: "" },
      ],
    });
    expect(kept([t], { ...NO_FILTERS, from: "you" }, null)[0]!.matches.map((m) => m.id)).toEqual(["1"]);
    expect(kept([t], { ...NO_FILTERS, from: "agent" }, null)[0]!.matches.map((m) => m.id)).toEqual(["2"]);
    expect(kept([t], NO_FILTERS, "2026-12-10T00:00:00Z")[0]!.matches.map((m) => m.id)).toEqual(["1"]);
    expect(kept([t], { ...NO_FILTERS, from: "you" }, "2026-12-25T00:00:00Z")).toEqual([]);
    expect(afterOf("any", 0)).toBeNull();
    expect(afterOf("day", Date.parse("2026-12-26T12:00:00Z"))).toBe("2026-12-25T12:00:00.000Z");
  });
});

describe("the summary", () => {
  it("says matches, threads and how many are finished, where the list knows every one", () => {
    const ts = [found("a", 1, "2026-12-01T00:00:00Z", { mark: "done", listed: true }), found("b", 1, "2026-12-01T00:00:00Z", { listed: true })];
    expect(summaryOf(ts, false)).toBe("2 matches in 2 threads · best match first · 1 of them finished");
    expect(summaryOf([ts[0]!, found("c", 1, "2026-12-01T00:00:00Z")], false)).toBe("2 matches in 2 threads · best match first");
    expect(summaryOf(ts.slice(1), false)).toBe("1 match in 1 thread · best match first");
    expect(summaryOf(ts.slice(1), true)).toBe("1+ matches in 1+ threads · best match first");
  });
});

describe("a search", () => {
  beforeEach(() => {
    asked.urls = [];
    asked.dm = [];
    asked.dmPages = null;
    asked.hang = false;
    useThreadFind.setState({ text: "", filters: NO_FILTERS, ran: null, sources: {}, older: [], asked: 0 });
  });
  afterEach(() => {
    useDesk.setState({ hub: null });
    useChat.setState({ rosterErrors: {} });
    vi.useRealTimers();
  });

  const settle = () => new Promise((r) => setTimeout(r, 0));

  it("asks a new hub for its threads and an older one for each DM, and says which is older", async () => {
    useChat.setState({
      hubs: [
        { id: "new", label: "Team hub", url: "http://new.test", local: false },
        { id: "old", label: "Old hub", url: "http://old.test", local: false },
      ] as never,
      roster: [
        { hubId: "new", id: "main", name: "Desk", isDefault: true },
        { hubId: "old", id: "finch", name: "Finch", isDefault: false },
      ] as never,
      hubFeatures: { new: new Set([FEATURES.threadsSearch, FEATURES.search]), old: new Set([FEATURES.search]) },
    });
    asked.body = { threads: [hubThread("main", "m1", 0.5, [{ id: "r1", at: "2026-12-03T11:48:00Z" }])], more: false };
    asked.dm = [{ id: "d1", from: "agent", at: "2026-12-02T00:00:00Z", excerpt: "the rate limit" }];
    runFind({ q: "rate limit", filters: { ...NO_FILTERS, from: "you", when: "week", finished: false }, open: null, now: Date.parse("2026-12-26T00:00:00Z") });
    await settle();
    const threads = asked.urls.find((u) => u.startsWith("/api/desk/threads/search"))!;
    const params = new URL(threads, "http://x").searchParams;
    expect(Object.fromEntries(params)).toEqual({ q: "rate limit", limit: "50", from: "you", after: "2026-12-19T00:00:00.000Z", finished: "false" });
    expect(asked.urls).toContain("dm:finch:rate limit");
    const s = useThreadFind.getState();
    expect(s.older).toEqual(["Old hub"]);
    expect(s.sources["threads:new"]!.threads.map((t) => t.key)).toEqual(["new/main#m1"]);
    expect(s.sources["dm:old/finch"]!.threads, "an agent's match isn't the person's, from: you").toEqual([]);
  });

  it("asks only the open thread's hub, for that thread, within it", async () => {
    useChat.setState({
      hubs: [{ id: "new", label: "Team hub", url: "http://new.test", local: false }] as never,
      roster: [
        { hubId: "new", id: "main", name: "Desk", isDefault: true },
        { hubId: "new", id: "kestrel", name: "Kestrel", isDefault: false },
      ] as never,
      hubFeatures: { new: new Set([FEATURES.threadsSearch]) },
    });
    const search = vi.fn(async () => []);
    useDesk.setState({ hub: { search } as never });
    asked.body = { threads: [hubThread("main", "m1", 0.5, [{ id: "r1", at: "2026-12-03T11:48:00Z" }]), hubThread("kestrel", "k1", 0.4, [{ id: "r2", at: "2026-12-03T11:48:00Z" }])], more: false };
    runFind({ q: "rate", filters: { ...NO_FILTERS, within: "open" }, open: { kind: "dm", hub: "new", agent: "main", parent: "m1" }, now: 0 });
    await settle();
    expect(new URL(asked.urls[0]!, "http://x").searchParams.get("in")).toBe("m1");
    expect(search).not.toHaveBeenCalled();
    expect(useThreadFind.getState().sources["threads:new"]!.threads.map((t) => t.key)).toEqual(["new/main#m1"]);
  });

  it("searches this computer's room threads and drops an older search's answer", async () => {
    useChat.setState({ hubs: [] as never, roster: [] as never, hubFeatures: {} });
    let answer: (hits: SearchHit[]) => void = () => undefined;
    const search = vi.fn(() => new Promise<SearchHit[]>((r) => (answer = r)));
    useDesk.setState({ hub: { search } as never, rooms: { r1: { id: "r1", name: "releases" } } as never });
    runFind({ q: "old", filters: NO_FILTERS, open: null, now: 0 });
    const first = answer;
    runFind({ q: "new", filters: NO_FILTERS, open: null, now: 0 });
    first([{ roomId: "r1", message: roomMessage("a", "t1", "2026-12-20T10:00:00Z"), snippet: "old" }]);
    answer([{ roomId: "r1", message: roomMessage("b", "t2", "2026-12-20T10:00:00Z"), snippet: "new" }]);
    await settle();
    expect(search).toHaveBeenLastCalledWith({ q: "new", has: [], inThread: true }, 100);
    expect(useThreadFind.getState().sources.rooms!.threads.map((t) => [t.key, t.where])).toEqual([["room:r1/t2", "Room releases"]]);
  });

  it("reads an older hub's DM a page further, its matches added to the DM's group", async () => {
    useChat.setState({
      hubs: [{ id: "old", label: "Old hub", url: "http://old.test", local: false }] as never,
      roster: [{ hubId: "old", id: "finch", name: "Finch", isDefault: false }] as never,
      hubFeatures: { old: new Set([FEATURES.search]) },
    });
    asked.dmPages = {
      "": { matches: [{ id: "d2", from: "agent", at: "2026-12-02T00:00:00Z", excerpt: "rate" }], more: true },
      d2: { matches: [{ id: "d1", from: "user", at: "2026-12-01T00:00:00Z", excerpt: "rate" }], more: false },
    };
    runFind({ q: "rate", filters: NO_FILTERS, open: null, now: 0 });
    await settle();
    findMore();
    await settle();
    const s = useThreadFind.getState().sources["dm:old/finch"]!;
    expect(asked.urls).toEqual(["dm:finch:rate", "dm:finch:rate<d2"]);
    expect(s.threads.map((t) => t.matches.map((m) => m.id))).toEqual([["d2", "d1"]]);
    expect(s.next).toBeNull();
  });

  it("says an older hub can't search inside the open thread, and asks it nothing", async () => {
    useChat.setState({
      hubs: [{ id: "old", label: "Old hub", url: "http://old.test", local: false }] as never,
      roster: [{ hubId: "old", id: "finch", name: "Finch", isDefault: false }] as never,
      hubFeatures: { old: new Set([FEATURES.search]) },
    });
    runFind({ q: "rate", filters: { ...NO_FILTERS, within: "open" }, open: { kind: "dm", hub: "old", agent: "finch", parent: "p" }, now: 0 });
    await settle();
    expect(asked.urls).toEqual([]);
    expect(useThreadFind.getState()).toMatchObject({ ran: "rate", older: ["Old hub"], sources: {} });
  });

  it("names a hub that doesn't answer in time, hasn't said what it can do, or whose agents can't be read", async () => {
    vi.useFakeTimers();
    useChat.setState({
      hubs: [
        { id: "slow", label: "Slow hub", url: "http://slow.test", local: false },
        { id: "quiet", label: "Quiet hub", url: "http://quiet.test", local: false },
        { id: "down", label: "Down hub", url: "http://down.test", local: false },
        { id: "flaky", label: "Flaky hub", url: "http://flaky.test", local: false },
      ] as never,
      roster: [
        { hubId: "slow", id: "main", name: "Desk", isDefault: true },
        { hubId: "quiet", id: "wren", name: "Wren", isDefault: false },
        { hubId: "flaky", id: "kite", name: "Kite", isDefault: false },
      ] as never,
      hubFeatures: { slow: new Set([FEATURES.threadsSearch]), down: new Set([FEATURES.threadsSearch]), flaky: new Set([FEATURES.threadsSearch]) },
      rosterErrors: { down: "unreachable", flaky: "unreachable" },
    });
    asked.hang = true;
    runFind({ q: "rate", filters: NO_FILTERS, open: null, now: 0 });
    await vi.advanceTimersByTimeAsync(0);
    expect(useThreadFind.getState().sources["threads:slow"]!.state).toBe("loading");
    expect(useThreadFind.getState().sources["threads:quiet"]!.state).toBe("failed");
    expect(useThreadFind.getState().sources["threads:down"]!.state).toBe("failed");
    expect(useThreadFind.getState().sources["threads:flaky"]!.state).toBe("loading");
    await vi.advanceTimersByTimeAsync(15_000);
    expect(foundOf(useThreadFind.getState().sources, new Map(), NO_FILTERS)).toMatchObject({ loading: false, answered: false, failed: ["Slow hub", "Quiet hub", "Down hub", "Flaky hub"] });
  });

  it("forgets what it found once the words are cleared by hand", () => {
    useThreadFind.setState({ text: "rate", ran: "rate", sources: { rooms: source("rooms", "Laptop", "ready", []) }, older: ["Old hub"], asked: 4 });
    setFindText("");
    expect(useThreadFind.getState()).toMatchObject({ text: "", ran: null, sources: {}, older: [], asked: 5 });
    setFindText("r");
    expect(useThreadFind.getState()).toMatchObject({ text: "r", asked: 5 });
  });
});
