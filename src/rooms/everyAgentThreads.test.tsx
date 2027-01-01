import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeSocket } from "../testing/sockets";

// Every agent's chat has threads where its hub keeps them, a boss's or not,
// and says why where its hub can't.

const kept = vi.hoisted(() => ({ state: new Map<string, unknown>() }));
vi.mock("../restore/boot", () => ({
  deskState: {
    get: (k: string) => kept.state.get(k),
    set: (k: string, v: unknown) => void kept.state.set(k, v),
    setSoon: (k: string, v: unknown) => void kept.state.set(k, v),
    remove: (k: string) => void kept.state.delete(k),
    watch: () => () => {},
    loaded: Promise.resolve({}),
  },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve()) }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
  emitTo: vi.fn(() => Promise.resolve()),
}));
vi.mock("@workforce/rich", () => ({
  RichMarkdown: ({ text }: { text: string }) => text,
  RichHostProvider: ({ children }: { children: ReactNode }) => children,
}));

const { useChat } = await import("../chat/store");
const { useDesk } = await import("../hub/store");
const { useReads } = await import("../unread/reads");
const { useSettings } = await import("../settings/store");
const { useUi } = await import("../shell/ui");
const { selectThread, useThreads } = await import("../threads/store");
const { ThreadsDock, useThreadPanel, useThreadsLayout } = await import("../threads/ThreadsView");
const { Rooms } = await import("./Rooms");

Element.prototype.scrollIntoView = () => {};

const HUB = { id: "acme", label: "Acme", url: "https://acme.example.com", local: false, revision: "t" };
const BASE = ["desk.place", "desk.stream", "desk.queue", "desk.client_ids", "desk.edit"];
const THREADS = [...BASE, "desk.deliveries", "desk.dm_threads", "desk.thread_starts"];
const OLDER = [...BASE, "desk.deliveries"];
const said = "Morning. Anything for me?";
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });

const ordinary = { hubId: "acme", id: "scout", name: "Scout", model: null, provider: null, isDefault: false };
const boss = { hubId: "acme", id: "lead", name: "Lead", model: null, provider: null, isDefault: false };

/** What the hub reads of a DM around an older message, once `answered`. */
const older = { answered: Promise.resolve() };
const EARLIER = [
  { id: "o1", from: "user", text: "the deploy failed overnight", at: "2026-11-30T09:00:00Z" },
  { id: "p9", from: "assistant", text: "the cache is stale", at: "2026-11-30T09:01:00Z" },
];

/** The hub: `lead` runs as one conversation; every DM holds `said`, and
 *  the older stretch around `p9`. */
const serve = () =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const path = new URL(url).pathname;
      if (path === "/api/desk/boss/lead/state" || path === "/api/desk/boss/lead/work") return json({ runtime: "conversation", conversations: [] });
      if (path.startsWith("/api/desk/boss/")) return json({ error: "Not Found" });
      if (path.endsWith("/channels")) return json({ channels: [] });
      if (path.endsWith("/threads")) return json({ threads: [] });
      if (String(url).includes("around=")) return older.answered.then(() => json({ messages: EARLIER, more: false, more_after: false }));
      return json({ messages: String(url).includes("channel=") ? [] : [{ id: "k0", from: "assistant", text: said, at: "2026-12-01T09:00:00Z" }], more: false });
    }),
  );

const open = async (agent: typeof ordinary, features: string[] | null) => {
  serve();
  render(<ChatAndThread />);
  act(() => useChat.getState().openDm(`acme/${agent.id}`));
  await vi.waitFor(() => expect(FakeSocket.find("/ws", agent.id, "desk")).toBeDefined());
  if (features)
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
      FakeSocket.find("/ws", agent.id, "desk")!.receive({ type: "connected", session_id: `s-${agent.id}`, features });
    });
  await vi.waitFor(() => expect(saidInChat()).toBeTruthy());
};

/** The chat, its Threads and the thread open on the far right, as Desk's
 *  window lays them out. */
function ChatAndThread() {
  const thread = useThreadPanel();
  const layout = useThreadsLayout(thread ? 1 : 0, !!thread);
  return (
    <>
      <Rooms />
      {thread?.element}
      <ThreadsDock layout={layout} />
    </>
  );
}

/** The chat's row of what the agent said, not the Threads list's. */
const saidInChat = () => screen.queryAllByText(said).find((el) => el.closest(".room-msg"))?.closest(".room-msg");

const actionsOf = () => saidInChat()?.querySelector(".msg-actions")?.textContent ?? "";

const fresh = useThreads.getState();
beforeEach(() => {
  useThreads.setState(fresh, true);
  older.answered = Promise.resolve();
  vi.stubGlobal("WebSocket", FakeSocket);
  FakeSocket.reset();
  kept.state.clear();
  useDesk.setState({ view: "rooms", activeRoom: null, inbox: false, hub: null });
  for (const key of Object.keys(useChat.getState().conversations)) useChat.getState().forget(key);
  useChat.setState({ hubs: [HUB], roster: [ordinary, boss], rosterRead: true, queues: {}, histories: {}, starting: {}, hubFeatures: {} });
  useSettings.setState({ loaded: false, threadReplies: [] });
  useUi.setState({ dmThreads: {} });
  useReads.setState({ local: {}, dms: {}, loaded: true });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe.each([
  { who: "an ordinary agent", agent: ordinary },
  { who: "a boss", agent: boss },
])("The chat with $who", ({ agent }) => {
  it("starts a thread from a message, opened beside it, and says nothing is missing", async () => {
    await open(agent, THREADS);
    expect(actionsOf()).toContain("Reply in thread");
    act(() => fireEvent.click(screen.getByRole("button", { name: "Reply in thread" })));
    expect(useThreads.getState().selected).toMatchObject({ kind: "dm", hub: "acme", agent: agent.id, parent: "k0" });
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("answers in the thread it was asked in, with what the thread is on, and not in the chat", async () => {
    await open(agent, THREADS);
    act(() => fireEvent.click(screen.getByRole("button", { name: "Reply in thread" })));
    await vi.waitFor(() => expect(FakeSocket.find("/ws", agent.id, "desk:thread:k0")).toBeDefined());
    const thread = FakeSocket.find("/ws", agent.id, "desk:thread:k0")!;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
      thread.receive({ type: "connected", session_id: `s-${agent.id}-k0`, features: THREADS });
    });
    const box = await screen.findByRole("textbox", { name: `Reply in thread to ${agent.name}` });
    fireEvent.change(box, { target: { value: "is it still failing?" } });
    fireEvent.submit(box.closest("form")!);
    await vi.waitFor(() => expect(thread.chats).toHaveLength(1));
    expect(thread.chats[0]).toMatchObject({
      content: "is it still failing?",
      desk: { place: { kind: "dm", thread: "k0" }, context: [{ from: agent.name, text: said }] },
    });
    expect(FakeSocket.find("/ws", agent.id, "desk")!.chats).toHaveLength(0);
    const ref = thread.chats[0]!.turn_ref as string;
    await act(async () => {
      thread.receive({ type: "stream_start", turn_ref: ref, id: "r1" });
      thread.receive({ type: "stream_delta", turn_ref: ref, id: "r1", content: "Fixed since the cache was cleared." });
      thread.receive({ type: "stream_end", turn_ref: ref, id: "r1" });
    });
    await screen.findByText("Fixed since the cache was cleared.");
    const shown = screen.getAllByText("Fixed since the cache was cleared.");
    expect(shown).toHaveLength(1);
    expect(shown[0]!.closest(".thread-panel")).not.toBeNull();
  });

  it("holds a reply typed while the thread reads the chat around an older message, then sends it with that chat", async () => {
    let answer!: () => void;
    older.answered = new Promise((r) => (answer = r));
    await open(agent, THREADS);
    act(() => selectThread({ kind: "dm", hub: "acme", agent: agent.id, parent: "p9" }, null, null));
    await vi.waitFor(() => expect(FakeSocket.find("/ws", agent.id, "desk:thread:p9")).toBeDefined());
    const thread = FakeSocket.find("/ws", agent.id, "desk:thread:p9")!;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
      thread.receive({ type: "connected", session_id: `s-${agent.id}-p9`, features: THREADS });
    });
    const box = await screen.findByRole("textbox", { name: `Reply in thread to ${agent.name}` });
    fireEvent.change(box, { target: { value: "cleared yet?" } });
    fireEvent.submit(box.closest("form")!);
    await act(async () => void (await new Promise((r) => setTimeout(r, 0))));
    expect(thread.chats).toHaveLength(0);
    await act(async () => answer());
    await vi.waitFor(() => expect(thread.chats).toHaveLength(1));
    expect(thread.chats[0]).toMatchObject({
      content: "cleared yet?",
      desk: {
        place: { kind: "dm", thread: "p9" },
        context: [
          { from: "You", text: "the deploy failed overnight" },
          { from: agent.name, text: "the cache is stale" },
        ],
      },
    });
  });

  it("offers Always reply in a thread", async () => {
    await open(agent, THREADS);
    fireEvent.click(screen.getByRole("button", { name: `More for ${agent.name}` }));
    expect(screen.getByRole("menuitemcheckbox", { name: /Always reply in a thread/ })).toBeTruthy();
  });

  it("says its hub can't keep threads yet where it is older, and offers none", async () => {
    await open(agent, OLDER);
    expect(screen.getByRole("note").textContent).toBe("Acme can’t keep threads yet: they come with a newer hub.");
    expect(actionsOf()).not.toContain("Reply in thread");
  });

  it("says why where its hub keeps no conversations for threads", async () => {
    await open(agent, BASE);
    expect(screen.getByRole("note").textContent).toBe("Acme can’t keep threads: they need a newer hub that keeps its conversations in Postgres, with you signed in to it.");
    expect(actionsOf()).not.toContain("Reply in thread");
  });

  it("says Desk needs updating where it is this computer's hub that can't keep them", async () => {
    useChat.setState({ hubs: [{ ...HUB, label: "This computer", local: true }] });
    await open(agent, OLDER);
    expect(screen.getByRole("note").textContent).toBe("Agents on this computer can’t keep threads yet. Update Desk to have them here.");
  });

  it("starts threads while it connects, where its hub is known to keep them", async () => {
    useChat.getState().learnFeatures("acme", new Set(THREADS));
    await open(agent, null);
    expect(actionsOf()).toContain("Reply in thread");
    expect(screen.queryByRole("note")).toBeNull();
  });
});

describe("A chat on another computer's engine", () => {
  it("says it keeps no threads, Desk reaching it with this computer's key", async () => {
    useChat.setState({ hubs: [{ ...HUB, label: "Studio Mac", machine: "m1" }] });
    await open(ordinary, BASE);
    expect(screen.getByRole("note").textContent).toBe(
      "Studio Mac keeps no threads: Desk reaches it with this computer’s key, and a hub keeps threads only for a person signed in to it.",
    );
  });
});
