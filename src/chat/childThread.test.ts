import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeSocket } from "../testing/sockets";
import { useBossStates } from "../rooms/bossState";
import type { BossState } from "../hub/types";
import { useChat } from "./store";
import { threadKey } from "./thread";
import { FEATURES, type Agent, type HubAccount } from "./types";

// A thread of a conversing boss's DM, on a hub whose threads are its work
// channels, is a conversation of its own: it ends its own turns, as the DM
// does, and on an older hub it runs none.

const hub: HubAccount = { id: "dw", label: "Driftwerk", url: "http://127.0.0.1:9", local: false, revision: "t" };
const agent: Agent = { hubId: "dw", id: "allan", name: "Allan", model: null, provider: null, isDefault: false };
const BASE = "dw/allan";
const KEY = threadKey(BASE, "k4");
const conversingState = { runtime: "conversation", conversations: [] } as unknown as BossState;

const opened = async (features: string[]) => {
  useChat.getState().watchDm(KEY);
  const socket = FakeSocket.find("/ws", "allan")!;
  await Promise.resolve();
  socket.receive({ type: "connected", session_id: "s-k4", features });
  return socket;
};

beforeEach(() => {
  FakeSocket.reset();
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 404 })));
  useBossStates.setState({ [BASE]: conversingState }, true);
  useChat.setState({ hubs: [hub], roster: [agent], conversations: {}, histories: {} });
});
afterEach(() => {
  useChat.getState().forget(KEY);
  vi.unstubAllGlobals();
});

describe("A thread of a conversing boss's DM", () => {
  it("ends its own turns on a hub whose threads are conversations of their own", async () => {
    const socket = await opened([FEATURES.stream, FEATURES.workChannels]);
    expect(socket.query.get("channel")).toBe("desk:thread:k4");
    expect(useChat.getState().conversations[KEY]?.endsOwn).toBe(true);
    useBossStates.setState({ [BASE]: { ...conversingState, runtime: "classic" } as BossState });
    expect(useChat.getState().conversations[KEY]?.endsOwn).toBe(false);
  });

  it("learns how its boss runs when opened before its DM was shown", async () => {
    useBossStates.setState({}, true);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL | Request) =>
        String(url instanceof Request ? url.url : url).includes("/api/desk/boss/allan/state")
          ? Response.json({ runtime: "conversation", conversations: [] })
          : new Response("", { status: 404 }),
      ),
    );
    await opened([FEATURES.stream, FEATURES.workChannels]);
    await vi.waitFor(() => expect(useChat.getState().conversations[KEY]?.endsOwn).toBe(true));
  });

  it("runs no turns of its own on an older hub, the DM's answering there", async () => {
    await opened([FEATURES.stream, FEATURES.dmThreads]);
    expect(useChat.getState().conversations[KEY]?.endsOwn).toBeFalsy();
  });
});
