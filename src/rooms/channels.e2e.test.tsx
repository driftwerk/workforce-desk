// A boss's work channels, end to end against a fake hub: Desk's own client
// over the hub's routes, kept as the hub keeps them. Allan, on a paired
// hub, runs one conversation with a channel for each piece of work. The
// person opens one from the Work list and writes in it, which goes to that
// channel alone while main stays as it was; marks it done; then turns
// channels off in Allan's Settings, and "Always reply in a thread" (chosen
// before) comes back to the chat. Over the hub link, a channel turning on
// its own is heard at once, each row counts what's unread in it, and one
// paused for failing turns is resumed on its own.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeSocket } from "../testing/sockets";

const kept = vi.hoisted(() => ({ state: new Map<string, unknown>() }));
vi.mock("../restore/boot", () => ({
  deskState: {
    get: (k: string) => kept.state.get(k),
    set: (k: string, v: unknown) => void kept.state.set(k, v),
    setSoon: (k: string, v: unknown) => void kept.state.set(k, v),
    remove: (k: string) => void kept.state.delete(k),
    watch: () => () => {},
    loaded: Promise.resolve(),
  },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve()) }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
  emitTo: vi.fn(() => Promise.resolve()),
}));
vi.mock("@tauri-apps/plugin-notification", () => ({}));
vi.mock("@workforce/rich", () => ({
  RichMarkdown: ({ text }: { text: string }) => text,
  RichHostProvider: ({ children }: { children: ReactNode }) => children,
}));

const { useChat } = await import("../chat/store");
const { useDesk } = await import("../hub/store");
const { useReads } = await import("../unread/reads");
const { useSettings } = await import("../settings/store");
const { useUi } = await import("../shell/ui");
const { useBossStates, useBossUpdatesOf, useBossWorks } = await import("./bossState");
const { Rooms } = await import("./Rooms");
const { followHubs } = await import("../hubs/follow");

Element.prototype.scrollIntoView = () => {};

const KEY = "dw/allan";
const FEATURES = ["desk.place", "desk.stream", "desk.queue", "desk.client_ids", "desk.dm_threads", "desk.thread_starts", "boss.work_channels", "boss.channel_resume", "desk.reads"];

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

interface Channel {
  conversation: string;
  item: string;
  anchor: string;
  title: string;
  channel_state: "open" | "done" | "archived";
  needs: number;
  running: boolean;
  paused?: string | null;
  unread?: { count: number; for_you: number; first: string | null; last: { at: string; message_id: string } | null; capped: boolean } | null;
}

/** Allan's hub, as far as his conversation and its work channels go. */
class FakeHub {
  asked: string[] = [];
  settings: Record<string, unknown> = { channels: "on", pointers: "line", move: "propose", max_parallel: 3, working_notes: "important" };
  channels: Channel[] = [
    { conversation: "c-1", item: "i-1", anchor: "row-1", title: "Billing export", channel_state: "open", needs: 0, running: false },
    { conversation: "c-2", item: "i-2", anchor: "row-2", title: "Friday's release", channel_state: "open", needs: 1, running: false },
  ];
  history = [{ id: "k0", from: "assistant", text: "Morning. Two pieces of work are going.", at: "2026-12-19T09:00:00Z" }];
  threads: Record<string, unknown[]> = {};
  reads: Record<string, unknown>[] = [];

  updates = () => ({
    settings: this.settings,
    preset: "balanced",
    options: ["needs_you_off", "stopped", "working_notes", "very_quiet", "channels"],
    nextRoundup: null,
    held: { roundup: 0, kept: 0, needsYou: 0 },
    quietNow: false,
    store: "person",
  });

  fetch = async (input: string, init?: RequestInit): Promise<Response> => {
    const url = new URL(input);
    const method = init?.method ?? "GET";
    const path = url.pathname;
    this.asked.push(`${method} ${path}`);
    if (path === "/api/desk/boss/allan/state") return json({ runtime: "conversation", conversations: [] });
    if (path === "/api/desk/boss/allan/updates" && method === "GET") return json(this.updates());
    if (path === "/api/desk/boss/allan/updates" && method === "PUT") {
      this.settings = { ...this.settings, ...(JSON.parse(String(init!.body)) as Record<string, unknown>) };
      return json(this.updates());
    }
    if (path === "/api/desk/conversations/allan/channels" && method === "GET")
      return json({ conversations: [{ channels: this.settings.channels === "on" ? this.channels.filter((c) => c.channel_state !== "archived") : [] }] });
    const state = /^\/api\/desk\/conversations\/allan\/channels\/([^/]+)\/state$/.exec(path);
    if (state && method === "POST") {
      const { state: next } = JSON.parse(String(init!.body)) as { state: Channel["channel_state"] };
      this.channels = this.channels.map((c) => (c.conversation === state[1] ? { ...c, channel_state: next } : c));
      return json({ conversation: state[1], state: next });
    }
    const resume = /^\/api\/desk\/conversations\/allan\/channels\/([^/]+)\/resume$/.exec(path);
    if (resume && method === "POST") {
      const lifted = this.channels.find((c) => c.conversation === resume[1])?.paused ?? null;
      this.channels = this.channels.map((c) => (c.conversation === resume[1] ? { ...c, paused: null } : c));
      return json({ conversation: resume[1], resumed: lifted });
    }
    if (path.endsWith("/threads")) return json({ threads: [] });
    if (path.startsWith("/api/desk/boss/")) return json({ error: "Not Found" }, 404);
    if (path === "/api/desk/conversations/allan/read" && method === "PUT") {
      this.reads.push(JSON.parse(String(init!.body)) as Record<string, unknown>);
      return json({});
    }
    if (path === "/api/desk/conversations/allan") {
      const channel = url.searchParams.get("channel");
      return json({ messages: channel?.startsWith("desk:thread:") ? (this.threads[channel] ?? []) : this.history, more: false });
    }
    return json({ error: "Not Found" }, 404);
  };
}

let hub: FakeHub;

/** The live link of conversation `channel` ("desk:thread:<anchor>"), or main's. */
const linkOf = (channel?: string) =>
  FakeSocket.opened.find((s) => s.url.includes("allan") && (channel ? s.query.get("channel") === channel : !s.query.get("channel")?.startsWith("desk:thread:")));

const connect = async (s: InstanceType<typeof FakeSocket>) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0));
    s.receive({ type: "connected", session_id: `s-${s.query.get("channel") ?? "main"}`, features: FEATURES });
  });

beforeEach(() => {
  hub = new FakeHub();
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("fetch", vi.fn(hub.fetch));
  FakeSocket.reset();
  kept.state.clear();
  useBossStates.setState({}, true);
  useBossUpdatesOf.setState({}, true);
  useBossWorks.setState({}, true);
  useDesk.setState({ view: "rooms", activeRoom: null, inbox: false, hub: null });
  for (const key of Object.keys(useChat.getState().conversations)) useChat.getState().forget(key);
  useChat.setState({
    hubs: [{ id: "dw", label: "Driftwerk", url: "https://dw.example.com", local: false, revision: "t" }],
    roster: [{ hubId: "dw", id: "allan", name: "Allan", model: null, provider: null, isDefault: false }],
    rosterRead: true,
    queues: {},
    histories: {},
    starting: {},
    channels: {},
    hubFeatures: {},
  });
  useSettings.setState({ loaded: false, threadReplies: [KEY] });
  useUi.setState({ dmThreads: {}, channels: {}, workDoneOpen: {} });
  useReads.setState({ local: {}, dms: {}, loaded: true });
});
afterEach(() => {
  followHubs([]);
  cleanup();
  vi.unstubAllGlobals();
});

describe("a boss's work channels, end to end", () => {
  it("lists them, takes your words in the one open alone, marks it done, and gives way to threads once they're off", async () => {
    render(<Rooms />);
    act(() => useChat.getState().openDm(KEY));
    await vi.waitFor(() => expect(linkOf()).toBeDefined());
    await connect(linkOf()!);
    await vi.waitFor(() => expect(screen.getByText("Morning. Two pieces of work are going.")).toBeTruthy());

    // The Work list, and main's composer: no thread started on each message.
    const work = await screen.findByRole("complementary", { name: "Allan’s work" });
    await vi.waitFor(() => expect(within(work).getByRole("button", { name: /Billing export/ })).toBeTruthy());
    expect(within(within(work).getByRole("group", { name: "Needs you" })).getByRole("button", { name: /Friday's release/ })).toBeTruthy();
    expect(screen.getByPlaceholderText("Message Allan")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "More for Allan" }));
    expect(screen.queryByRole("menuitemcheckbox", { name: /Always reply in a thread/ })).toBeNull();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });

    // Open Billing export and write in it: its own link takes it, main's none.
    fireEvent.click(within(work).getByRole("button", { name: /Billing export/ }));
    expect(screen.getByRole("heading", { name: "Billing export" })).toBeTruthy();
    await vi.waitFor(() => expect(linkOf("desk:thread:row-1")).toBeDefined());
    const billing = linkOf("desk:thread:row-1")!;
    await connect(billing);
    const box = screen.getByRole("textbox", { name: "Message #Billing export" });
    fireEvent.change(box, { target: { value: "how far along is it?" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await vi.waitFor(() => expect(billing.chats).toHaveLength(1));
    expect(billing.chats[0]).toMatchObject({ content: "how far along is it?" });
    expect(linkOf()!.chats).toHaveLength(0);

    // Done: the hub keeps it so, and the Work list shows it done.
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Mark done" })));
    await vi.waitFor(() => expect(hub.asked).toContain("POST /api/desk/conversations/allan/channels/c-1/state"));
    expect(hub.channels.find((c) => c.conversation === "c-1")?.channel_state).toBe("done");
    await vi.waitFor(() => expect(within(work).getByRole("button", { name: /Done/ })).toBeTruthy());

    // Channels off in Allan's Settings: the hub is told, and threads come back.
    fireEvent.click(screen.getByRole("button", { name: "Allan · Main" }));
    fireEvent.click(screen.getByRole("tab", { name: "Settings" }));
    const channels = await screen.findByRole("switch", { name: "A channel for each piece of work" });
    expect(channels.getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByRole("switch", { name: "Always reply in a thread" })).toBeNull();
    await act(async () => fireEvent.click(channels));
    await vi.waitFor(() => expect(hub.settings.channels).toBe("off"));
    expect(await screen.findByRole("switch", { name: "Always reply in a thread" })).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Chat" }));
    await vi.waitFor(() => expect(screen.getByPlaceholderText("Start a thread with Allan")).toBeTruthy());
  });

  it("hears a channel turn on its own over the hub link, counts what's unread in each, and resumes one that kept failing", async () => {
    hub.channels = [
      { ...hub.channels[0]!, unread: { count: 2, for_you: 1, first: "m-1", last: { at: "2026-12-19T09:30:00Z", message_id: "m-2" }, capped: false } },
      { ...hub.channels[1]!, needs: 0, paused: "failing" },
    ];
    render(<Rooms />);
    act(() => useChat.getState().openDm(KEY));
    await vi.waitFor(() => expect(linkOf()).toBeDefined());
    await connect(linkOf()!);
    const work = await screen.findByRole("complementary", { name: "Allan’s work" });
    const billing = () => within(work).getByRole("button", { name: /Billing export/ });
    await vi.waitFor(() => expect(within(billing()).getByTitle("2 unread")).toBeTruthy());

    // The hub link says it pushes; Billing export begins a turn by itself.
    followHubs(useChat.getState().hubs);
    await vi.waitFor(() => expect(FakeSocket.find("/ws/desk")).toBeDefined());
    const link = FakeSocket.find("/ws/desk")!;
    await act(async () => link.receive({ type: "hello", features: ["desk.deliveries", "desk.channels"] }));
    hub.channels = hub.channels.map((c) => (c.conversation === "c-1" ? { ...c, running: true } : c));
    await act(async () => link.receive({ type: "channels_changed", agent_id: "allan", channel: "desk:thread:row-1" }));
    await vi.waitFor(() => expect(billing().textContent).toContain("thinking"));

    // Friday's release kept failing: Resume lifts that, on its own.
    fireEvent.click(within(work).getByRole("button", { name: /Friday's release/ }));
    expect(within(work).getByRole("button", { name: /Friday's release/ }).textContent).toContain("its turns kept failing");
    fireEvent.click(screen.getByRole("button", { name: "More for #Friday's release" }));
    await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: "Resume" })));
    await vi.waitFor(() => expect(hub.asked).toContain("POST /api/desk/conversations/allan/channels/c-2/resume"));
    expect(hub.channels.find((c) => c.conversation === "c-2")?.paused).toBeNull();
    await vi.waitFor(() => expect(within(work).getByRole("button", { name: /Friday's release/ }).textContent).not.toContain("failing"));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("writes how far you've read a channel on its hub, on its thread, as you read it", async () => {
    hub.threads["desk:thread:row-1"] = [{ id: "t1", from: "agent", text: "The export is half done.", at: "2026-12-19T09:20:00Z" }];
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(private readonly seen: IntersectionObserverCallback) {}
        observe(el: Element) {
          queueMicrotask(() => this.seen([{ target: el, isIntersecting: true, intersectionRatio: 1 } as unknown as IntersectionObserverEntry], this as unknown as IntersectionObserver));
        }
        disconnect() {}
      },
    );
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    render(<Rooms />);
    act(() => useChat.getState().openDm(KEY));
    await vi.waitFor(() => expect(linkOf()).toBeDefined());
    await connect(linkOf()!);
    const work = await screen.findByRole("complementary", { name: "Allan’s work" });
    await vi.waitFor(() => expect(within(work).getByRole("button", { name: /Billing export/ })).toBeTruthy());
    fireEvent.click(within(work).getByRole("button", { name: /Billing export/ }));
    await vi.waitFor(() => expect(screen.getByText("The export is half done.")).toBeTruthy());
    await vi.waitFor(() => expect(hub.reads).toContainEqual(expect.objectContaining({ channel: "desk:thread:row-1", at: "2026-12-19T09:20:00Z", message: "t1" })), {
      timeout: 2_000,
    });
  });
});
