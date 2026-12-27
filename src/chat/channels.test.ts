import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchChannels, resumeChannel, resumeHelper, stopChannel, stopHelper, type WorkChannel } from "./channels";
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
  helps: null,
  name: null,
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
  helps: null,
  name: null,
  handle: "w1",
  anchor: "row-1",
  title: "Billing export",
  ticket: "DW-676",
  pr: null,
  state: "open",
  paused: null,
  pausedSaid: null,
  resumable: null,
  running: true,
  queued: false,
  sessions: [{ id: "s-1", name: "billing-export", state: "working" }],
  replies: 4,
  lastAt: "2026-12-18T10:00:00Z",
  needs: 1,
  doneEvidence: null,
  ticketTitle: null,
  openedAt: null,
  archivesAt: null,
  retiredAt: null,
  slack: null,
  read: null,
  unread: null,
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
        conversations: [{ scope: "main", conversation: "m-1", channels: [billing, { conversation: "c-2", anchor: "row-2", channel_state: "gone" }, null] }, null, { scope: "main" }],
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

describe("Changing a channel on its hub", () => {
  it("reads what the hub says of a channel beyond its list, where it says", async () => {
    net.fetch.mockResolvedValue(
      json({
        conversations: [
          {
            channels: [
              {
                ...billing,
                ticket_title: "CSV and Parquet exports",
                opened_at: "2026-12-18T09:02:00Z",
                archives_at: "2026-12-25T09:00:00Z",
                slack: "https://slack.example/t/1",
              },
            ],
          },
        ],
      }),
    );
    expect(await fetchChannels(hub, "allan")).toEqual([
      { ...shown, ticketTitle: "CSV and Parquet exports", openedAt: "2026-12-18T09:02:00Z", archivesAt: "2026-12-25T09:00:00Z", slack: "https://slack.example/t/1" },
    ]);
  });

  it("reads how far you've read a channel and what's unread in it, where its hub counts them", async () => {
    const unread = { count: 3, for_you: 2, first: "m-7", last: { at: "2026-12-18T10:00:00Z", message_id: "m-9" }, capped: false };
    net.fetch.mockResolvedValue(
      json({
        conversations: [
          {
            channels: [
              { ...billing, read: { at: "2026-12-18T09:00:00Z", message_id: "m-6" }, unread },
              { ...billing, anchor: "row-2", read: null, unread: null },
              { ...billing, anchor: "row-3", read: { message_id: "m-1" }, unread: { for_you: 1 } },
              { ...billing, anchor: "row-4", unread: { count: 1, last: { at: 5 } } },
            ],
          },
        ],
      }),
    );
    expect(await fetchChannels(hub, "allan")).toEqual([
      { ...shown, read: { at: "2026-12-18T09:00:00Z", message: "m-6" }, unread },
      { ...shown, anchor: "row-2" },
      { ...shown, anchor: "row-3" },
      { ...shown, anchor: "row-4", unread: { count: 1, for_you: 0, first: null, last: null, capped: false } },
    ]);
  });

  it("stops one and lets it run again, on main's scope", async () => {
    net.fetch.mockResolvedValue(json({ conversation: "c-1", stopped: true }));
    await stopChannel(hub, "allan", "c-1");
    expect(net.fetch).toHaveBeenLastCalledWith("POST", "/api/desk/conversations/allan/channels/c-1/stop?scope=main", expect.anything());
    net.fetch.mockResolvedValue(json({ conversation: "c-1", resumed: "failing" }));
    expect(await resumeChannel(hub, "allan", "c-1")).toEqual({ lifted: "failing", said: null });
    expect(net.fetch).toHaveBeenLastCalledWith("POST", "/api/desk/conversations/allan/channels/c-1/resume?scope=main", expect.anything());
  });

  it("stops and resumes a helper on its own routes", async () => {
    net.fetch.mockResolvedValue(json({ conversation: "c-1", stopped: true }));
    await stopHelper(hub, "allan", "c-1");
    expect(net.fetch).toHaveBeenLastCalledWith("POST", "/api/desk/conversations/allan/helpers/c-1/stop?scope=main", expect.anything());
    net.fetch.mockResolvedValue(json({ conversation: "c-1", resumed: null, said: "Your plan's limit holds it." }));
    expect(await resumeHelper(hub, "allan", "c-1")).toEqual({ lifted: null, said: "Your plan's limit holds it." });
    expect(net.fetch).toHaveBeenLastCalledWith("POST", "/api/desk/conversations/allan/helpers/c-1/resume?scope=main", expect.anything());
  });

  it("reads a helper's request and name", async () => {
    net.fetch.mockResolvedValue(json({ conversations: [{ channels: [{ ...billing, item: null, helps: "ask-1", name: "Billing export" }, { ...billing, name: "" }] }] }));
    const [named, unnamed] = (await fetchChannels(hub, "allan"))!;
    expect([named!.item, named!.helps, named!.name]).toEqual([null, "ask-1", "Billing export"]);
    expect([unnamed!.helps, unnamed!.name]).toEqual([null, null]);
  });

  it("says a Resume lifted nothing, and why it stays paused where its hub says", async () => {
    net.fetch.mockResolvedValue(json({ conversation: "c-1", resumed: null }));
    expect(await resumeChannel(hub, "allan", "c-1")).toEqual({ lifted: null, said: null });
    const stays = "It stays paused until the setting that paused it changes back.";
    net.fetch.mockResolvedValue(json({ conversation: "c-1", resumed: null, said: stays }));
    expect(await resumeChannel(hub, "allan", "c-1")).toEqual({ lifted: null, said: stays });
    net.fetch.mockResolvedValue(json({ conversation: "c-1", resumed: "runaway", said: null }));
    expect(await resumeChannel(hub, "allan", "c-1")).toEqual({ lifted: "runaway", said: null });
  });

  it("reads why a channel is paused and whether Resume lifts it, where its hub says", async () => {
    net.fetch.mockResolvedValue(
      json({ conversations: [{ channels: [{ ...billing, paused: "runaway", paused_said: "Paused: I ran far more turns than usual.", resumable: true }, { ...billing, conversation: "c-2" }] }] }),
    );
    const [said, older] = (await fetchChannels(hub, "allan"))!;
    expect([said!.paused, said!.pausedSaid, said!.resumable]).toEqual(["runaway", "Paused: I ran far more turns than usual.", true]);
    expect([older!.pausedSaid, older!.resumable]).toEqual([null, null]);
  });

  it("throws what the hub refused with", async () => {
    net.fetch.mockResolvedValue(json({ error: "channels_retired", said: "work channels are retired" }, 410));
    await expect(stopChannel(hub, "allan", "c-1")).rejects.toThrow();
  });

  it("asks for the retired ones alone when told to, and reads when each was retired", async () => {
    const retired = { ...billing, item: null, handle: null, channel_state: "archived", retired_at: "2026-12-20T08:00:00Z" };
    net.fetch.mockResolvedValue(json({ conversations: [{ channels: [retired] }] }));
    const [read] = (await fetchChannels(hub, "allan", { retired: true }))!;
    expect(net.fetch).toHaveBeenLastCalledWith("GET", "/api/desk/conversations/allan/channels?scope=main&retired=1");
    expect([read!.item, read!.state, read!.retiredAt, read!.title]).toEqual([null, "archived", "2026-12-20T08:00:00Z", billing.title]);
    await fetchChannels(hub, "allan");
    expect(net.fetch).toHaveBeenLastCalledWith("GET", "/api/desk/conversations/allan/channels?scope=main");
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

  it("are read with the ended ones on a hub whose threads are helpers, so their chips say how they ended", async () => {
    useBossStates.setState({ [KEY]: conversingState });
    net.fetch.mockResolvedValue(json({ conversations: [{ scope: "main", conversation: "m-1", channels: [] }] }));
    open(["boss.work_channels", "boss.threads_are_helpers"]);
    await useChat.getState().loadChannels(KEY);
    expect(net.fetch).toHaveBeenLastCalledWith("GET", "/api/desk/conversations/allan/channels?scope=main&archived=1");
    open(["boss.work_channels"]);
    await useChat.getState().loadChannels(KEY);
    expect(net.fetch).toHaveBeenLastCalledWith("GET", "/api/desk/conversations/allan/channels?scope=main");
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

  it("are read once at a time: asked again while read, they are read once more after, for every asker", async () => {
    open(["boss.work_channels"]);
    useBossStates.setState({ [KEY]: conversingState });
    const later: ((r: unknown) => void)[] = [];
    net.fetch.mockImplementation(() => new Promise((resolve) => later.push(resolve)));
    const first = useChat.getState().loadChannels(KEY);
    const asked = [useChat.getState().loadChannels(KEY), useChat.getState().loadChannels(KEY), useChat.getState().loadChannels(KEY)];
    await vi.waitFor(() => expect(later).toHaveLength(1));
    later[0]!(json({ conversations: [{ scope: "main", conversation: "m-1", channels: [] }] }));
    await vi.waitFor(() => expect(later).toHaveLength(2));
    later[1]!(json({ conversations: [{ scope: "main", conversation: "m-1", channels: [billing] }] }));
    await Promise.all([first, ...asked]);
    expect(net.fetch).toHaveBeenCalledTimes(2);
    expect(useChat.getState().channels[KEY]).toEqual([shown]);
  });

  it("are read afresh once the DM was forgotten, whatever read of them still hangs", async () => {
    open(["boss.work_channels"]);
    useBossStates.setState({ [KEY]: conversingState });
    net.fetch.mockReturnValueOnce(new Promise(() => undefined));
    void useChat.getState().loadChannels(KEY);
    await vi.waitFor(() => expect(net.fetch).toHaveBeenCalledTimes(1));
    useChat.getState().forget(KEY);
    open(["boss.work_channels"]);
    net.fetch.mockResolvedValue(json({ conversations: [{ scope: "main", conversation: "m-1", channels: [billing] }] }));
    await useChat.getState().loadChannels(KEY);
    expect(useChat.getState().channels[KEY]).toEqual([shown]);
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
