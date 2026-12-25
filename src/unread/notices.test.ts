import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Notice } from "./notices";

const state = vi.hoisted(() => new Map<string, unknown>());
vi.mock("../restore/boot", () => ({
  deskState: { get: (k: string) => state.get(k), set: (k: string, v: unknown) => void state.set(k, v), remove: (k: string) => void state.delete(k) },
}));
const sent = vi.hoisted(() => [] as unknown[]);
const conversationAt = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async (cmd: string) => (cmd === "boss_conversation" ? conversationAt.current : null)) }));
vi.mock("../alarms/store", async (real) => ({ ...(await real<object>()), raiseLive: (r: { name: string; text: string }) => void sent.push({ title: r.name, body: r.text }) }));

const { useDesk } = await import("../hub/store");
const { useReads } = await import("./reads");
const { interrupts, notifyPlace, resetSent } = await import("./notices");
const { setLevel } = await import("./prefs");
const { useChat } = await import("../chat/store");
const { useCharges } = await import("../crew/chargeStore");
const { useBossUpdatesOf } = await import("../rooms/bossState");

const room = { kind: "room", room: "r1" } as const;
const n = (over: Partial<Notice> = {}): Notice => ({ place: room, urgency: "forYou", id: "x", from: "Ada", title: "t", body: "b", ...over });

beforeEach(() => {
  state.clear();
  sent.length = 0;
  resetSent();
  useDesk.setState({ detached: false });
  useReads.setState({ local: {}, dms: {}, loaded: true });
});

describe("what interrupts you", () => {
  it("follows the level, row by row", () => {
    const rows: [string, Notice, boolean, boolean, boolean][] = [
      ["a prompt waits on you", n({ urgency: "needs" }), true, true, false],
      ["an approval delivery", n({ urgency: "forYou" }), true, true, false],
      ["an answer failed", n({ urgency: "needs" }), true, true, false],
      ["an answer to you after a minute", n({ urgency: "forYou", quick: false }), true, true, false],
      ["a quick answer to you", n({ urgency: "forYou", quick: true }), false, true, false],
      ["another answer or a hand-off", n({ urgency: "new" }), false, true, false],
      ["a reminder", n({ urgency: "forYou" }), true, true, false],
      ["a job's, workflow's or check-in's delivery", n({ urgency: "forYou", quiet: true }), false, true, false],
    ];
    for (const [what, notice, mine, all, off] of rows) {
      expect([what, interrupts(notice, "mine"), interrupts(notice, "all"), interrupts(notice, "off")]).toEqual([what, mine, all, off]);
    }
  });
});

describe("a monitor's delivery", () => {
  it("is told as a Monitor message for you, interrupting at Only things for me as a reminder does", async () => {
    const { noticesFrom } = await import("./notices");
    useDesk.setState({ rooms: { r1: { id: "r1", name: "Ops" } } as never });
    noticesFrom({
      type: "roomMessage",
      message: { id: "m1", roomId: "r1", author: "local/scout", delivery: "monitor", content: "Invoice from Acme: #42", createdAt: "2026-11-19T09:00:00Z" },
    } as never);
    // Sent at the default level, Only things for me: for you, not quiet.
    expect(sent).toEqual([{ title: "scout · Monitor · Ops", body: "Invoice from Acme: #42" }]);
  });
});

describe("sending a notification", () => {
  it("sends each once, at the place's level, and none from a detached window", () => {
    notifyPlace(n({ id: "a" }));
    notifyPlace(n({ id: "a" }));
    setLevel(room, "off");
    notifyPlace(n({ id: "b" }));
    setLevel({ kind: "thread", room: "r1", thread: "t1" }, "all");
    notifyPlace(n({ id: "c", place: { kind: "thread", room: "r1", thread: "t1" }, urgency: "new" }));
    useDesk.setState({ detached: true });
    notifyPlace(n({ id: "d", urgency: "needs" }));
    expect(sent).toHaveLength(2);
  });

  it("sends none for what another Desk of yours read first", () => {
    useReads.setState({ local: { "room:r1": { at: "2026-10-30T10:00:00Z", message: "m9" } }, dms: {}, loaded: true });
    notifyPlace(n({ id: "e", at: "2026-10-30T09:59:00Z" }));
    notifyPlace(n({ id: "f", at: "2026-10-30T10:01:00Z" }));
    expect(sent).toHaveLength(1);
  });
});

describe("sessions", () => {
  it("tell you when one starts needing you, not again for the same state", async () => {
    const { noticesFrom } = await import("./notices");
    const s = (state: string, updatedAt: string) => ({ id: "s1", name: "acme-web", state, live: true, updatedAt, pending: null }) as never;
    noticesFrom({ type: "snapshot", sessions: [s("working", "1")], restore: [], rooms: [] });
    noticesFrom({ type: "session", session: s("blocked", "2") });
    noticesFrom({ type: "session", session: s("blocked", "3") });
    expect(sent).toEqual([{ title: "acme-web needs you", body: "Waiting for an answer" }]);
  });

  it("take down what popped up of one once it no longer waits on you, or is gone", async () => {
    const { noticesFrom } = await import("./notices");
    const { raise, resetAlarms, useAlarms } = await import("../alarms/store");
    const { headsUp } = await import("../alarms/alarm");
    resetAlarms();
    const s = (id: string, state: string, updatedAt: string) => ({ id, name: id, state, live: true, updatedAt, pending: null }) as never;
    const up = (session: string) => headsUp({ id: session, place: { kind: "session", session }, asks: true, from: session, title: `${session} needs you`, body: "" }, 0);
    const shown = () => useAlarms.getState().ringing.map((r) => r.id);
    noticesFrom({ type: "snapshot", sessions: [s("s1", "blocked", "1"), s("s2", "blocked", "1"), s("s3", "blocked", "1")], restore: [], rooms: [] });
    ["s1", "s2", "s3"].forEach((id) => raise(up(id)));
    noticesFrom({ type: "session", session: s("s1", "working", "2") });
    expect(shown()).toEqual(["heads-up:s3", "heads-up:s2"]);
    noticesFrom({ type: "removed", id: "s2" });
    expect(shown()).toEqual(["heads-up:s3"]);
    noticesFrom({ type: "snapshot", sessions: [s("s3", "idle", "3")], restore: [], rooms: [] });
    expect(shown()).toEqual([]);
  });
});

describe("a session a boss runs", () => {
  const charge = (wheel: "boss" | "person", boss = "desk", group: string | null = null) =>
    useCharges.setState({ bySession: { s2: { session: "s2", boss, group, bossName: "Desk", how: "handed", wheel, wheelSince: null, since: "1", releasedAt: null } as never } });
  const s = (state: string, updatedAt: string) =>
    ({
      id: "s2",
      name: "acme-api",
      state,
      live: true,
      updatedAt,
      pending: null,
      lastReply: "Merged.",
      waitsOnYou: state === "done" ? undefined : "Desk left this to you.",
    }) as never;
  let answer: () => Response;
  const asked = vi.fn();

  beforeEach(() => {
    asked.mockClear();
    conversationAt.current = null;
    useBossUpdatesOf.setState({}, true);
    charge("boss");
    useChat.setState({
      hubs: [
        { id: "local", label: "This Mac", url: "https://local.test", local: true, revision: "t" },
        { id: "dw", label: "Driftwerk", url: "https://dw.test", local: false, revision: "t" },
      ],
      roster: [{ hubId: "local", id: "desk", name: "Desk", model: null, provider: null, isDefault: false }],
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: URL | string) => {
        const url = new URL(String(input));
        asked(`${url.host}${url.pathname}${url.search}`);
        return answer();
      }),
    );
  });

  const settings = (settings: Record<string, unknown>) => () =>
    Response.json({ settings, preset: null, options: ["needs_you_off"], nextRoundup: null, held: { roundup: 0, kept: 0, needsYou: 0 }, quietNow: false, store: "config" });

  /** Session s2 going from working to `state`, as news of its own. */
  const becomes = async (state: string, updatedAt: string) => {
    const { noticesFrom } = await import("./notices");
    noticesFrom({ type: "snapshot", sessions: [s("working", updatedAt)], restore: [], rooms: [] });
    noticesFrom({ type: "session", session: s(state, `${updatedAt}b`) });
  };
  /** Settled: every read asked for is answered and acted on. */
  const settled = async () => {
    await vi.waitFor(() => expect(asked).toHaveBeenCalled());
    await new Promise((go) => setTimeout(go, 0));
  };

  it("tells you it needs you only as that boss's settings say: never when they're Off or in the roundup", async () => {
    for (const route of ["ask", "roundup"]) {
      answer = settings({ needs_you: route });
      await becomes("blocked", route);
      await settled();
      asked.mockClear();
    }
    // From a machine's engine, this computer's boss is its home's.
    charge("boss", "home/desk");
    answer = settings({ needs_you: "ask" });
    await becomes("blocked", "home");
    await vi.waitFor(() => expect(asked).toHaveBeenCalledWith("local.test/api/desk/boss/desk/updates"));
    await settled();
    expect(sent).toEqual([]);
    answer = settings({ needs_you: "right_away" });
    await becomes("blocked", "now");
    await vi.waitFor(() => expect(sent).toEqual([{ title: "acme-api needs you", body: "Waiting for an answer" }]));
  });

  it("tells you at once that it waits for you to trust its folder, whatever that boss's settings say", async () => {
    answer = settings({ needs_you: "roundup" });
    const { noticesFrom } = await import("./notices");
    const trust = { id: "p", tool: "Trust", detail: "/home/person/dev/infra", since: "", answerable: false, why: "Waiting for you to trust this folder" };
    noticesFrom({ type: "snapshot", sessions: [s("starting", "t")], restore: [], rooms: [] });
    noticesFrom({ type: "session", session: { ...(s("blocked", "tb") as object), pending: trust } as never });
    await vi.waitFor(() => expect(sent).toEqual([{ title: "acme-api is waiting for you to trust /home/person/dev/infra", body: "Open it to answer in its terminal." }]));
    expect(asked).not.toHaveBeenCalled();
  });

  it("never pops up that it is done, whatever that boss's settings say: its row says so", async () => {
    answer = settings({ finished: "right_away" });
    await becomes("done", "now");
    await new Promise((go) => setTimeout(go, 0));
    expect(sent).toEqual([]);
    expect(asked).not.toHaveBeenCalled();
  });

  it("follows a boss served from another hub by your settings in its group's conversation there", async () => {
    charge("boss", "dw/allan", "g-acme");
    conversationAt.current = { hub: "dw", agent: "allan", scope: "9f2cab" };
    answer = settings({ needs_you: "ask" });
    await becomes("blocked", "served");
    await vi.waitFor(() => expect(asked).toHaveBeenCalledWith("dw.test/api/desk/boss/allan/updates?scope=9f2cab"));
    await vi.waitFor(() => expect(useBossUpdatesOf.getState()["dw/allan#boss:g-acme:9f2cab"]?.settings.needs_you).toBe("ask"));
    await new Promise((go) => setTimeout(go, 0));
    expect(sent).toEqual([]);
    answer = settings({ needs_you: "right_away" });
    await becomes("blocked", "now");
    await vi.waitFor(() => expect(sent).toEqual([{ title: "acme-api needs you", body: "Waiting for an answer" }]));
  });

  it("tells you as ever, at once, while you drive it or no boss runs it, and where its boss has no such settings", async () => {
    answer = settings({ needs_you: "ask", finished: "roundup" });
    charge("person");
    await becomes("blocked", "1");
    await becomes("blocked", "2");
    useCharges.setState({ bySession: {} });
    await becomes("blocked", "3");
    expect(sent).toHaveLength(3);
    expect(asked).not.toHaveBeenCalled();
    answer = () => Response.json({ error: "not found" }, { status: 404 });
    charge("boss");
    await becomes("blocked", "4");
    await vi.waitFor(() => expect(sent).toHaveLength(4));
  });

  it("tells you as ever where what its boss would hold can't be read", async () => {
    charge("boss", "dw/allan", "g-acme");
    conversationAt.current = { hub: "dw", agent: "allan", scope: "9f2cab" };
    answer = () => {
      throw new TypeError("offline");
    };
    await becomes("blocked", "1");
    await vi.waitFor(() => expect(sent).toEqual([{ title: "acme-api needs you", body: "Waiting for an answer" }]));
  });
});

describe("a machine's sessions", () => {
  it("notify as this computer's do, each by its key, the same id on each engine apart", async () => {
    const { noticesFrom } = await import("./notices");
    const { withMachines } = await import("./Marks");
    const s = (state: string) => ({ id: "s1", name: "web-d2", engine: "claude", state, live: true, pending: null, updatedAt: state }) as never;
    noticesFrom({ type: "snapshot", sessions: [s("working")], restore: [], rooms: [] });
    noticesFrom({ type: "snapshot", sessions: [s("working")], restore: [], rooms: [], machine: "devbox" });
    noticesFrom({ type: "session", session: s("blocked"), machine: "devbox" });
    expect(sent).toMatchObject([{ title: "web-d2 needs you" }]);
    // This computer's s1 still shows working: blocked there is news of its own.
    noticesFrom({ type: "session", session: s("blocked") });
    expect(sent).toHaveLength(2);
    // Their unread sessions count with this computer's, by key.
    const local = { floor: "f", rooms: [], sessions: [{ id: "s1", since: "a", urgency: "forYou" as const }], activity: { count: 0, lastAt: null }, brief: null, update: null };
    const theirs = { ...local, sessions: [{ id: "s1", since: "b", urgency: "new" as const }] };
    expect(withMachines(local, { devbox: theirs })!.sessions.map((u) => u.id)).toEqual(["s1", "devbox/s1"]);
    expect(withMachines(local, {})).toBe(local);
  });
});

describe("what tells you", () => {
  it("is Desk's own popup alone: nothing of Desk sends a system notification", () => {
    const sources = import.meta.glob<string>(["../**/*.{ts,tsx}", "!../**/*.test.*"], { query: "?raw", import: "default", eager: true });
    const sending = Object.entries(sources).filter(([, source]) => source.includes("plugin-notification") || source.includes("sendNotification"));
    expect(sending.map(([path]) => path)).toEqual([]);
  });

  it("pops up a heads-up that opens its place, only while Desk isn't in front", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValueOnce(true);
    notifyPlace(n({ id: "front", urgency: "needs" }));
    notifyPlace(n({ id: "away", urgency: "needs", from: "Ada", title: "Ada needs you · Ops" }));
    expect(sent).toEqual([{ title: "Ada needs you · Ops", body: "b" }]);
  });
});
