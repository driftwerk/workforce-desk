import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchChannels, type WorkChannel } from "./channels";
import { emptyConversation } from "./conversation";
import { useChat } from "./store";
import { useBossStates } from "../rooms/bossState";
import type { Agent, HubAccount } from "./types";
import type { BossState } from "../hub/types";

const net = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock("../hub/net", async (original) => ({
  ...(await original<typeof import("../hub/net")>()),
  pairedHub: () => net,
}));

const hub: HubAccount = { id: "dw", label: "Driftwerk", url: "https://hub.example.com", local: false, revision: "t" };
const agent: Agent = { hubId: "dw", id: "allan", name: "Allan", model: null, provider: null, isDefault: false };
const KEY = "dw/allan";
const json = (body: unknown, status = 200) => ({ ok: status < 400, status, headers: new Headers({ "content-type": "application/json" }), json: async () => body });

const billing = {
  conversation: "c-1",
  item: "i-1",
  handle: "w1",
  anchor: "row-1",
  title: "Billing export",
  ticket: "DW-676",
  pr: null,
  channel_state: "open",
  paused: null,
  running: true,
  queued: false,
  sessions: [{ id: "s-1", name: "billing-export", state: "working" }, { name: "no id" }],
  replies: 4,
  last_at: "2026-12-18T10:00:00Z",
  needs: 1,
  done_evidence: null,
};

const shown: WorkChannel = {
  conversation: "c-1",
  item: "i-1",
  handle: "w1",
  anchor: "row-1",
  title: "Billing export",
  ticket: "DW-676",
  pr: null,
  state: "open",
  paused: null,
  running: true,
  queued: false,
  sessions: [{ id: "s-1", name: "billing-export", state: "working" }],
  replies: 4,
  lastAt: "2026-12-18T10:00:00Z",
  needs: 1,
  doneEvidence: null,
};

const conversingState = { runtime: "conversation", conversations: [] } as unknown as BossState;

beforeEach(() => {
  net.fetch.mockReset();
  useBossStates.setState({}, true);
  useChat.setState({ hubs: [hub], roster: [agent], channels: {}, conversations: {} });
});

describe("The hub's work channels", () => {
  it("lists the main conversation's channels asked of by its scope, skipping what isn't one", async () => {
    net.fetch.mockResolvedValue(
      json({
        agent: "allan",
        conversations: [
          { scope: "main", conversation: "m-1", channels: [billing, { conversation: "c-2", anchor: "row-2", channel_state: "gone" }, null] },
          { scope: "main/t:row-9", conversation: "c-9", channels: [{ ...billing, conversation: "c-9" }] },
        ],
      }),
    );
    expect(await fetchChannels(hub, "allan")).toEqual([shown]);
    expect(net.fetch).toHaveBeenCalledWith("GET", "/api/desk/conversations/allan/channels?scope=main");
    await fetchChannels(hub, "allan", { scope: "g-1", archived: true });
    expect(net.fetch).toHaveBeenLastCalledWith("GET", "/api/desk/conversations/allan/channels?scope=g-1&archived=1");
  });

  it("are none on a hub without them, or for an agent that is no boss of yours", async () => {
    net.fetch.mockResolvedValueOnce(json({ error: "not found" }, 404));
    expect(await fetchChannels(hub, "allan")).toBeNull();
    net.fetch.mockResolvedValueOnce({ ok: true, status: 200, headers: new Headers({ "content-type": "text/html" }), json: async () => ({}) });
    expect(await fetchChannels(hub, "allan")).toBeNull();
    net.fetch.mockResolvedValueOnce(json({ error: "unavailable" }, 503));
    await expect(fetchChannels(hub, "allan")).rejects.toThrow();
  });
});

describe("A boss's channels in the store", () => {
  const open = (features: string[]) => useChat.setState({ conversations: { [KEY]: { ...emptyConversation(), features: new Set(features) } } });

  it("are read for a conversing boss on a hub that keeps them, and dropped where it no longer does", async () => {
    open(["boss.work_channels"]);
    useBossStates.setState({ [KEY]: conversingState });
    net.fetch.mockResolvedValue(json({ conversations: [{ scope: "main", conversation: "m-1", channels: [billing] }] }));
    await useChat.getState().loadChannels(KEY);
    expect(useChat.getState().channels[KEY]).toEqual([shown]);
    net.fetch.mockResolvedValue(json({ error: "no_boss" }, 404));
    await useChat.getState().loadChannels(KEY);
    expect(useChat.getState().channels[KEY]).toBeUndefined();
  });

  it("are never asked of a hub without them, a boss that doesn't converse, or a thread", async () => {
    open(["desk.dm_threads"]);
    useBossStates.setState({ [KEY]: conversingState });
    await useChat.getState().loadChannels(KEY);
    open(["boss.work_channels"]);
    useBossStates.setState({ [KEY]: { ...conversingState, runtime: "classic" } as BossState });
    await useChat.getState().loadChannels(KEY);
    await useChat.getState().loadChannels(`${KEY}#row-1`);
    expect(net.fetch).not.toHaveBeenCalled();
  });

  it("keep what was shown when the hub can't be read, and aren't set by a read begun before the DM was forgotten", async () => {
    open(["boss.work_channels"]);
    useBossStates.setState({ [KEY]: conversingState });
    useChat.setState({ channels: { [KEY]: [shown] } });
    net.fetch.mockResolvedValueOnce(json({ error: "unavailable" }, 503));
    await useChat.getState().loadChannels(KEY);
    expect(useChat.getState().channels[KEY]).toEqual([shown]);
    let late!: (r: unknown) => void;
    net.fetch.mockReturnValueOnce(new Promise((resolve) => (late = resolve)));
    const stale = useChat.getState().loadChannels(KEY);
    useChat.getState().forget(KEY);
    expect(useChat.getState().channels[KEY]).toBeUndefined();
    open(["boss.work_channels"]);
    late(json({ conversations: [{ scope: "main", conversation: "m-1", channels: [billing] }] }));
    await stale;
    expect(useChat.getState().channels[KEY]).toBeUndefined();
  });

  it("are read with the DM's threads", async () => {
    open(["boss.work_channels", "desk.dm_threads"]);
    useBossStates.setState({ [KEY]: conversingState });
    net.fetch.mockImplementation(async (_m: string, path: string) =>
      json(path.includes("/channels") ? { conversations: [{ scope: "main", conversation: "m-1", channels: [billing] }] } : { threads: [] }),
    );
    await useChat.getState().loadThreads(KEY);
    await vi.waitFor(() => expect(useChat.getState().channels[KEY]).toEqual([shown]));
    expect(useChat.getState().threads[KEY]).toEqual([]);
  });
});
