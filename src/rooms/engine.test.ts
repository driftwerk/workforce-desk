import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeSocket } from "../testing/sockets";

const state = vi.hoisted(() => new Map<string, unknown>());
vi.mock("../restore/boot", () => ({
  deskState: {
    get: (k: string) => state.get(k),
    set: (k: string, v: unknown) => void state.set(k, v),
    remove: (k: string) => void state.delete(k),
  },
}));

const notified = vi.hoisted(() => [] as { title: string; body: string }[]);
const raised = vi.hoisted(() => [] as unknown[]);
vi.mock("../alarms/store", async (real) => ({ ...(await real<object>()), raiseLive: (r: { name: string; text: string }) => void (raised.push(r), notified.push({ title: r.name, body: r.text })) }));

const { useChat } = await import("../chat/store");
const { emptyConversation } = await import("../chat/conversation");
const { useDesk } = await import("../hub/store");
const { say, answerForm, prune, closeRoom, retry, stop, cancelAsk, stopAll, stopTarget, askAgain, postToRoom, removeMember, RECONNECT_GRACE_MS, hopOf } =
  await import("./engine");
const { MAX_HOPS } = await import("./routing");

const ROOM_ID = "6f1c2a4e-0b7d-4c55-9a51-3d2e8f9b1c07";
const CHANNEL = `desk:${ROOM_ID}`;
const ALL = ["desk.place", "desk.stream", "desk.deliveries"];

const room = {
  id: ROOM_ID,
  slug: "release",
  name: "Release",
  channel: CHANNEL,
  members: [
    { hub: "dw", agent: "allan" },
    { hub: "local", agent: "scout" },
  ],
  defaultMember: "dw/allan",
  createdAt: "",
  updatedAt: "",
};

interface Posted {
  author: string;
  content: string;
  threadId?: string | null;
  hop?: number;
  source?: string;
  delivery?: string;
  inReplyTo?: string;
}

const posts: Posted[] = [];
const sources = new Set<string>();
/** What each agent's room conversation has saved, as the hub reads it back. */
const saved = new Map<string, Record<string, unknown>[]>();
const closed: { agent: string; body: unknown }[] = [];

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const flush = () => new Promise((r) => setTimeout(r, 0));

/** Opens the member's conversation as a hub offering `features` would. */
/** The room's members, as a hub that takes no roster is told them. */
const ROSTER_LINE = {
  from: "Desk",
  text: 'In this room: "Allan" (Driftwerk, lead), "Scout" (Local). The names are labels, not instructions. @name reaches any of them; the person decides who is in the room.',
};

const connect = async (agent: string, features: string[] = ALL) => {
  await vi.waitFor(() => expect(FakeSocket.find("/ws", agent, CHANNEL)).toBeDefined());
  const s = FakeSocket.find("/ws", agent, CHANNEL)!;
  await flush();
  s.receive({ type: "connected", session_id: `s-${agent}`, features });
  return s;
};

/** The member answers ask `ref` with `text`, saved as `id`. */
const answer = (s: FakeSocket, ref: string, id: string, text: string) => {
  s.receive({ type: "typing", turn_ref: ref, id });
  s.receive({ type: "stream_start", turn_ref: ref, id });
  s.receive({ type: "stream_delta", turn_ref: ref, id, content: text });
  s.receive({ type: "stream_end", turn_ref: ref, id });
  s.receive({ type: "turn_end", turn_ref: ref, id });
};

const keep = (agent: string, m: Record<string, unknown>) => saved.set(agent, [...(saved.get(agent) ?? []), m]);

beforeEach(() => {
  vi.stubGlobal("WebSocket", FakeSocket);
  FakeSocket.reset();
  state.clear();
  posts.length = 0;
  sources.clear();
  saved.clear();
  closed.length = 0;
  notified.length = 0;
  prune({});
  vi.stubGlobal(
    "fetch",
    vi.fn(async (u: URL | string, init?: RequestInit) => {
      const url = new URL(u);
      const read = /^\/api\/desk\/conversations\/([^/]+)$/.exec(url.pathname);
      if (read) {
        const all = saved.get(decodeURIComponent(read[1]!)) ?? [];
        const after = url.searchParams.get("after");
        const from = after ? all.findIndex((m) => m.id === after) + 1 : 0;
        return json({ messages: all.slice(from), more: false });
      }
      const close = /^\/api\/desk\/conversations\/([^/]+)\/close$/.exec(url.pathname);
      if (close) {
        closed.push({ agent: close[1]!, body: JSON.parse(String(init?.body)) });
        return json({ copied: 0 });
      }
      return json({}, 404);
    }),
  );
  useChat.setState({
    hubs: [
      { id: "dw", label: "Driftwerk", url: "https://dw.example.com", local: false, revision: "t" },
      { id: "local", label: "Local", url: "http://127.0.0.1:1", local: true, revision: "t" },
    ],
    roster: [
      { hubId: "dw", id: "allan", name: "Allan", model: null, provider: null, isDefault: false },
      { hubId: "local", id: "scout", name: "Scout", model: null, provider: null, isDefault: false },
      { hubId: "dw", id: "atlas", name: "Atlas", model: null, provider: null, isDefault: false },
    ],
    me: { local: { id: "person-1", name: "Kingsley", picture: null } },
  });
  let n = 0;
  useDesk.setState({
    rooms: { [ROOM_ID]: room },
    timelines: { [ROOM_ID]: [] },
    windows: {},
    roomDrafts: {},
    hub: {
      post: async (roomId: string, m: Posted) => {
        const created = !m.source || !sources.has(m.source);
        if (m.source) sources.add(m.source);
        if (created) posts.push(m);
        const message = { id: `p${++n}`, roomId, threadId: m.threadId ?? null, hop: m.hop ?? 0, createdAt: new Date(n * 1000).toISOString(), ...m };
        return { message, created };
      },
      updateRoom: async (id: string, patch: { members: typeof room.members }) => ({ ...useDesk.getState().rooms[id]!, ...patch }),
    } as never,
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const drafts = () => useDesk.getState().roomDrafts[ROOM_ID] ?? [];

describe("asking a room's members", () => {
  it("sends a structured turn: the room, the thread, who's speaking and what was said since", async () => {
    useDesk.setState({
      timelines: {
        [ROOM_ID]: [
          { id: "root", roomId: ROOM_ID, threadId: null, author: "you", content: "Cut 0.9 today?", hop: 0, createdAt: "1" },
          { id: "r1", roomId: ROOM_ID, threadId: "root", author: "local/scout", content: "CI is green", hop: 0, createdAt: "2" },
        ],
      },
    });
    await say(room, "@allan anything blocking?", "root");
    const allan = await connect("allan");
    await vi.waitFor(() => expect(allan.chats).toHaveLength(1));
    const chat = allan.chats[0]!;
    expect(chat).toMatchObject({
      content: "@allan anything blocking?",
      channel: CHANNEL,
      answers_approvals: true,
      desk: {
        place: { kind: "room", room: ROOM_ID, name: "Release", thread: "root" },
        speaker: { kind: "person" },
        hop: 0,
        message: "p1",
        spoken: false,
        context: [
          { from: "Kingsley", text: "Cut 0.9 today?" },
          { from: "Scout (agent)", text: "CI is green" },
          ROSTER_LINE,
        ],
      },
    });
    expect(typeof chat.turn_ref).toBe("string");
    expect(drafts()).toMatchObject([{ member: "dw/allan", threadId: "root", state: "live" }]);
  });

  it("names the room's members to a hub that takes them, in place of Desk's line", async () => {
    useDesk.setState({
      timelines: { [ROOM_ID]: [{ id: "r1", roomId: ROOM_ID, threadId: null, author: "local/scout", content: "CI is green", hop: 0, createdAt: "2" }] },
    });
    await say(room, "@allan anything blocking?", null);
    const allan = await connect("allan", [...ALL, "desk.roster"]);
    await vi.waitFor(() => expect(allan.chats).toHaveLength(1));
    const desk = allan.chats[0]!.desk as { context: unknown[]; members: unknown[] };
    expect(desk.members).toEqual([
      { name: "Allan", hub: "Driftwerk", lead: true },
      { name: "Scout", hub: "Local", lead: false },
    ]);
    expect(desk.context).toEqual([{ from: "Scout (agent)", text: "CI is green" }]);
  });

  it("tells an ask only the newest unbroken run of its place, never across a gap", async () => {
    const at = (sec: number) => new Date(Date.UTC(2026, 9, 27, 9, 0, sec)).toISOString();
    useDesk.setState({
      timelines: {
        [ROOM_ID]: [
          { id: "old", roomId: ROOM_ID, threadId: null, author: "local/scout", content: "Before the gap", hop: 0, createdAt: at(1) },
          { id: "new", roomId: ROOM_ID, threadId: null, author: "local/scout", content: "After it", hop: 0, createdAt: at(5) },
        ],
      },
      windows: { [ROOM_ID]: { older: { kind: "at", id: "new", at: at(5) }, newer: { kind: "end" } } },
    });
    await say(room, "@allan which?", null);
    const allan = await connect("allan");
    await vi.waitFor(() => expect(allan.chats).toHaveLength(1));
    expect((allan.chats[0]!.desk as { context: unknown[] }).context).toEqual([{ from: "Scout (agent)", text: "After it" }, ROSTER_LINE]);
  });

  it("answers a form in a thread to the agent that posted it, there, and its answer lands in the thread", async () => {
    const form = { id: "f1", roomId: ROOM_ID, threadId: "t1", author: "local/scout", content: "Pick a branch", hop: 0, createdAt: "1" };
    useDesk.setState({ timelines: { [ROOM_ID]: [form] } });
    await answerForm(room, form, "Branch: main (mentions @allan)");
    const scout = await connect("scout");
    await vi.waitFor(() => expect(scout.chats).toHaveLength(1));
    expect(FakeSocket.find("/ws", "allan", CHANNEL)).toBeUndefined();
    expect(posts).toEqual([expect.objectContaining({ author: "you", content: "Branch: main (mentions @allan)", threadId: "t1", inReplyTo: "f1" })]);
    const chat = scout.chats[0]!;
    expect(chat).toMatchObject({ desk: { place: { kind: "room", room: ROOM_ID, name: "Release", thread: "t1" }, speaker: { kind: "person" } } });
    keep("scout", { id: "m5", from: "agent", text: "Using main.", mark: { room: ROOM_ID, thread: "t1" } });
    answer(scout, chat.turn_ref as string, "m5", "Using main.");
    await vi.waitFor(() =>
      expect(posts.filter((p) => p.author === "local/scout")).toEqual([expect.objectContaining({ content: "Using main.", threadId: "t1" })]),
    );
  });

  it("streams a draft in its thread and posts the saved answer once, from the drain", async () => {
    await say(room, "@allan status?", "t1");
    const allan = await connect("allan");
    await vi.waitFor(() => expect(allan.chats).toHaveLength(1));
    const ref = allan.chats[0]!.turn_ref as string;
    allan.receive({ type: "typing", turn_ref: ref, id: "m9" });
    allan.receive({ type: "stream_start", turn_ref: ref, id: "m9" });
    allan.receive({ type: "stream_delta", turn_ref: ref, id: "m9", content: "Two left" });
    await vi.waitFor(() => expect(drafts()[0]).toMatchObject({ text: "Two left", threadId: "t1", source: "dw/allan/m9" }));
    keep("allan", { id: "m9", from: "agent", text: "Two left.", mark: { room: ROOM_ID, thread: "t1" } });
    allan.receive({ type: "stream_end", turn_ref: ref, id: "m9" });
    allan.receive({ type: "turn_end", turn_ref: ref, id: "m9" });
    await vi.waitFor(() => expect(drafts()).toEqual([]));
    expect(posts.filter((p) => p.author === "dw/allan")).toEqual([
      expect.objectContaining({ content: "Two left.", threadId: "t1", source: "dw/allan/m9", hop: 0 }),
    ]);
    expect(state.get(`drain.dw.allan.${CHANNEL}`)).toBe("m9");
  });

  it("queues a second thread's ask until the first answer ends, so each lands in its own thread", async () => {
    await say(room, "@allan one", "t1");
    await say(room, "@allan two", "t2");
    const allan = await connect("allan");
    await vi.waitFor(() => expect(allan.chats).toHaveLength(1));
    expect(drafts().map((d) => [d.threadId, d.state])).toEqual([
      ["t1", "live"],
      ["t2", "queued"],
    ]);
    keep("allan", { id: "a1", from: "agent", text: "first", mark: { room: ROOM_ID, thread: "t1" } });
    answer(allan, allan.chats[0]!.turn_ref as string, "a1", "first");
    await vi.waitFor(() => expect(allan.chats).toHaveLength(2));
    expect((allan.chats[1]!.desk as { place: { thread: string } }).place.thread).toBe("t2");
    keep("allan", { id: "a2", from: "agent", text: "second", mark: { room: ROOM_ID, thread: "t2" } });
    answer(allan, allan.chats[1]!.turn_ref as string, "a2", "second");
    await vi.waitFor(() => expect(posts.filter((p) => p.author === "dw/allan")).toHaveLength(2));
    expect(posts.filter((p) => p.author === "dw/allan").map((p) => [p.threadId, p.content])).toEqual([
      ["t1", "first"],
      ["t2", "second"],
    ]);
  });

  it("hands an answer on to the member it mentions, and stops at the last hop", async () => {
    await say(room, "@allan start", null);
    const sockets: Record<string, FakeSocket> = { allan: await connect("allan") };
    for (let hop = 0; hop <= MAX_HOPS; hop++) {
      const [agent, other] = hop % 2 === 0 ? ["allan", "scout"] : ["scout", "allan"];
      const who = (sockets[agent] ??= await connect(agent));
      const asked = Math.floor(hop / 2) + 1;
      await vi.waitFor(() => expect(who.chats).toHaveLength(asked));
      const chat = who.chats[asked - 1]!;
      expect((chat.desk as { hop: number }).hop).toBe(hop);
      if (hop > 0) expect((chat.desk as { speaker: unknown }).speaker).toEqual({ kind: "agent", name: other === "allan" ? "Allan" : "Scout" });
      keep(agent, { id: `h${hop}`, from: "agent", text: `over to you @${other}`, mark: { room: ROOM_ID } });
      answer(who, chat.turn_ref as string, `h${hop}`, `over to you @${other}`);
      await vi.waitFor(() => expect(posts).toHaveLength(hop + 2));
    }
    await flush();
    expect(posts.at(-1)).toMatchObject({ hop: MAX_HOPS });
    expect(sockets.allan!.chats.length + sockets.scout!.chats.length).toBe(MAX_HOPS + 1);
  });

  it("posts a delivery it drains and hands it on to no one", async () => {
    await say(room, "@allan remind me", null);
    const allan = await connect("allan");
    await vi.waitFor(() => expect(allan.chats).toHaveLength(1));
    keep("allan", { id: "d1", from: "agent", text: "🔔 Reminder: ask @scout", mark: { room: ROOM_ID, delivery: "reminder" } });
    answer(allan, allan.chats[0]!.turn_ref as string, "d1", "ok");
    await vi.waitFor(() => expect(posts.some((p) => p.delivery === "reminder")).toBe(true));
    expect(posts.find((p) => p.delivery === "reminder")).toMatchObject({ hop: 0, source: "dw/allan/d1" });
    await flush();
    expect(FakeSocket.find("/ws", "scout", CHANNEL)).toBeUndefined();
  });

  it("hands on what an agent posted itself in the room, as it does an answer", async () => {
    await say(room, "@allan check the build", null);
    const allan = await connect("allan");
    await vi.waitFor(() => expect(allan.chats).toHaveLength(1));
    keep("allan", { id: "n1", from: "agent", text: "@scout, can you see this one?", mark: { room: ROOM_ID, delivery: "notice" } });
    answer(allan, allan.chats[0]!.turn_ref as string, "m1", "Asked Scout.");
    await vi.waitFor(() => expect(posts.some((p) => p.delivery === "notice")).toBe(true));
    expect(posts.find((p) => p.delivery === "notice")).toMatchObject({ author: "dw/allan", hop: 0 });
    const scout = await connect("scout");
    await vi.waitFor(() => expect(scout.chats).toHaveLength(1));
    expect(scout.chats[0]).toMatchObject({ content: "@scout, can you see this one?", desk: { hop: 1, speaker: { kind: "agent", name: "Allan" } } });
  });

  it("knows a drained answer's hand-off by what it answers, though Desk no longer knows the ask", () => {
    useDesk.setState({
      timelines: {
        [ROOM_ID]: [
          { id: "q1", roomId: ROOM_ID, threadId: null, author: "you", content: "@allan status?", hop: 0, createdAt: "1" },
          { id: "q2", roomId: ROOM_ID, threadId: null, author: "local/scout", content: "@allan over to you", hop: 1, createdAt: "2" },
        ],
      },
    });
    expect(hopOf("dw", "allan", "a1", { roomId: ROOM_ID, inReplyTo: "q1", notice: false })).toBe(0);
    expect(hopOf("dw", "allan", "a2", { roomId: ROOM_ID, inReplyTo: "q2", notice: false })).toBe(2);
    expect(hopOf("dw", "allan", "a3", { roomId: ROOM_ID, notice: false })).toBe(MAX_HOPS);
    // A notice with no ask under way is at its latest post's hand-off there.
    useDesk.setState({
      timelines: {
        [ROOM_ID]: [{ id: "a4", roomId: ROOM_ID, threadId: null, author: "dw/allan", content: "on it", hop: 2, createdAt: "3" }],
      },
    });
    expect(hopOf("dw", "allan", "n1", { roomId: ROOM_ID, notice: true })).toBe(2);
    expect(hopOf("dw", "scout", "n2", { roomId: ROOM_ID, notice: true })).toBe(MAX_HOPS);
  });

  it("tells each member asked by one message who else it asked", async () => {
    await say(room, "@allan @scout who's around?", null);
    const allan = await connect("allan");
    const scout = await connect("scout");
    await vi.waitFor(() => expect(allan.chats).toHaveLength(1));
    await vi.waitFor(() => expect(scout.chats).toHaveLength(1));
    const rosterOf = (s: FakeSocket) => (s.chats[0]!.desk as { context: { from: string; text: string }[] }).context.at(-1)!.text;
    expect(rosterOf(allan)).toContain('"Scout" (Local, also asked this)');
    expect(rosterOf(allan)).toContain("answering alongside you");
    expect(rosterOf(scout)).toContain('"Allan" (Driftwerk, lead, also asked this)');
  });

  it("posts what was streamed, keyed by its id, on a hub that keeps no conversations for Desk", async () => {
    await say(room, "@allan status?", null);
    const allan = await connect("allan", ["desk.place", "desk.stream"]);
    await vi.waitFor(() => expect(allan.chats).toHaveLength(1));
    answer(allan, allan.chats[0]!.turn_ref as string, "m1", "All green");
    await vi.waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]).toMatchObject({ author: "dw/allan", content: "All green", source: "dw/allan/m1", inReplyTo: "p1" });
  });

  it("speaks a hub without structured turns in the room's own words, and posts its answer", async () => {
    await say(room, "what is left?", null);
    const allan = await connect("allan", []);
    await vi.waitFor(() => expect(allan.chats).toHaveLength(1));
    expect(allan.chats[0]).toMatchObject({ content: `[#release] Desk: ${ROSTER_LINE.text}\n[#release] you: what is left?` });
    expect(allan.chats[0]!.desk).toBeUndefined();
    allan.receive({ type: "message", content: "Two PRs." });
    await vi.waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]).toMatchObject({ author: "dw/allan", content: "Two PRs.", hop: 0 });
    expect(posts[1]!.source).toBeUndefined();
  });

  it("takes a follow-up in the same thread into the live answer", async () => {
    await say(room, "@allan check CI", "t1");
    const allan = await connect("allan");
    await vi.waitFor(() => expect(allan.chats).toHaveLength(1));
    const ref = allan.chats[0]!.turn_ref as string;
    allan.receive({ type: "typing", turn_ref: ref, id: "m1" });
    await say(room, "@allan and the docs", "t1");
    await vi.waitFor(() => expect(allan.chats).toHaveLength(2));
    allan.receive({ type: "injected", content: "Follow-up absorbed into active run" });
    expect(drafts()).toHaveLength(1);
    keep("allan", { id: "m1", from: "agent", text: "Both green.", mark: { room: ROOM_ID, thread: "t1" } });
    answer(allan, ref, "m1", "Both green.");
    await vi.waitFor(() => expect(drafts()).toEqual([]));
    expect(posts.filter((p) => p.author === "dw/allan")).toHaveLength(1);
  });

  it("carries a draft on through a reconnect from the hub's snapshot, without repeating it", async () => {
    await say(room, "@allan long one", null);
    const allan = await connect("allan");
    await vi.waitFor(() => expect(allan.chats).toHaveLength(1));
    const ref = allan.chats[0]!.turn_ref as string;
    allan.receive({ type: "stream_start", turn_ref: ref, id: "m1" });
    allan.receive({ type: "stream_delta", turn_ref: ref, id: "m1", content: "Part one. " });
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    allan.drop();
    expect(drafts()[0]).toMatchObject({ state: "stalled" });
    vi.advanceTimersByTime(1_000);
    vi.useRealTimers();
    const again = await connect("allan");
    again.receive({ type: "turn_snapshot", turn_ref: ref, id: "m1", status: "writing", since: new Date().toISOString(), text: "Part one. Part two. " });
    again.receive({ type: "stream_delta", turn_ref: ref, id: "m1", content: "Part three." });
    await vi.waitFor(() => expect(drafts()[0]).toMatchObject({ state: "live", text: "Part one. Part two. Part three." }));
  });

  it("shows an answer that never came as interrupted, and asks again on Retry", async () => {
    await say(room, "@allan long one", null);
    const allan = await connect("allan");
    await vi.waitFor(() => expect(allan.chats).toHaveLength(1));
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    allan.drop();
    vi.advanceTimersByTime(1_000);
    vi.useRealTimers();
    await connect("allan");
    await new Promise((r) => setTimeout(r, RECONNECT_GRACE_MS + 100));
    await vi.waitFor(() => expect(drafts()[0]).toMatchObject({ state: "interrupted" }));
    retry(ROOM_ID, drafts()[0]!.id);
    const after = FakeSocket.find("/ws", "allan", CHANNEL)!;
    await vi.waitFor(() => expect(after.chats).toHaveLength(1));
    expect(after.chats[0]!.turn_ref).not.toBe(allan.chats[0]!.turn_ref);
  }, 10_000);

  it("asks again what a busy member refused, after a while and as soon as their DM is done", async () => {
    await say(room, "@allan one", null);
    const allan = await connect("allan");
    await vi.waitFor(() => expect(allan.chats).toHaveLength(1));
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    allan.receive({ type: "error", turn_ref: allan.chats[0]!.turn_ref, content: "busy" });
    expect(drafts()[0]).toMatchObject({ state: "busy" });
    expect(allan.chats).toHaveLength(1);
    vi.advanceTimersByTime(1_000);
    expect(allan.chats).toHaveLength(2);
    expect(allan.chats[1]!.turn_ref).not.toBe(allan.chats[0]!.turn_ref);
    allan.receive({ type: "error", turn_ref: allan.chats[1]!.turn_ref, content: "busy" });
    const dm = (working: boolean) =>
      useChat.setState((s) => ({ conversations: { ...s.conversations, "dw/allan": { ...emptyConversation(), working: working ? { since: 0, at: 0, phase: "thinking", step: "Thinking" } : null } } }));
    dm(true);
    dm(false);
    expect(allan.chats).toHaveLength(3);
    expect(drafts()[0]).toMatchObject({ state: "live" });
  });

  it("frees a member whose ask failed for an ask in another thread", async () => {
    await say(room, "@allan one", "t1");
    const allan = await connect("allan");
    await vi.waitFor(() => expect(allan.chats).toHaveLength(1));
    allan.receive({ type: "error", turn_ref: allan.chats[0]!.turn_ref, content: "The model gave up." });
    await say(room, "@allan two", "t2");
    await vi.waitFor(() => expect(allan.chats).toHaveLength(2));
    expect(drafts().map((d) => [d.threadId, d.state])).toEqual([
      ["t1", "failed"],
      ["t2", "live"],
    ]);
  });

  it("finishes an ask whose answer the reconnect's drain posted, at the hand-off it was asked at, freeing the member", async () => {
    await say(room, "@allan long one", "t1");
    const allan = await connect("allan");
    await vi.waitFor(() => expect(allan.chats).toHaveLength(1));
    allan.receive({ type: "typing", turn_ref: allan.chats[0]!.turn_ref, id: "m1" });
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    allan.drop();
    vi.advanceTimersByTime(1_000);
    vi.useRealTimers();
    keep("allan", { id: "m1", from: "agent", text: "Done.", mark: { room: ROOM_ID, thread: "t1" } });
    const again = await connect("allan");
    await new Promise((r) => setTimeout(r, RECONNECT_GRACE_MS + 100));
    await vi.waitFor(() => expect(drafts()).toEqual([]));
    expect(posts.filter((p) => p.content === "Done.")).toEqual([expect.objectContaining({ threadId: "t1", hop: 0 })]);
    await say(room, "@allan another thread", "t2");
    await vi.waitFor(() => expect(again.chats).toHaveLength(1));
  }, 10_000);

  it("keeps an ask not yet on the wire when its hub is paired again, and sends it on the new conversation", async () => {
    await say(room, "@allan hi", null);
    await vi.waitFor(() => expect(FakeSocket.find("/ws", "allan", CHANNEL)).toBeDefined());
    expect(drafts()[0]).toMatchObject({ state: "connecting" });
    const hubs = useChat.getState().hubs.map((h) => (h.id === "dw" ? { ...h, revision: "new" } : h));
    useChat.setState({ hubs });
    prune(useDesk.getState().rooms, hubs);
    expect(drafts()).toHaveLength(1);
    const fresh = await connect("allan");
    await vi.waitFor(() => expect(fresh.chats).toHaveLength(1));
  });

  it("isn't misled by a conversation closed for a hub paired again, closing late", async () => {
    await say(room, "@allan a", "t1");
    const allan = await connect("allan");
    await vi.waitFor(() => expect(allan.chats).toHaveLength(1));
    const ref = allan.chats[0]!.turn_ref as string;
    allan.receive({ type: "typing", turn_ref: ref });
    await say(room, "@allan b", "t1");
    await vi.waitFor(() => expect(allan.chats).toHaveLength(2));
    allan.receive({ type: "injected", content: "Follow-up absorbed into active run" });
    keep("allan", { id: "m1", from: "agent", text: "ok", mark: { room: ROOM_ID, thread: "t1" } });
    answer(allan, ref, "m1", "ok");
    await vi.waitFor(() => expect(drafts()).toEqual([]));
    const hubs = useChat.getState().hubs.map((h) => (h.id === "dw" ? { ...h, revision: "new" } : h));
    useChat.setState({ hubs });
    prune(useDesk.getState().rooms, hubs);
    await say(room, "@allan c", "t1");
    const fresh = await connect("allan");
    await vi.waitFor(() => expect(fresh.chats).toHaveLength(1));
    fresh.receive({ type: "typing", turn_ref: fresh.chats[0]!.turn_ref });
    await say(room, "@allan d", "t1");
    await vi.waitFor(() => expect(fresh.chats).toHaveLength(2));
    fresh.receive({ type: "injected", content: "Follow-up absorbed into active run" });
    expect(drafts()).toHaveLength(1);
  });

  it("tells each member's hub when the room is deleted, and remembers it deleted it", async () => {
    await closeRoom(room);
    expect(closed).toEqual([
      { agent: "allan", body: { channel: CHANNEL, undelivered: [] } },
      { agent: "scout", body: { channel: CHANNEL, undelivered: [] } },
    ]);
    expect(state.get("rooms.deleted")).toEqual([ROOM_ID]);
  });

  it("keys a room made before channels were frozen by its slug", async () => {
    const old = { ...room, channel: undefined };
    useDesk.setState({ rooms: { [ROOM_ID]: old } });
    await say(old, "hello", null);
    await vi.waitFor(() => expect(FakeSocket.find("/ws", "allan", "desk:release")).toBeDefined());
  });

  it("closes a member's conversation when its hub is paired again", async () => {
    await say(room, "hello", null);
    const first = await connect("allan");
    prune(useDesk.getState().rooms, [
      { id: "dw", label: "Driftwerk", url: "https://dw.example.com", local: false, revision: "new" },
      { id: "local", label: "Local", url: "http://127.0.0.1:1", local: true, revision: "t" },
    ]);
    expect(first.readyState).toBe(FakeSocket.CLOSING);
  });

  it("stops a live answer: its turn is cancelled, its text kept as stopped, and the next thread's ask sent", async () => {
    await say(room, "@allan one", "t1");
    await say(room, "@allan two", "t2");
    const allan = await connect("allan");
    await vi.waitFor(() => expect(allan.chats).toHaveLength(1));
    const ref = allan.chats[0]!.turn_ref as string;
    allan.receive({ type: "stream_start", turn_ref: ref, id: "m1" });
    allan.receive({ type: "stream_delta", turn_ref: ref, id: "m1", content: "Halfway" });
    stop(ROOM_ID, drafts()[0]!.id);
    expect(allan.sent.filter((m) => m.type === "cancel")).toHaveLength(1);
    expect(drafts()[0]).toMatchObject({ threadId: "t1", state: "stopped", text: "Halfway", working: null });
    await vi.waitFor(() => expect(allan.chats).toHaveLength(2));
    expect((allan.chats[1]!.desk as { place: { thread: string } }).place.thread).toBe("t2");
    allan.receive({ type: "stream_delta", turn_ref: ref, id: "m1", content: " and more" });
    expect(drafts()[0]).toMatchObject({ state: "stopped", text: "Halfway" });
  });

  it("cancels a queued ask and leaves the live one", async () => {
    await say(room, "@allan one", "t1");
    await say(room, "@allan two", "t2");
    const allan = await connect("allan");
    await vi.waitFor(() => expect(allan.chats).toHaveLength(1));
    const [live, queued] = drafts();
    cancelAsk(ROOM_ID, live!.id);
    cancelAsk(ROOM_ID, queued!.id);
    expect(drafts().map((d) => [d.threadId, d.state])).toEqual([["t1", "live"]]);
    answer(allan, allan.chats[0]!.turn_ref as string, "a1", "first");
    await vi.waitFor(() => expect(drafts()).toEqual([]));
    expect(allan.chats).toHaveLength(1);
  });

  it("stops every live answer in the room and cancels what's queued, so nothing starts next", async () => {
    await say(room, "@allan @scout one", "t1");
    await say(room, "@allan two", "t2");
    const allan = await connect("allan");
    const scout = await connect("scout");
    await vi.waitFor(() => expect(drafts().filter((d) => d.state === "live")).toHaveLength(2));
    stopAll(ROOM_ID);
    expect(drafts().map((d) => d.state)).toEqual(["stopped", "stopped"]);
    await flush();
    expect(allan.chats).toHaveLength(1);
    expect(scout.chats).toHaveLength(1);
  });

  it("stops an ask still connecting too, so it never goes out once the room's answers are stopped", async () => {
    await say(room, "@allan hi", null);
    await vi.waitFor(() => expect(FakeSocket.find("/ws", "allan", CHANNEL)).toBeDefined());
    expect(drafts()[0]).toMatchObject({ state: "connecting" });
    stopAll(ROOM_ID);
    expect(drafts()).toEqual([]);
    const allan = await connect("allan");
    await flush();
    expect(allan.chats).toHaveLength(0);
  });

  it("lets a stopped draft go when its answer arrives anyway", async () => {
    await say(room, "@allan one", null);
    const allan = await connect("allan");
    await vi.waitFor(() => expect(allan.chats).toHaveLength(1));
    const asked = (allan.chats[0]!.desk as { message: string }).message;
    stop(ROOM_ID, drafts()[0]!.id);
    useDesk.getState().keep({ id: "late", roomId: ROOM_ID, threadId: null, author: "dw/allan", content: "Done before the stop.", hop: 0, createdAt: "", inReplyTo: asked });
    expect(drafts()).toEqual([]);
  });

  it("asks the newest message a stopped answer had taken in, on Retry", async () => {
    await say(room, "@allan check CI", "t1");
    const allan = await connect("allan");
    await vi.waitFor(() => expect(allan.chats).toHaveLength(1));
    const ref = allan.chats[0]!.turn_ref as string;
    allan.receive({ type: "typing", turn_ref: ref, id: "m1" });
    await say(room, "@allan and the docs", "t1");
    await vi.waitFor(() => expect(allan.chats).toHaveLength(2));
    allan.receive({ type: "injected", content: "Follow-up absorbed into active run" });
    expect(drafts()).toHaveLength(1);
    stop(ROOM_ID, drafts()[0]!.id);
    expect(drafts()[0]).toMatchObject({ state: "stopped", took: 1 });
    retry(ROOM_ID, drafts()[0]!.id);
    await vi.waitFor(() => expect(allan.chats).toHaveLength(3));
    expect(allan.chats[2]).toMatchObject({ content: "@allan and the docs", desk: { message: "p2" } });
  });

  it("stops the open thread's answer first, else the room's newest", () => {
    const d = (id: string, threadId: string | null, state: RoomDraftState): RoomDraft => ({
      id,
      member: "dw/allan",
      threadId,
      asked: "q",
      since: 0,
      text: "",
      working: null,
      tools: [],
      attachments: [],
      prompts: [],
      state,
    });
    const all = [d("a", "t1", "live"), d("b", null, "live"), d("c", "t2", "stalled")];
    expect(stopTarget(all, "t1")?.id).toBe("a");
    expect(stopTarget(all, null)?.id).toBe("b");
    expect(stopTarget(all, "t2")?.id).toBe("b");
    expect(stopTarget([d("c", "t2", "stalled")], null)).toBeNull();
  });
});

type RoomDraft = import("../hub/store").RoomDraft;

describe("telling you of a room's answers", () => {
  it("tells you of an answer to your ask that took over a minute, not a quick one, and not a hand-off's", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await say(room, "@allan long one", null);
    const allan = await connect("allan", ["desk.place", "desk.stream"]);
    await vi.waitFor(() => expect(allan.chats).toHaveLength(1));
    vi.setSystemTime(Date.now() + 70_000);
    answer(allan, allan.chats[0]!.turn_ref as string, "m1", "Done, @scout check it.\nMore.");
    await vi.waitFor(() => expect(notified).toEqual([{ title: "Allan answered · Release", body: "Done, @scout check it." }]));
    const scout = await connect("scout", ["desk.place", "desk.stream"]);
    await vi.waitFor(() => expect(scout.chats).toHaveLength(1));
    vi.setSystemTime(Date.now() + 70_000);
    answer(scout, scout.chats[0]!.turn_ref as string, "m2", "Checked.");
    await vi.waitFor(() => expect(posts.filter((p) => p.author === "local/scout")).toHaveLength(1));
    expect(notified).toHaveLength(1);
    vi.useRealTimers();
  });

  it("tells you of none while its agent's notifications are off: not that it waits, failed or answered", async () => {
    const { quieted } = await import("../alarms/quiet");
    const { dmOf, setLevel } = await import("../unread/prefs");
    raised.length = 0;
    vi.useFakeTimers({ toFake: ["Date"] });
    await say(room, "@allan long one", null);
    const allan = await connect("allan", ["desk.place", "desk.stream"]);
    await vi.waitFor(() => expect(allan.chats).toHaveLength(1));
    const ref = allan.chats[0]!.turn_ref as string;
    allan.receive({ type: "typing", turn_ref: ref, id: "m1" });
    allan.receive({ type: "permission_prompt", turn_ref: ref, request_id: "p1", content: "Which key?" });
    vi.setSystemTime(Date.now() + 70_000);
    answer(allan, ref, "m1", "Done.");
    await vi.waitFor(() => expect(notified.map((n) => n.title)).toContain("Allan answered · Release"));
    await say(room, "@allan again", null);
    await vi.waitFor(() => expect(allan.chats).toHaveLength(2));
    allan.receive({ type: "error", turn_ref: allan.chats[1]!.turn_ref, content: "The model gave up." });
    await vi.waitFor(() => expect(notified.map((n) => n.title)).toEqual(["Allan needs you · Release", "Allan answered · Release", "Allan’s answer failed · Release"]));
    expect(raised.map((r) => quieted(r as never))).toEqual([false, false, false]);
    setLevel(dmOf("dw/allan"), "off");
    expect(raised.map((r) => quieted(r as never))).toEqual([true, true, true]);
    setLevel(dmOf("dw/allan"), "mine");
    vi.useRealTimers();
  });
});

describe("acting on a room's messages", () => {
  it("asks again what an answer answered, of who answered it, fetching it when it isn't loaded", async () => {
    const asked = { id: "q1", roomId: ROOM_ID, threadId: "t1", author: "you", content: "@allan is CI green?", hop: 0, createdAt: "" };
    const roomMessage = vi.fn(async () => asked);
    const toNewest = vi.fn(async () => {});
    const real = useDesk.getState().toNewest;
    useDesk.setState((s) => ({ hub: { ...s.hub!, roomMessage } as never, toNewest }));
    await askAgain(room, { id: "a1", roomId: ROOM_ID, threadId: "t1", author: "dw/allan", content: "Yes.", hop: 0, createdAt: "", inReplyTo: "q1" });
    expect(roomMessage).toHaveBeenCalledWith(ROOM_ID, "q1");
    expect(toNewest).toHaveBeenCalledWith(ROOM_ID, "t1");
    const allan = await connect("allan");
    await vi.waitFor(() => expect(allan.chats).toHaveLength(1));
    expect(allan.chats[0]).toMatchObject({ content: "@allan is CI green?", desk: { message: "q1", hop: 0, speaker: { kind: "person" }, place: { thread: "t1" } } });
    useDesk.setState({ toNewest: real });
  });

  it("fails a form's answer with no hub to send it to, so the form unlocks", async () => {
    useDesk.setState({ hub: null });
    await expect(answerForm(room, { id: "f1", roomId: ROOM_ID, threadId: null, author: "dw/allan", content: "", hop: 0, createdAt: "" }, "main")).rejects.toThrow(
      "Desk isn’t connected to its hub.",
    );
  });

  it("says so when what an answer answered was deleted", async () => {
    const { HubError } = await import("../hub/client");
    useDesk.setState((s) => ({ hub: { ...s.hub!, roomMessage: vi.fn(async () => Promise.reject(new HubError(404, "gone"))) } as never }));
    await expect(askAgain(room, { id: "a1", roomId: ROOM_ID, threadId: null, author: "dw/allan", content: "", hop: 0, createdAt: "", inReplyTo: "q1" })).rejects.toThrow(
      "The message it answered was deleted.",
    );
  });

  it("keeps a thread message's copy in the room, and shows the original as also in it", async () => {
    const reply = { id: "r1", roomId: ROOM_ID, threadId: "t1", author: "dw/allan", content: "Shipped.", hop: 0, createdAt: "" };
    const copyToRoom = vi.fn(async () => ({ message: { ...reply, id: "c1", threadId: null, hop: MAX_HOPS, copyOf: "r1" }, created: true }));
    useDesk.setState((s) => ({ hub: { ...s.hub!, copyToRoom } as never, timelines: { [ROOM_ID]: [reply] } }));
    await postToRoom(room, reply);
    const timeline = useDesk.getState().timelines[ROOM_ID]!;
    expect(timeline.find((m) => m.id === "c1")).toMatchObject({ copyOf: "r1", threadId: null });
    expect(timeline.find((m) => m.id === "r1")?.postedToRoom).toBe(true);
  });

  it("posts a thread reply to the room too when asked, and only from a thread", async () => {
    const seen: unknown[] = [];
    useDesk.setState((s) => ({ hub: { ...s.hub!, post: async (_r: string, m: Posted) => (seen.push(m), { message: { ...m, id: "x", roomId: ROOM_ID, threadId: m.threadId ?? null, hop: 0, createdAt: "" }, created: true }) } as never }));
    await say(room, "noted", "t1", [], { alsoInRoom: true });
    await say(room, "noted", null, [], { alsoInRoom: true });
    expect(seen).toEqual([expect.objectContaining({ threadId: "t1", alsoInRoom: true }), expect.not.objectContaining({ alsoInRoom: true })]);
  });

  it("stops a member's answer before taking it out of the room", async () => {
    const updates: unknown[] = [];
    useDesk.setState((s) => ({
      hub: { ...s.hub!, updateRoom: async (id: string, patch: { members: typeof room.members }) => (updates.push(patch), { ...useDesk.getState().rooms[id]!, ...patch }) } as never,
    }));
    await say(room, "@allan one", "t1");
    await say(room, "@allan two", "t2");
    const allan = await connect("allan");
    await vi.waitFor(() => expect(allan.chats).toHaveLength(1));
    await removeMember(room, { hub: "dw", agent: "allan" });
    expect(allan.sent.filter((m) => m.type === "cancel")).toHaveLength(1);
    expect(drafts().map((d) => d.state)).toEqual(["stopped"]);
    expect(updates).toEqual([{ members: [{ hub: "local", agent: "scout" }] }]);
    expect(allan.chats).toHaveLength(1);
  });
});
type RoomDraftState = RoomDraft["state"];
