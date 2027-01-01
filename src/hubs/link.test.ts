import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HubAccount } from "../chat/types";
import { FakeSocket } from "../testing/sockets";

const state = vi.hoisted(() => new Map<string, unknown>());
const drained = vi.hoisted(() => [] as { hub: string; agent: string; channel: string }[]);
const notified = vi.hoisted(() => [] as { title: string; body: string }[]);
const spoken = vi.hoisted(() => [] as string[]);
const said = vi.hoisted(() => ({ messages: [] as { id: string; from: string; text: string; mark?: { reacts_to?: string } }[], done: true }));

vi.mock("../restore/boot", () => ({
  deskState: { get: (k: string) => state.get(k), set: (k: string, v: unknown) => void state.set(k, v), remove: (k: string) => void state.delete(k) },
}));
vi.mock("../rooms/engine", () => ({
  drainer: {
    drain: async (hub: HubAccount, agent: string, channel: string) => {
      drained.push({ hub: hub.id, agent, channel });
      return said.done;
    },
    said: (_hub: string, _agent: string, id: string) => said.messages.find((m) => m.id === id),
  },
}));
vi.mock("../alarms/store", async (real) => ({ ...(await real<object>()), raiseLive: (r: { name: string; text: string }) => void notified.push({ title: r.name, body: r.text }) }));
vi.mock("../voice/useVoice", () => ({ announceElsewhere: () => false, readAloud: (_agent: unknown, text: string) => void spoken.push(text), readUpdate: () => undefined }));
const calendarsMoved = vi.hoisted(() => [] as string[]);
vi.mock("../calendars/store", () => ({ calendarsMoved: async (h: HubAccount) => void calendarsMoved.push(h.id) }));
const talksMoved = vi.hoisted(() => [] as string[]);
vi.mock("../talks/store", () => ({ talksMoved: async (h: HubAccount) => void talksMoved.push(h.id) }));
const keysMoved = vi.hoisted(() => [] as string[]);
vi.mock("../talks/keys", () => ({ keysMoved: async (h: HubAccount) => void keysMoved.push(h.id) }));
const floor = vi.hoisted(() => ({ heard: [] as [string, string[]][], unheard: [] as string[], asked: [] as string[][] }));
vi.mock("../floor/store", () => ({
  floorHeard: (hubId: string, features: ReadonlySet<string>) => void floor.heard.push([hubId, [...features]]),
  floorUnheard: (hubId: string) => void floor.unheard.push(hubId),
  ask: (hubIds: readonly string[]) => void floor.asked.push([...hubIds]),
}));

const library = vi.hoisted(() => [] as string[]);
vi.mock("../library/store", () => ({
  readLibrary: (h: HubAccount) => void library.push(`read ${h.id}`),
  libraryGone: (id: string) => void library.push(`gone ${id}`),
}));
vi.mock("../library/feeds", () => ({
  readWatched: (id: string) => void library.push(`feeds ${id}`),
  readMoved: (id: string, what: string) => void library.push(`moved ${what} ${id}`),
  feedsBack: (id: string) => void library.push(`back ${id}`),
  feedsUnreachable: (id: string) => void library.push(`unreachable ${id}`),
  feedsGone: (id: string) => void library.push(`feeds gone ${id}`),
}));

const themed = vi.hoisted(() => [] as string[]);
vi.mock("../theme/handOver", () => ({ themeWanted: (h: HubAccount) => void themed.push(`wanted ${h.id}`), themeUnwanted: () => void themed.push("unwanted") }));

const { HubLink, LINK_PATH } = await import("./link");
const { probeLink } = await import("./probe");
const { CATCH_UP_RETRY_MS, followHubs, sinceOf, SINCE_MARGIN_MS } = await import("./follow");
const { useChat } = await import("../chat/store");
const { useUnread } = await import("../unread/summary");
const { useDraftsMoved } = await import("../rooms/SlackDraft");

const hub: HubAccount = { id: "dw", label: "Driftwerk", url: "https://dw.example.com", local: false, revision: "tok" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const flush = () => new Promise((r) => setTimeout(r, 0));

let conversations: import("./surface").Active[] = [];
const sinces: (string | null)[] = [];

beforeEach(() => {
  vi.stubGlobal("WebSocket", FakeSocket);
  FakeSocket.reset();
  state.clear();
  drained.length = 0;
  notified.length = 0;
  spoken.length = 0;
  sinces.length = 0;
  said.messages = [];
  said.done = true;
  conversations = [];
  floor.heard.length = 0;
  floor.unheard.length = 0;
  floor.asked.length = 0;
  library.length = 0;
  themed.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (u: URL | string) => {
      const url = new URL(u);
      if (url.pathname === "/api/desk/conversations") {
        sinces.push(url.searchParams.get("since"));
        return json({ conversations });
      }
      return json({}, 404);
    }),
  );
  useChat.setState({
    hubs: [hub],
    roster: [{ hubId: "dw", id: "allan", name: "Allan", model: null, provider: null, isDefault: false }],
    activeAgent: null,
    panelAgent: null,
  });
  useUnread.setState({ dms: {}, dmsAt: {} });
});
afterEach(() => {
  followHubs([]);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const events = (over: Partial<import("./link").LinkEvents> = {}): import("./link").LinkEvents => ({
  hello: vi.fn(),
  delivered: vi.fn(),
  changed: vi.fn(),
  closed: vi.fn(),
  unavailable: vi.fn(),
  ...over,
});

const link = async () => {
  followHubs([hub]);
  await vi.waitFor(() => expect(FakeSocket.find("/ws/desk")).toBeDefined());
  await flush();
  return FakeSocket.find("/ws/desk")!;
};

describe("a hub link", () => {
  it("connects to the hub's link, naming no token", () => {
    expect(LINK_PATH).toBe("/ws/desk");
  });

  it("drains everything that changed since Desk last looked when it says hello", async () => {
    state.set("drain.dw.seen", "2026-10-30T10:00:00.000Z");
    conversations = [
      { agent_id: "allan", channel: "desk", updated_at: "2026-10-30T10:01:00Z" },
      { agent_id: "allan", channel: "desk:6f1c", updated_at: "2026-10-30T10:02:00Z" },
    ];
    const s = await link();
    s.receive({ type: "hello", features: ["desk.place", "desk.stream", "desk.deliveries"] });
    await vi.waitFor(() => expect(drained).toHaveLength(2));
    expect(sinces).toEqual([new Date(Date.parse("2026-10-30T10:00:00.000Z") - SINCE_MARGIN_MS).toISOString()]);
    expect(drained.map((d) => d.channel)).toEqual(["desk", "desk:6f1c"]);
    expect(useChat.getState().hubFeatures.dw?.has("desk.deliveries")).toBe(true);
    await vi.waitFor(() => expect(state.get("drain.dw.seen")).not.toBe("2026-10-30T10:00:00.000Z"));
  });

  it("tries a catch-up that left something undrained again, and only then counts it as looked at", async () => {
    state.set("drain.dw.seen", "2026-10-30T10:00:00.000Z");
    conversations = [{ agent_id: "allan", channel: "desk:6f1c", updated_at: "2026-10-30T10:01:00Z" }];
    said.done = false;
    const s = await link();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    s.receive({ type: "hello", features: ["desk.deliveries"] });
    await vi.waitFor(() => expect(drained).toHaveLength(1));
    expect(state.get("drain.dw.seen")).toBe("2026-10-30T10:00:00.000Z");
    said.done = true;
    await vi.advanceTimersByTimeAsync(CATCH_UP_RETRY_MS);
    await vi.waitFor(() => expect(state.get("drain.dw.seen")).not.toBe("2026-10-30T10:00:00.000Z"));
    expect(drained).toHaveLength(2);
    expect(sinces).toHaveLength(2);
  });

  it("drains a delivery's conversation, reads its DM's count from the hub, tells you, and reads a spoken one aloud", async () => {
    said.messages = [{ id: "m1", from: "agent", text: "🔔 Reminder: stand-up\nin five" }];
    const s = await link();
    conversations = [
      {
        agent_id: "allan",
        channel: "desk",
        updated_at: "2026-10-30T10:01:00Z",
        read: { at: "2026-10-30T09:00:00Z", message_id: "m0" },
        unread: { count: 1, for_you: 1, first: "m1", last: { at: "2026-10-30T10:01:00Z", message_id: "m1" }, capped: false },
      },
    ];
    s.receive({
      type: "desk_delivered",
      agent_id: "allan",
      channel: "desk",
      session_id: "s1",
      message_id: "m1",
      kind: "reminder",
      place: { kind: "dm" },
      spoken: true,
    });
    await vi.waitFor(() => expect(notified).toHaveLength(1));
    expect(drained).toEqual([{ hub: "dw", agent: "allan", channel: "desk" }]);
    expect(notified[0]).toEqual({ title: "Allan · Reminder", body: "🔔 Reminder: stand-up" });
    await vi.waitFor(() => expect(useUnread.getState().dms["dw/allan"]).toMatchObject({ count: 1, for_you: 1 }));
    expect(spoken).toEqual(["🔔 Reminder: stand-up\nin five"]);
  });

  it("tells you of nothing a notice says, and counts no unread for a room", async () => {
    const s = await link();
    s.receive({ type: "desk_delivered", agent_id: "allan", channel: "desk:6f1c", session_id: "s1", message_id: "m1", kind: "notice", place: { kind: "room", room: "6f1c", name: "R" } });
    await vi.waitFor(() => expect(drained).toHaveLength(1));
    await flush();
    expect(notified).toEqual([]);
    expect(useUnread.getState().dms).toEqual({});
  });

  it("tells you of no reaction a boss puts on your message, however it was delivered", async () => {
    said.messages = [{ id: "r1", from: "agent", text: "👍", mark: { reacts_to: "u1" } }];
    const s = await link();
    s.receive({ type: "desk_delivered", agent_id: "allan", channel: "desk", session_id: "s1", message_id: "r1", kind: "reminder", place: { kind: "dm" } });
    await vi.waitFor(() => expect(drained).toHaveLength(1));
    await flush();
    expect(notified).toEqual([]);
  });

  it("is given up on a hub too old to have one, until it is paired again", async () => {
    const unavailable = vi.fn();
    vi.stubGlobal("fetch", vi.fn(async () => new Response("not found", { status: 404 })));
    new HubLink(hub, events({ unavailable }), probeLink);
    const s = FakeSocket.find("/ws/desk")!;
    s.drop();
    await vi.waitFor(() => expect(unavailable).toHaveBeenCalledWith("legacy"));
  });

  it("is given up when the hub takes this computer for nobody", async () => {
    const unavailable = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (u: URL | string) => (new URL(u).pathname === "/api/me" ? new Response("", { status: 401 }) : new Response("", { status: 400 }))),
    );
    new HubLink(hub, events({ unavailable }), probeLink);
    FakeSocket.find("/ws/desk")!.drop();
    await vi.waitFor(() => expect(unavailable).toHaveBeenCalledWith("unlinked"));
  });

  it("reconnects after a link that was open drops", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval"] });
    const unavailable = vi.fn();
    new HubLink(hub, events({ unavailable }), probeLink);
    await Promise.resolve();
    FakeSocket.find("/ws/desk")!.drop();
    await Promise.resolve();
    vi.advanceTimersByTime(1_000);
    expect(FakeSocket.opened.filter((s) => s.url.includes("/ws/desk"))).toHaveLength(2);
    expect(unavailable).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("reads the hub's floor on its hello and on each signal, and stops counting on it once the link drops", async () => {
    const s = await link();
    s.receive({ type: "hello", features: ["desk.deliveries", "desk.floor", "desk.usage"] });
    expect(floor.heard).toEqual([["dw", ["desk.deliveries", "desk.floor", "desk.usage"]]]);
    library.length = 0;
    s.receive({ type: "floor_changed" });
    s.receive({ type: "usage_changed" });
    s.receive({ type: "pipelines_changed" });
    s.receive({ type: "drafts_changed" });
    s.receive({ type: "appearance_changed" });
    s.receive({ type: "something_else" });
    s.receive({ type: "toString" });
    expect(floor.asked).toEqual([["dw"], ["dw"]]);
    expect(library).toEqual(["moved floor dw", "moved usage dw", "moved pipelines dw"]);
    expect(useDraftsMoved.getState().moved.dw).toBe(1);
    s.drop();
    expect(floor.unheard).toEqual(["dw"]);
  });

  it("says which change a signal is, and that a link once open dropped", async () => {
    const changed = vi.fn();
    const closed = vi.fn();
    new HubLink(hub, events({ changed, closed }), probeLink);
    const s = FakeSocket.find("/ws/desk")!;
    await Promise.resolve();
    s.receive({ type: "usage_changed" });
    s.receive({ type: "floor_changed" });
    s.receive({ type: "channels_changed", agent_id: "allan", channel: "desk:thread:row-1" });
    s.receive({ type: "library_changed" });
    s.receive({ type: "pipelines_changed" });
    s.receive({ type: "drafts_changed" });
    s.receive({ type: "appearance_changed" });
    expect(changed.mock.calls).toEqual([
      ["usage", null],
      ["floor", null],
      ["channels", { agentId: "allan", channel: "desk:thread:row-1" }],
      ["library", null],
      ["pipelines", null],
      ["drafts", null],
      ["appearance", null],
    ]);
    s.drop();
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it("stops counting on a hub's link when the hub is no longer followed", async () => {
    await link();
    followHubs([]);
    expect(floor.unheard).toEqual(["dw"]);
  });

  it("hands Desk's theme to the hub on this computer alone, when it keeps one, for as long as its link is open", async () => {
    const hello = { type: "hello", features: ["desk.appearance"] };
    const remote = await link();
    remote.receive(hello);
    remote.drop();
    followHubs([]);
    expect(themed).toEqual([]);

    FakeSocket.reset();
    const here: HubAccount = { ...hub, id: "local", local: true };
    followHubs([here]);
    await vi.waitFor(() => expect(FakeSocket.find("/ws/desk")).toBeDefined());
    const s = FakeSocket.find("/ws/desk")!;
    s.receive({ type: "hello", features: ["desk.floor"] });
    expect(themed).toEqual([]);
    s.receive(hello);
    s.drop();
    expect(themed).toEqual(["wanted local", "unwanted"]);

    themed.length = 0;
    followHubs([{ ...here, revision: "another" }]);
    expect(themed).toEqual(["unwanted"]);
  });

  it("has the key kept for a hub looked at each time its link opens", async () => {
    keysMoved.length = 0;
    const s = await link();
    expect(keysMoved).toEqual([]);
    s.receive({ type: "hello", features: [] });
    expect(keysMoved).toEqual(["dw"]);
  });

  it("looks back a little before when it last looked", () => {
    expect(sinceOf(undefined)).toBeNull();
    expect(sinceOf("2026-10-30T10:05:00.000Z")).toBe("2026-10-30T10:00:00.000Z");
  });
});

describe("read points across Desks", () => {
  it("reads a DM's count again when another Desk of yours read it", async () => {
    const s = await link();
    s.receive({ type: "hello", features: ["desk.reads"] });
    await vi.waitFor(() => expect(sinces).toHaveLength(1));
    s.receive({ type: "read_changed", agent_id: "allan", channel: "desk" });
    await vi.waitFor(() => expect(sinces).toHaveLength(2));
    expect(floor.asked).toEqual([]);
  });
});

describe("a boss's work channels across Desks", () => {
  const GROUP = "dw/allan#boss:g-1:team";
  const kept = () => {
    const loadChannels = vi.fn(async () => undefined);
    const loadThreads = vi.fn(async () => undefined);
    const refreshHistory = vi.fn(async () => undefined);
    useChat.setState({ loadChannels, loadThreads, refreshHistory, channels: { "dw/allan": [], [GROUP]: [], "dw/bea": [], "other/allan": [] }, histories: {} });
    return { loadChannels, loadThreads, refreshHistory };
  };

  it("reads a boss's channels and the thread again when one begins a turn of its own, in its DM and its groups' conversations", async () => {
    const s = await link();
    const { loadChannels, loadThreads, refreshHistory } = kept();
    useChat.setState({ histories: { [`${GROUP}#row-1`]: { state: "ready", messages: [], more: false, earlier: "idle", loadedAt: null } } });
    s.receive({ type: "channels_changed", agent_id: "allan", channel: "desk:thread:row-1" });
    expect(loadThreads.mock.calls).toEqual([["dw/allan"]]);
    expect(loadChannels.mock.calls).toEqual([[GROUP]]);
    expect(refreshHistory.mock.calls).toEqual([[`${GROUP}#row-1`]]);
    s.receive({ type: "channels_changed", agent_id: "allan", channel: "desk" });
    expect(loadChannels.mock.calls).toEqual([[GROUP], ["dw/allan"], [GROUP]]);
    s.receive({ type: "channels_changed", agent_id: "nobody", channel: "desk:thread:row-1" });
    expect(loadThreads).toHaveBeenCalledTimes(1);
    expect(loadChannels).toHaveBeenCalledTimes(3);
    expect(floor.asked).toEqual([]);
  });

  it("reads a boss's channels again when another Desk read one of its threads, and the DM's counts only when it read the DM", async () => {
    const s = await link();
    const { loadChannels } = kept();
    s.receive({ type: "read_changed", agent_id: "allan", channel: "desk:thread:row-1" });
    expect(loadChannels.mock.calls).toEqual([["dw/allan"], [GROUP]]);
    s.receive({ type: "read_changed", agent_id: "allan", channel: "desk" });
    await vi.waitFor(() => expect(sinces).toHaveLength(1));
    expect(loadChannels).toHaveBeenCalledTimes(2);
  });

  it("reads every boss's channels on the hub again on each hello from a hub that pushes their turns, for what it missed", async () => {
    const s = await link();
    const { loadChannels } = kept();
    s.receive({ type: "hello", features: [] });
    expect(loadChannels).not.toHaveBeenCalled();
    s.receive({ type: "hello", features: ["desk.channels"] });
    expect(loadChannels.mock.calls).toEqual([["dw/allan"], [GROUP], ["dw/bea"]]);
  });
});

describe("notifications across Desks", () => {
  it("reads yours again when a hub says they moved, and not the floor", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { useNotices } = await import("../notices/sync");
    const s = await link();
    s.receive({ type: "hello", features: ["desk.notices"] });
    await vi.waitFor(() => expect(useNotices.getState().moved).toBe(1));
    s.receive({ type: "notices_changed" });
    await vi.waitFor(() => expect(useNotices.getState().moved).toBe(2));
    expect(floor.asked).toEqual([]);
  });
});

describe("the Library across Desks", () => {
  it("reads the Library and the feeds on screen on hello and on each signal, not the floor, and marks the feeds unreachable while the link is down", async () => {
    const s = await link();
    s.receive({ type: "hello", features: [] });
    expect(library).toEqual([]);
    s.receive({ type: "hello", features: ["desk.library"] });
    expect(library).toEqual(["read dw", "back dw"]);
    s.receive({ type: "library_changed" });
    expect(library.slice(2)).toEqual(["read dw", "feeds dw"]);
    expect(floor.asked).toEqual([]);
    s.drop();
    expect(library.at(-1)).toBe("unreachable dw");
  });

  it("forgets a hub's Library and feeds once the hub is no longer followed", async () => {
    await link();
    followHubs([]);
    expect(library).toEqual(["gone dw", "feeds gone dw"]);
  });
});

describe("calendars", () => {
  it("are read when a hub that keeps them links, and again when it says they changed, never the floor", async () => {
    const s = await link();
    s.receive({ type: "hello", features: [] });
    expect(calendarsMoved).toEqual([]);
    s.receive({ type: "hello", features: ["desk.calendars"] });
    library.length = 0;
    s.receive({ type: "calendars_changed" });
    expect(calendarsMoved).toEqual(["dw", "dw"]);
    expect(library).toEqual(["moved calendars dw"]);
    expect(floor.asked).toEqual([]);
  });
});

describe("talks between agents", () => {
  it("are read when a hub that keeps them links, and again when it says they changed, never the floor", async () => {
    const s = await link();
    s.receive({ type: "hello", features: [] });
    expect(talksMoved).toEqual([]);
    s.receive({ type: "hello", features: ["desk.talks"] });
    s.receive({ type: "talks_changed" });
    expect(talksMoved).toEqual(["dw", "dw"]);
    expect(floor.asked).toEqual([]);
  });
});
