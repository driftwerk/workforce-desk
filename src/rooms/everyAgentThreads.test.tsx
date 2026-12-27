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

/** The hub: `lead` runs as one conversation; every DM holds `said`. */
const serve = () =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const path = new URL(url).pathname;
      if (path === "/api/desk/boss/lead/state" || path === "/api/desk/boss/lead/work") return json({ runtime: "conversation", conversations: [] });
      if (path.startsWith("/api/desk/boss/")) return json({ error: "Not Found" });
      if (path.endsWith("/channels")) return json({ channels: [] });
      if (path.endsWith("/threads")) return json({ threads: [] });
      return json({ messages: String(url).includes("channel=") ? [] : [{ id: "k0", from: "assistant", text: said, at: "2026-12-01T09:00:00Z" }], more: false });
    }),
  );

const open = async (agent: typeof ordinary, features: string[] | null) => {
  serve();
  render(<Rooms />);
  act(() => useChat.getState().openDm(`acme/${agent.id}`));
  await vi.waitFor(() => expect(FakeSocket.find("/ws", agent.id, "desk")).toBeDefined());
  if (features)
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
      FakeSocket.find("/ws", agent.id, "desk")!.receive({ type: "connected", session_id: `s-${agent.id}`, features });
    });
  await vi.waitFor(() => expect(screen.getByText(said)).toBeTruthy());
};

const actionsOf = (text: string) => screen.getByText(text).closest(".room-msg")?.querySelector(".msg-actions")?.textContent ?? "";

beforeEach(() => {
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
    expect(actionsOf(said)).toContain("Reply in thread");
    act(() => fireEvent.click(screen.getByRole("button", { name: "Reply in thread" })));
    expect(useUi.getState().dmThreads[`acme/${agent.id}`]).toBe("k0");
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("offers Always reply in a thread", async () => {
    await open(agent, THREADS);
    fireEvent.click(screen.getByRole("button", { name: `More for ${agent.name}` }));
    expect(screen.getByRole("menuitemcheckbox", { name: /Always reply in a thread/ })).toBeTruthy();
  });

  it("says its hub can't keep threads yet where it is older, and offers none", async () => {
    await open(agent, OLDER);
    expect(screen.getByRole("note").textContent).toBe("Acme can’t keep threads yet: they come with a newer hub.");
    expect(actionsOf(said)).not.toContain("Reply in thread");
  });

  it("says why where its hub keeps no conversations for threads", async () => {
    await open(agent, BASE);
    expect(screen.getByRole("note").textContent).toBe("Acme can’t keep threads: a hub keeps them only in Postgres, for a person signed in to it.");
    expect(actionsOf(said)).not.toContain("Reply in thread");
  });

  it("starts threads while it connects, where its hub is known to keep them", async () => {
    useChat.getState().learnFeatures("acme", new Set(THREADS));
    await open(agent, null);
    expect(actionsOf(said)).toContain("Reply in thread");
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
