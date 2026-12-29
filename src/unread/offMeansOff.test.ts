import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HubMessage } from "../chat/history";
import { DESK_DM, threadChannel, type DeliveryKind, type HubAccount } from "../chat/types";
import type { Session } from "../hub/types";
import type { NoticePrefs } from "../notices/api";

// Off means off (DW-1303): with an agent's "Let X notify me" off, nothing of
// that agent's pops up or sounds by any path. Everything here is the real
// thing but the hub, which answers as its routes do, and the voice.

const state = vi.hoisted(() => new Map<string, unknown>());
vi.mock("../restore/boot", () => ({
  deskState: {
    get: (k: string) => state.get(k),
    set: (k: string, v: unknown) => void state.set(k, v),
    remove: (k: string) => void state.delete(k),
    subscribe: () => () => undefined,
  },
}));
const voice = vi.hoisted(() => ({ readAloud: vi.fn(), readUpdate: vi.fn(), bossTold: vi.fn(() => false), quickTold: vi.fn(() => false), announceElsewhere: vi.fn(() => false) }));
vi.mock("../voice/useVoice", () => voice);
const hub = vi.hoisted(() => ({ prefs: {} as Record<string, unknown>, states: {} as Record<string, string>, refuse: false, puts: [] as unknown[], items: [] as unknown[] }));
vi.mock("../hub/client", async (original) => ({
  ...(await original<typeof import("../hub/client")>()),
  hubCall: vi.fn(async (_hub: unknown, method: string, path: string, body?: { ids?: string[] }) => {
    const agent = /agents\/([^/]+)\/notice-prefs/.exec(path)?.[1];
    if (agent) {
      if (method === "PUT") {
        if (hub.refuse) throw new Error("The hub couldn’t keep that.");
        hub.puts.push(body);
        hub.prefs[agent] = body;
      }
      return { prefs: hub.prefs[agent] ?? DEFAULTS };
    }
    if (path === "/api/desk/notices/state") return { notices: body!.ids!.map((id) => ({ id, state: hub.states[id] ?? "unseen" })) };
    if (path === "/api/desk/needs-you") return { items: hub.items };
    return { notices: [], unseen: 0 };
  }),
}));

const { useDesk } = await import("../hub/store");
const { useChat } = await import("../chat/store");
const { useSettings } = await import("../settings/store");
const { alarmsFrom, LIVE_MS, resetAlarms, restoreAlarms, RINGING_KEY, sayAway, useAlarms } = await import("../alarms/store");
const { partsOf } = await import("../alarms/alarm");
const { drainer } = await import("../rooms/engine");
const { handled } = await import("../hubs/follow");
const { noticesMoved, resetNotices } = await import("../notices/sync");
const { noticesFrom, resetSent } = await import("./notices");
const { resetWrote, wroteTo, WROTE_MS } = await import("./wrote");
const { useCharges } = await import("../crew/chargeStore");
const { useNeedsYou } = await import("../needs/store");
const { levelOf, resetLevels, setLevel } = await import("./prefs");
const { mutesKnown, resetMutes, setAgentLevel, turnedOn } = await import("../notices/mutes");

const DEFAULTS: NoticePrefs = { muted: false, slack_copy: false, voice_copy: true, quiet: null, quiet_important_through: false, per_hour: 10, important_per_hour: 3, time_zone: null };
const local = { id: "local", label: "This Mac", url: "http://local", local: true, revision: "t" } as HubAccount;
const settled = () => act(async () => new Promise((r) => setTimeout(r, 0)));
const parts = () => useAlarms.getState().ringing.flatMap(partsOf);

/** Agent `agent` delivers `said` into your conversation with it, as its
 *  hub's link says it does. */
const says = async (agent: string, id: string, kind: DeliveryKind, mark: Partial<NonNullable<HubMessage["mark"]>> = {}, channel = DESK_DM, spoken = false) => {
  const said: HubMessage = { id, from: "assistant", text: `${agent} says ${id}`, at: new Date().toISOString(), mark: { delivery: kind, told: true, ...mark } };
  vi.spyOn(drainer, "drain").mockImplementation(async (h, a) => (alarmsFrom(h.id, a, [said]), true));
  vi.spyOn(drainer, "said").mockReturnValue(said);
  await handled(local, { agentId: agent, channel, sessionId: "s", messageId: id, kind, place: { kind: "dm" }, spoken });
  await settled();
};
const notification = (id: string) => ({ notification: { id, title: `Notice ${id}` } });

const mute = (agent: string) => {
  hub.prefs[agent] = { ...DEFAULTS, muted: true };
};

beforeEach(() => {
  state.clear();
  Object.assign(hub, { prefs: {}, states: {}, refuse: false, puts: [], items: [] });
  resetAlarms();
  resetNotices();
  resetSent();
  resetLevels();
  resetWrote();
  useNeedsYou.setState({ items: {} });
  resetMutes();
  Object.values(voice).forEach((f) => f.mockClear());
  vi.spyOn(document, "hasFocus").mockReturnValue(false);
  useSettings.setState({ agentAlarms: {}, agentNotices: {} });
  useDesk.setState({ detached: false, error: null, sessions: {}, rooms: { r1: { id: "r1", name: "Ops" } } as never });
  useChat.setState({
    hubs: [local],
    roster: ["desk", "scout"].map((id) => ({ hubId: "local", id, name: id === "desk" ? "Desk" : "Scout", model: null, provider: null, isDefault: false })),
    hubFeatures: { local: new Set(["desk.notices", "desk.needs_you"]) },
  });
});

afterEach(() => vi.restoreAllMocks());

describe("with “Let Desk notify me” off", () => {
  beforeEach(async () => {
    mute("desk");
    await mutesKnown([{ hubId: "local", agentId: "desk" }]);
  });

  it("nothing it says pops up or is heard: its messages, its threads' and helpers', its cards and its roundups", async () => {
    await says("desk", "told", "update");
    await says("desk", "helper", "update", {}, threadChannel("p1"));
    await says("desk", "card", "question", { told: false });
    await says("desk", "carded", "question", { ...notification("n1") });
    await says("desk", "roundup", "update", { said: "roundup" } as never);
    await says("desk", "quick", "quick_reply", { notify: true });
    await says("desk", "heard", "update", {}, DESK_DM, true);
    expect(useAlarms.getState().ringing).toEqual([]);
    expect([voice.readAloud, voice.readUpdate, voice.announceElsewhere].map((f) => f.mock.calls.length)).toEqual([0, 0, 0]);
  });

  it("still answers what you said to it aloud, and another agent's messages still pop up", async () => {
    voice.bossTold.mockReturnValueOnce(true);
    await says("desk", "answer", "update", {}, DESK_DM, true);
    expect(voice.bossTold).toHaveBeenCalled();
    await says("scout", "m2", "update");
    expect(parts().map((r) => r.agent)).toEqual(["Scout"]);
  });

  it("nothing it says in a room pops up", async () => {
    const delivered = (author: string, id: string) =>
      noticesFrom({ type: "roomMessage", message: { id, roomId: "r1", author, delivery: "monitor", content: "Built", createdAt: new Date().toISOString() } } as never);
    delivered("local/desk", "a");
    delivered("local/scout", "b");
    await settled();
    expect(parts().map((r) => r.agent)).toEqual(["Scout"]);
  });

  it("nothing of it that is caught up on after sleep pops up, one at a time or together", async () => {
    const at = (ago: number) => new Date(Date.now() - ago).toISOString();
    const message = (id: string, ago: number): HubMessage => ({ id, from: "assistant", text: id, at: at(ago), mark: { delivery: "notification", notification: { id, title: id, importance: "important" } } });
    alarmsFrom("local", "desk", [message("recent", 1_000), message("missed", LIVE_MS + 60_000)]);
    await sayAway();
    await settled();
    expect(useAlarms.getState().ringing).toEqual([]);
  });

  it("nothing it left on screen comes back when Desk starts", async () => {
    alarmsFrom("local", "scout", [{ id: "x", from: "assistant", text: "x", at: new Date().toISOString(), mark: { delivery: "notification", notification: { id: "x", title: "x" } } }]);
    await settled();
    const kept = useAlarms.getState().ringing[0]!;
    state.set(RINGING_KEY, [{ ...kept, id: "local/desk/x", agentKey: "local/desk", notice: { ...kept.notice, agentId: "desk" } }]);
    useAlarms.setState({ ringing: [] });
    restoreAlarms()();
    expect(useAlarms.getState().ringing).toEqual([]);
  });

  it("a job's result doesn't ring, and a reminder you set still does, once", async () => {
    await says("desk", "job", "job", { told: false, alarm: { name: "Nightly" } });
    expect(useAlarms.getState().ringing).toEqual([]);
    await says("desk", "remind", "reminder", { told: false, alarm: { name: "Stretch" } });
    expect(useAlarms.getState().ringing.map((r) => r.kind)).toEqual(["reminder"]);
  });

  it("the sidebar's Notifications choice says Off", () => {
    expect(levelOf({ kind: "dm", hub: "local", agent: "desk" })).toBe("off");
    expect(levelOf({ kind: "dm", hub: "local", agent: "scout" })).toBe("mine");
  });
});

describe("turning it off while something of it shows", () => {
  it("takes that down, and leaves another agent's", async () => {
    const stop = restoreAlarms();
    await says("desk", "m1", "update");
    await says("scout", "m2", "update");
    expect(parts().map((r) => r.agent).sort()).toEqual(["Desk", "Scout"]);
    mute("desk");
    noticesMoved(local);
    await vi.waitFor(() => expect(parts().map((r) => r.agent)).toEqual(["Scout"]), 3_000);
    stop();
  });
});

describe("the first message after Desk starts", () => {
  it("waits to hear from the hub that the agent is off, before anything pops up", async () => {
    mute("desk");
    await says("desk", "first", "update");
    expect(useAlarms.getState().ringing).toEqual([]);
  });
});

describe("one thing, one pop-up", () => {
  it("rings a reminder without a second pop-up for its message, and none with its reminders off", async () => {
    await says("desk", "r1", "reminder", { told: false, alarm: { name: "Stretch" } });
    expect(parts().map((r) => r.kind)).toEqual(["reminder"]);
    resetAlarms();
    useSettings.setState({ agentAlarms: { "local/desk": { ring: false } } });
    await says("desk", "r2", "reminder", { told: false, alarm: { name: "Stretch" } });
    expect(useAlarms.getState().ringing).toEqual([]);
  });

  it("pops up a card that carries its own notification once", async () => {
    await says("desk", "c1", "question", { told: false, ...notification("n1") });
    expect(parts().map((r) => r.kind)).toEqual(["notification"]);
  });

  it("pops up no message of an agent whose “Pop up in Desk” is off", async () => {
    useSettings.setState({ agentNotices: { "local/desk": { ring: false } } });
    await says("desk", "m1", "update");
    expect(useAlarms.getState().ringing).toEqual([]);
  });

  it("joins everything that comes while a pop-up shows, however much later, in that one", async () => {
    vi.useFakeTimers({ now: Date.now(), toFake: ["Date"] });
    try {
      for (let i = 0; i < 6; i++) {
        await says(i % 2 ? "desk" : "scout", `m${i}`, "update");
        vi.setSystemTime(Date.now() + 60_000);
      }
    } finally {
      vi.useRealTimers();
    }
    expect(useAlarms.getState().ringing).toHaveLength(1);
    expect(parts()).toHaveLength(6);
    expect(useAlarms.getState().ringing[0]!.name).toBe("6 new for you");
  });
});

describe("the sidebar's Notifications choice and the settings' switch", () => {
  const desk = { kind: "dm" as const, hub: "local", agent: "desk" };

  it("are one: Off mutes the agent on its hub, leaving its other settings, and All lets it notify you again", async () => {
    hub.prefs.desk = { ...DEFAULTS, per_hour: 4 };
    await setAgentLevel("local", "desk", "off");
    expect(hub.prefs.desk).toEqual({ ...DEFAULTS, per_hour: 4, muted: true, time_zone: expect.any(String) });
    await says("desk", "m1", "update");
    expect(useAlarms.getState().ringing).toEqual([]);
    await setAgentLevel("local", "desk", "all");
    expect(hub.prefs.desk).toEqual({ ...DEFAULTS, per_hour: 4, time_zone: expect.any(String) });
    expect(levelOf(desk)).toBe("all");
    await says("desk", "m2", "update");
    expect(parts()).toHaveLength(1);
  });

  it("stays off here, and says so, when the hub can't be told", async () => {
    hub.refuse = true;
    await setAgentLevel("local", "desk", "off");
    expect(useDesk.getState().error).toBeTruthy();
    expect(levelOf(desk)).toBe("off");
    await says("desk", "m1", "update");
    expect(useAlarms.getState().ringing).toEqual([]);
    turnedOn("local/desk");
    expect(levelOf(desk)).toBe("mine");
  });

  it("follow a mute set on another computer", async () => {
    noticesMoved(local);
    await settled();
    expect(levelOf(desk)).toBe("mine");
    mute("desk");
    noticesMoved(local);
    await vi.waitFor(() => expect(levelOf(desk)).toBe("off"), 3_000);
  });
});

describe("a session", () => {
  const s = (id: string, state: string, more: Partial<Session> = {}) =>
    ({ id, name: id, state, updatedAt: state, origin: "desk", pending: null, lastPrompt: null, machine: "local", ...more }) as unknown as Session;
  const start = (...sessions: Session[]) => {
    useDesk.setState({ sessions: Object.fromEntries(sessions.map((x) => [x.id, x])) });
    noticesFrom({ type: "snapshot", sessions, restore: [], rooms: [] } as never);
  };
  const waits = (id: string, more: Partial<Session> = {}) => noticesFrom({ type: "session", session: s(id, "blocked", more) } as never);
  const about = () => parts().map((r) => (r.place?.kind === "session" ? r.place.session : r.notice?.id));

  it("that is off pops up nothing, while another still does", async () => {
    start(s("s1", "working"), s("s2", "working"));
    setLevel({ kind: "session", session: "s1" }, "off");
    waits("s1");
    waits("s2");
    await settled();
    expect(about()).toEqual(["s2"]);
  });

  it("that is off isn't popped up by the agent that runs it either, as an item of Needs you", async () => {
    start(s("s1", "working"), s("s2", "working"));
    setLevel({ kind: "session", session: "s1" }, "off");
    hub.items = [
      { id: "i1", state: "open", session: "s1" },
      { id: "i2", state: "open", session: "s2" },
    ];
    await says("desk", "a", "notification", { notification: { id: "n1", title: "s1 needs you", needs: "i1" } });
    await says("desk", "b", "notification", { notification: { id: "n2", title: "s2 needs you", needs: "i2" } });
    await settled();
    expect(about()).toEqual(["n2"]);
  });

  it("a boss that is off drives pops up nothing, and one you drive still does", async () => {
    const charge = (session: string, wheel: string, boss = "desk") => ({ session, boss, group: null, wheel });
    useCharges.setState({ bySession: { s1: charge("s1", "boss"), s2: charge("s2", "person"), s3: charge("s3", "boss", "home/desk") } as never });
    const stop = restoreAlarms();
    start(s("s1", "working"), s("s2", "working"), s("s3", "working"));
    waits("s1");
    waits("s2");
    await vi.waitFor(() => expect(about().sort()).toEqual(["s1", "s2"]));
    await setAgentLevel("local", "desk", "off");
    expect(about()).toEqual(["s2"]);
    // The CLI's own dialog, which its boss's settings never hold.
    waits("s3", { pending: { id: "p", tool: "Trust", kind: "trust" } } as never);
    await settled();
    expect(about()).toEqual(["s2"]);
    useCharges.setState({ bySession: {} });
    stop();
  });

  it("you wrote to in the last few minutes pops up nothing, and does again after", async () => {
    start(s("s1", "working"), s("s2", "working"));
    wroteTo("s1");
    waits("s1");
    await settled();
    expect(about()).toEqual([]);
    wroteTo("s2", Date.now() - WROTE_MS);
    waits("s2");
    await settled();
    expect(about()).toEqual(["s2"]);
  });

  it("you gave a prompt to in a terminal outside Desk pops up nothing", async () => {
    start(s("s1", "idle", { origin: "external", lastPrompt: "one" }), s("s2", "idle", { origin: "external", lastPrompt: "one" }));
    noticesFrom({ type: "session", session: s("s1", "working", { origin: "external", lastPrompt: "two" }) } as never);
    waits("s1", { origin: "external", lastPrompt: "two" });
    waits("s2", { origin: "external", lastPrompt: "one" });
    await settled();
    expect(about()).toEqual(["s2"]);
  });

  it("muted on its hub pops up nothing until the mute runs out, and takes down what is up", async () => {
    const stop = restoreAlarms();
    const until = new Date(Date.now() + 3_600_000).toISOString();
    start(s("s1", "working", { muted: { until, by: "session" } }), s("s2", "working", { muted: { by: "project" } }), s("s3", "working"), s("s4", "working"));
    ["s1", "s2", "s3"].forEach((id) => waits(id));
    waits("s4");
    await settled();
    expect(about().sort()).toEqual(["s3", "s4"]);
    useDesk.setState((d) => ({ sessions: { ...d.sessions, s3: { ...d.sessions.s3!, muted: { until, by: "session" } } } }));
    expect(about()).toEqual(["s4"]);
    useDesk.setState((d) => ({ sessions: { ...d.sessions, s1: { ...d.sessions.s1!, muted: { until: new Date(Date.now() - 1).toISOString(), by: "session" } } } }));
    noticesFrom({ type: "session", session: s("s1", "working") } as never);
    waits("s1", { updatedAt: "later" });
    await settled();
    expect(about().sort()).toEqual(["s1", "s4"]);
    stop();
  });

  it("asked something while muted: once the mute is over it is in the chat, not popped up or said", async () => {
    await says("desk", "late", "question", { told: undefined, notify: false, said: "muted" });
    await says("desk", "night", "question", { told: undefined, notify: false, said: "needs_you" });
    expect(parts()).toEqual([]);
    expect(voice.readUpdate.mock.calls.map((c) => (c as unknown as [unknown, unknown, unknown, HubMessage])[3].id)).toEqual(["night"]);
  });

  it("popped up already is taken down as you turn it off, or write to it", async () => {
    const stop = restoreAlarms();
    start(s("s1", "working"), s("s2", "working"), s("s3", "working"));
    ["s1", "s2", "s3"].forEach((id) => waits(id));
    await settled();
    expect(about().sort()).toEqual(["s1", "s2", "s3"]);
    setLevel({ kind: "session", session: "s1" }, "off");
    wroteTo("s2");
    expect(about()).toEqual(["s3"]);
    stop();
  });
});
