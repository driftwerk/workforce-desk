import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeSocket } from "../testing/sockets";
import { useBossStates } from "../rooms/bossState";
import type { BossState } from "../hub/types";
import { useChat } from "./store";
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

const sentTurn = (socket: FakeSocket) => (socket.sent.at(-1) as { desk?: { place?: unknown; context?: unknown } }).desk;

beforeEach(() => {
  FakeSocket.reset();
  vi.stubGlobal("WebSocket", FakeSocket);
  useBossStates.setState({ "acme/lead": conversingState }, true);
  useChat.setState({ hubs: [hub], roster: [scout, lead], conversations: {}, histories: {}, around: {}, leads: {}, starting: {} });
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
    await vi.waitFor(() => expect(useChat.getState().leads[key]).toBeDefined());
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
    await vi.waitFor(() => expect(useChat.getState().leads[key]).toBeDefined());
    useChat.getState().send(key, "now?");
    expect(sentTurn(socket)?.context).toEqual([]);
  });

  it("is forgotten with the thread", async () => {
    hubWith({ [agent.id]: [row("p", "user", "ship it?")] });
    await opened(key, agent.id);
    await vi.waitFor(() => expect(useChat.getState().leads[key]).toBeDefined());
    useChat.getState().forget(key);
    expect(useChat.getState().leads[key]).toBeUndefined();
  });
});

describe("A thread's read of its DM", () => {
  it("is its own agent's: another agent's thread on a message of the same id reads its own DM", async () => {
    const reads = hubWith({ scout: [row("p", "user", "scout's message")], lead: [row("p", "user", "lead's message")] });
    const scoutThread = await opened(threadKey("acme/scout", "p"), "scout");
    const leadThread = await opened(threadKey("acme/lead", "p"), "lead");
    await vi.waitFor(() => expect(Object.keys(useChat.getState().leads).sort()).toEqual(["acme/lead#p", "acme/scout#p"]));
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

  it("leaves the turn without context where the hub can't read around a message", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 404 })));
    const key = threadKey("acme/scout", "p");
    const socket = await opened(key, "scout");
    await new Promise((r) => setTimeout(r, 0));
    useChat.getState().send(key, "now?");
    expect(sentTurn(socket)?.context).toEqual([]);
  });
});
