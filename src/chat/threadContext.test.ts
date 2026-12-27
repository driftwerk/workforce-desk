import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeSocket } from "../testing/sockets";
import { useBossStates } from "../rooms/bossState";
import type { BossState } from "../hub/types";
import { useChat, waitsHere } from "./store";
import { threadKey } from "./thread";
import { FEATURES, type Agent, type HubAccount } from "./types";

// A thread's turns carry the DM up to the message it is on, for an ordinary
// agent as for a boss, even where Desk hasn't that message loaded.

const hub: HubAccount = { id: "acme", label: "Acme", url: "http://127.0.0.1:9", local: false, revision: "t" };
const scout: Agent = { hubId: "acme", id: "scout", name: "Scout", model: null, provider: null, isDefault: false };
const lead: Agent = { hubId: "acme", id: "lead", name: "Lead", model: null, provider: null, isDefault: false };
const conversingState = { runtime: "conversation", conversations: [] } as unknown as BossState;
const FEATURE_SET = [FEATURES.place, FEATURES.stream, FEATURES.dmThreads, FEATURES.threadStarts];

const row = (id: string, from: "user" | "agent", text: string, extra: object = {}) => ({ id, from, text, at: "2026-12-01T10:00:00Z", ...extra });

/** A hub whose DM with each agent, read around a message, holds `rows`. */
const hubWith = (rows: Record<string, object[]>) => {
  const reads: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL | Request) => {
      const at = new URL(String(url instanceof Request ? url.url : url));
      const agent = /\/api\/desk\/conversations\/([^/]+)$/.exec(at.pathname)?.[1];
      if (agent && at.searchParams.get("around")) {
        reads.push(`${agent}:${at.searchParams.get("around")}`);
        return Response.json({ messages: rows[agent] ?? [], more: false, more_after: false });
      }
      return new Response("", { status: 404 });
    }),
  );
  return reads;
};

const opened = async (key: string, agentId: string) => {
  useChat.getState().watchDm(key);
  const socket = FakeSocket.opened.find((s) => s.query.get("agent_id") === agentId && s.query.get("channel") === `desk:thread:${key.split("#").at(-1)}`)!;
  await Promise.resolve();
  socket.receive({ type: "connected", session_id: `s-${key}`, features: FEATURE_SET });
  return socket;
};

/** Waits for thread `key`'s read of its DM to bring it back. */
const leadRead = (key: string) => vi.waitFor(() => expect(Array.isArray(useChat.getState().leads[key])).toBe(true));

const sentTurn = (socket: FakeSocket) => (socket.sent.at(-1) as { desk?: { place?: unknown; context?: unknown } }).desk;

beforeEach(() => {
  FakeSocket.reset();
  vi.stubGlobal("WebSocket", FakeSocket);
  useBossStates.setState({ "acme/lead": conversingState }, true);
  useChat.setState({ hubs: [hub], roster: [scout, lead], conversations: {}, histories: {}, around: {}, leads: {}, starting: {}, setAside: {} });
});
afterEach(() => {
  for (const key of Object.keys(useChat.getState().conversations)) useChat.getState().forget(key);
  vi.unstubAllGlobals();
});

describe.each([
  { who: "an ordinary agent", agent: scout },
  { who: "a boss", agent: lead },
])("A thread of $who's DM", ({ agent }) => {
  const key = threadKey(`acme/${agent.id}`, "p");

  it("carries the DM up to its message, read from the hub where the DM hasn't it loaded", async () => {
    const reads = hubWith({ [agent.id]: [row("a", "user", "the deploy failed"), row("p", "agent", "the cache is stale"), row("z", "user", "later")] });
    const socket = await opened(key, agent.id);
    await leadRead(key);
    expect(reads).toEqual([`${agent.id}:p`]);
    expect(useChat.getState().send(key, "clear it?")).toBe(true);
    expect(sentTurn(socket)).toMatchObject({
      place: { kind: "dm", thread: "p" },
      context: [
        { from: "You", text: "the deploy failed" },
        { from: agent.name, text: "the cache is stale" },
      ],
    });
  });

  it("reads nothing where the DM has its message loaded", async () => {
    const reads = hubWith({});
    useChat.setState({
      histories: { [`acme/${agent.id}`]: { state: "ready", messages: [{ id: "p", role: "user", content: "ship it?", at: "2026-12-01T10:00:00Z", status: "complete", tools: [] }], more: false, earlier: "idle", loadedAt: null } },
    });
    const socket = await opened(key, agent.id);
    await Promise.resolve();
    expect(reads).toEqual([]);
    useChat.getState().send(key, "now?");
    expect(sentTurn(socket)?.context).toEqual([{ from: "You", text: "ship it?" }]);
  });

  it("carries none for a thread its message started, as read from the hub", async () => {
    hubWith({ [agent.id]: [row("p", "user", "ship it?", { mark: { starts_thread: true } })] });
    const socket = await opened(key, agent.id);
    await leadRead(key);
    useChat.getState().send(key, "now?");
    expect(sentTurn(socket)?.context).toEqual([]);
  });

  it("is forgotten with the thread", async () => {
    hubWith({ [agent.id]: [row("p", "user", "ship it?")] });
    await opened(key, agent.id);
    await leadRead(key);
    useChat.getState().forget(key);
    expect(useChat.getState().leads[key]).toBeUndefined();
  });
});

describe("A thread's read of its DM", () => {
  it("isn't made for a thread its own message started, whose first send isn't held", async () => {
    const reads = hubWith({});
    const started = useChat.getState().startThread("acme/scout", "ship it?");
    const socket = FakeSocket.opened.find((s) => s.query.get("agent_id") === "scout" && s.query.get("channel")?.startsWith("desk:thread:"))!;
    await Promise.resolve();
    socket.receive({ type: "connected", session_id: "s-started", features: FEATURE_SET });
    const id = await started;
    expect(id).not.toBeNull();
    expect(reads).toEqual([]);
    expect(useChat.getState().leads[threadKey("acme/scout", id!)]).toBeUndefined();
    expect(socket.chats).toHaveLength(1);
  });


  it("is its own agent's: another agent's thread on a message of the same id reads its own DM", async () => {
    const reads = hubWith({ scout: [row("p", "user", "scout's message")], lead: [row("p", "user", "lead's message")] });
    const scoutThread = await opened(threadKey("acme/scout", "p"), "scout");
    const leadThread = await opened(threadKey("acme/lead", "p"), "lead");
    await leadRead("acme/scout#p");
    await leadRead("acme/lead#p");
    expect(reads.sort()).toEqual(["lead:p", "scout:p"]);
    useChat.getState().send("acme/scout#p", "yes?");
    useChat.getState().send("acme/lead#p", "yes?");
    expect(sentTurn(scoutThread)?.context).toEqual([{ from: "You", text: "scout's message" }]);
    expect(sentTurn(leadThread)?.context).toEqual([{ from: "You", text: "lead's message" }]);
  });

  it("is dropped when the thread was forgotten before it came back", async () => {
    let answer!: (r: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => (answer = resolve))));
    const key = threadKey("acme/scout", "p");
    await opened(key, "scout");
    useChat.getState().forget(key);
    answer(Response.json({ messages: [row("p", "user", "ship it?")] }));
    await new Promise((r) => setTimeout(r, 0));
    expect(useChat.getState().leads[key]).toBeUndefined();
  });

  it("holds what the thread queued until it is read, then sends it with the context", async () => {
    let answer!: (r: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => (answer = resolve))));
    const key = threadKey("acme/scout", "p");
    const socket = await opened(key, "scout");
    useChat.getState().enqueue(key, "clear it?");
    await new Promise((r) => setTimeout(r, 0));
    expect(socket.chats).toHaveLength(0);
    answer(Response.json({ messages: [row("p", "agent", "the cache is stale")] }));
    await vi.waitFor(() => expect(socket.chats).toHaveLength(1));
    expect(sentTurn(socket)?.context).toEqual([{ from: "Scout", text: "the cache is stale" }]);
  });

  it("makes what's sent to the thread wait in its queue while it is read", async () => {
    let answer!: (r: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => (answer = resolve))));
    const key = threadKey("acme/scout", "p");
    await opened(key, "scout");
    expect(waitsHere(useChat.getState(), key)).toBe(true);
    answer(Response.json({ messages: [row("p", "agent", "the cache is stale")] }));
    await leadRead(key);
    expect(waitsHere(useChat.getState(), key)).toBe(false);
  });

  it("leaves out what an edit or a delete set aside since", async () => {
    hubWith({ scout: [row("a", "user", "deleted since"), row("b", "user", "the deploy failed"), row("p", "agent", "the cache is stale")] });
    const key = threadKey("acme/scout", "p");
    const socket = await opened(key, "scout");
    await leadRead(key);
    useChat.setState({ setAside: { "acme/scout": ["a"] } });
    useChat.getState().send(key, "clear it?");
    expect(sentTurn(socket)?.context).toEqual([
      { from: "You", text: "the deploy failed" },
      { from: "Scout", text: "the cache is stale" },
    ]);
  });

  it("sends what the thread queued once its read failed, without context", async () => {
    let refuse!: (r: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => (refuse = resolve))));
    const key = threadKey("acme/scout", "p");
    const socket = await opened(key, "scout");
    useChat.getState().enqueue(key, "clear it?");
    refuse(new Response("", { status: 503 }));
    await vi.waitFor(() => expect(socket.chats).toHaveLength(1));
    expect(sentTurn(socket)?.context).toEqual([]);
  });

  it("is read again when the thread connects again after a read that failed", async () => {
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL | Request) =>
        !String(url instanceof Request ? url.url : url).includes("around=")
          ? new Response("", { status: 404 })
          : ++calls === 1
            ? new Response("", { status: 503 })
            : Response.json({ messages: [row("p", "user", "ship it?")] }),
      ),
    );
    const key = threadKey("acme/scout", "p");
    const first = await opened(key, "scout");
    await vi.waitFor(() => expect(useChat.getState().leads[key]).toBeUndefined());
    expect(calls).toBe(1);
    first.drop();
    await vi.waitFor(() => expect(FakeSocket.find("/ws", "scout", "desk:thread:p")).toBeDefined(), { timeout: 3000 });
    const again = FakeSocket.find("/ws", "scout", "desk:thread:p")!;
    await Promise.resolve();
    again.receive({ type: "connected", session_id: "s-again", features: FEATURE_SET });
    await leadRead(key);
    expect(calls).toBe(2);
  });

  it("leaves the turn without context where the hub can't read around a message", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 404 })));
    const key = threadKey("acme/scout", "p");
    const socket = await opened(key, "scout");
    await new Promise((r) => setTimeout(r, 0));
    useChat.getState().send(key, "now?");
    expect(sentTurn(socket)?.context).toEqual([]);
  });
});
