// A boss's old work channels, end to end against a fake hub that still runs
// them: Desk's own client over the hub's routes. Wren, on a paired hub,
// runs one conversation with a channel for each piece of work. Desk shows
// no Work column: each channel is a thread in the Threads view, named by
// its work, marked by what it waits on, counting what's unread in it, its
// archived ones too; Open on main's pointer shows it there; writing in it
// goes to that channel alone; Stop and Resume work on it; and its marks
// follow the hub without a push. A hub that retired its channels lists them
// as plain threads, with nothing of a channel left: by their work's names
// and what's unread in them where it lists the retired ones, read-only.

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
const { useBossStates, useBossUpdatesOf, useBossWorks } = await import("./bossState");
const { Rooms } = await import("./Rooms");
const { followHubs } = await import("../hubs/follow");
const { ThreadsDock, useThreadPanel, useThreadsLayout } = await import("../threads/ThreadsView");
const { useThreads } = await import("../threads/store");
const { forgetEnded } = await import("../threads/oldChannels");

Element.prototype.scrollIntoView = () => {};

const KEY = "dw/wren";
const TODAY = ["desk.place", "desk.stream", "desk.queue", "desk.client_ids", "desk.dm_threads", "desk.thread_starts", "boss.work_channels", "boss.channel_resume", "desk.reads"];
const RETIRED = [...TODAY, "boss.threads_are_helpers"];
const LISTS_RETIRED = [...RETIRED, "boss.retired_channels"];

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

interface Channel {
  conversation: string;
  item: string | null;
  helps?: string | null;
  name?: string | null;
  anchor: string;
  title: string;
  channel_state: "open" | "done" | "archived";
  needs: number;
  running: boolean;
  replies?: number;
  last_at?: string | null;
  paused?: string | null;
  unread?: { count: number; for_you: number; first: string | null; last: { at: string; message_id: string } | null; capped: boolean } | null;
}

const UNREAD = { count: 2, for_you: 1, first: "m-1", last: { at: "2026-12-19T09:30:00Z", message_id: "m-2" }, capped: false };
const READ = { count: 0, for_you: 0, first: null, last: null, capped: false };

/** Work channel `c` as a hub that retired it lists it: its work main's
 *  again, archived, saying when. */
const retiredOf = (c: Channel) => ({ ...c, item: null, handle: null, channel_state: "archived", needs: 0, running: false, paused: null, retired_at: "2026-12-20T08:00:00Z" });

/** Wren's hub, as far as its conversation, its threads and its work
 *  channels go: one that still runs channels, or (`retired`) one that
 *  retired them, listing only its helpers. */
class FakeHub {
  asked: string[] = [];
  retired = false;
  /** What the next ended-channel read waits for, where it is held. */
  held: Promise<void> | null = null;
  /** The retired ones can't be read. */
  failRetired = false;
  /** The archived ones can't be read. */
  failArchived = false;
  channels: Channel[] = [
    { conversation: "c-1", item: "i-1", anchor: "row-1", title: "Billing export", channel_state: "open", needs: 0, running: false, replies: 2, last_at: "2026-12-19T09:30:00Z", unread: UNREAD },
    { conversation: "c-2", item: "i-2", anchor: "row-2", title: "Friday's release", channel_state: "open", needs: 1, running: false, replies: 1, last_at: "2026-12-19T09:10:00Z", unread: READ },
    { conversation: "c-3", item: "i-3", anchor: "row-3", title: "Flaky deploys", channel_state: "open", needs: 0, running: false, paused: "failing", replies: 1, last_at: "2026-12-19T08:50:00Z", unread: READ },
    { conversation: "c-4", item: "i-4", anchor: "row-4", title: "Old invoices", channel_state: "archived", needs: 0, running: false, replies: 3, last_at: "2026-12-12T08:00:00Z", unread: READ },
  ];
  history = [
    { id: "k0", from: "assistant", text: "Morning. Two pieces of work are going.", at: "2026-12-19T09:00:00Z" },
    { id: "p1", from: "assistant", text: "#Friday's release · asks you something", at: "2026-12-19T09:10:00Z", mark: { pointer: { conversation: "c-2", updates: 1 } } },
  ];
  threads: Record<string, unknown[]> = {
    "desk:thread:row-1": [{ id: "t1", from: "agent", text: "The export is half done.", at: "2026-12-19T09:30:00Z" }],
  };
  /** The threads `/threads` lists, as an older hub does. */
  listed = [{ parent: "row-1", replies: 4, last_at: "2026-12-19T09:30:00Z", authors: ["agent"], working: false }];

  fetch = async (input: string, init?: RequestInit): Promise<Response> => {
    const url = new URL(input);
    const method = init?.method ?? "GET";
    const path = url.pathname;
    this.asked.push(`${method} ${path}${url.searchParams.get("archived") ? "?archived" : ""}${url.searchParams.get("retired") ? "?retired" : ""}`);
    if (path === "/api/desk/boss/wren/state") return json({ runtime: "conversation", conversations: [] });
    if (path === "/api/desk/boss/wren/updates") return json({ settings: { channels: "on" }, preset: null, options: [], nextRoundup: null, held: { roundup: 0, kept: 0, needsYou: 0 }, quietNow: false, store: "person" });
    if (path === "/api/desk/conversations/wren/channels" && method === "GET") {
      const archived = !!url.searchParams.get("archived");
      if (archived && this.failArchived && !this.retired) return json({ error: "unavailable" }, 503);
      const held = archived ? this.held : null;
      if (held) {
        this.held = null;
        await held;
        return json({ conversations: [{ channels: this.channels.filter((c) => c.channel_state === "archived") }] });
      }
      if (this.retired && url.searchParams.get("retired") && this.failRetired) return json({ error: "unavailable" }, 503);
      if (this.retired && url.searchParams.get("retired")) return json({ conversations: [{ channels: this.channels.filter((c) => c.item).map(retiredOf) }] });
      const shown = this.channels.filter((c) => (this.retired ? c.helps : archived || c.channel_state !== "archived"));
      return json({ conversations: [{ channels: shown }] });
    }
    const act = /^\/api\/desk\/conversations\/wren\/channels\/([^/]+)\/(stop|resume)$/.exec(path);
    if (act && method === "POST") {
      const was = this.channels.find((c) => c.conversation === act[1]);
      this.channels = this.channels.map((c) => (c.conversation === act[1] ? { ...c, paused: act[2] === "stop" ? "stop" : null, running: false } : c));
      return json(act[2] === "stop" ? {} : { conversation: act[1], resumed: was?.paused ?? null });
    }
    if (path === "/api/desk/conversations/wren/threads") return json({ threads: this.listed });
    if (path.startsWith("/api/desk/boss/")) return json({ error: "Not Found" }, 404);
    if (path === "/api/desk/conversations/wren/read" && method === "PUT") return json({});
    if (path === "/api/desk/conversations/wren") {
      const channel = url.searchParams.get("channel");
      return json({ messages: channel?.startsWith("desk:thread:") ? (this.threads[channel] ?? []) : this.history, more: false });
    }
    return json({ error: "Not Found" }, 404);
  };
}

let hub: FakeHub;

/** The live link of conversation `channel` ("desk:thread:<anchor>"), or main's. */
const linkOf = (channel?: string) =>
  FakeSocket.opened.find((s) => s.url.includes("wren") && (channel ? s.query.get("channel") === channel : !s.query.get("channel")?.startsWith("desk:thread:")));

const connect = async (s: InstanceType<typeof FakeSocket>, features: string[]) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0));
    s.receive({ type: "connected", session_id: `s-${s.query.get("channel") ?? "main"}`, features });
  });

function Stage() {
  const thread = useThreadPanel();
  return (
    <>
      <ThreadsDock layout={useThreadsLayout(thread ? 1 : 0)} />
      <Rooms />
      {thread?.element}
    </>
  );
}

/** Desk open on Wren's DM, its hub saying `features`, the Threads view open. */
const opened = async (features = TODAY) => {
  render(<Stage />);
  act(() => useChat.getState().openDm(KEY));
  await vi.waitFor(() => expect(linkOf()).toBeDefined());
  await connect(linkOf()!, features);
  act(() => useThreads.setState({ open: true }));
  await vi.waitFor(() => expect(screen.getByText("Morning. Two pieces of work are going.")).toBeTruthy());
};

const list = () => screen.getByRole("region", { name: "Threads" });
const rowNamed = (name: RegExp) => within(list()).getByRole("button", { name });

const fresh = useThreads.getState();
beforeEach(() => {
  hub = new FakeHub();
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("fetch", vi.fn(hub.fetch));
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
  FakeSocket.reset();
  kept.state.clear();
  forgetEnded();
  useThreads.setState(fresh, true);
  useBossStates.setState({}, true);
  useBossUpdatesOf.setState({}, true);
  useBossWorks.setState({}, true);
  useDesk.setState({ view: "rooms", activeRoom: null, inbox: false, hub: null, detached: false });
  for (const key of Object.keys(useChat.getState().conversations)) useChat.getState().forget(key);
  useChat.setState({
    hubs: [{ id: "dw", label: "Driftwerk", url: "https://dw.example.com", local: false, revision: "t" }],
    roster: [{ hubId: "dw", id: "wren", name: "Wren", model: null, provider: null, isDefault: false }],
    rosterRead: true,
    queues: {},
    histories: {},
    starting: {},
    channels: {},
    hubFeatures: {},
  });
  useSettings.setState({ loaded: false, threadReplies: [] });
  useUi.setState({ dmThreads: {} });
  useReads.setState({ local: {}, dms: {}, loaded: true });
});
afterEach(() => {
  followHubs([]);
  cleanup();
  vi.unstubAllGlobals();
});

describe("a boss's old work channels, end to end", () => {
  it("lists each as a thread, named, marked and counted, its archived ones too, with no Work column", async () => {
    await opened();
    expect(screen.queryByRole("complementary", { name: "Wren’s work" })).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Work channels" })).toBeNull();
    await vi.waitFor(() => expect(rowNamed(/^Billing export, 1 unread, Old channel$/)).toBeTruthy());
    expect(rowNamed(/^Friday's release, Needs you, Old channel$/)).toBeTruthy();
    expect(rowNamed(/^Flaky deploys, Stopped, Old channel$/)).toBeTruthy();
    await vi.waitFor(() => expect(rowNamed(/^Old invoices, Done, Old channel$/)).toBeTruthy());
    expect(hub.asked.filter((a) => a.endsWith("/channels?archived"))).toHaveLength(1);
    expect(within(screen.getByRole("tablist", { name: "Which threads" })).getByRole("tab", { name: /Needs you/ })).toBeTruthy();
  });

  it("opens one from main's pointer, takes your words in it alone, and keeps the reopening words in its box", async () => {
    hub.channels = hub.channels.map((c) => (c.conversation === "c-2" ? { ...c, paused: "stop" } : c));
    await opened();
    await vi.waitFor(() => expect(document.querySelector('[data-message-id="p1"] .ptr-open')).not.toBeNull());
    fireEvent.click(document.querySelector('[data-message-id="p1"] .ptr-open')!);
    expect(useThreads.getState().selected).toEqual({ kind: "dm", hub: "dw", agent: "wren", parent: "row-2" });
    const pane = await screen.findByRole("complementary", { name: "Thread Friday's release" });
    await vi.waitFor(() => expect(linkOf("desk:thread:row-2")).toBeDefined());
    const release = linkOf("desk:thread:row-2")!;
    await connect(release, TODAY);
    const box = within(pane).getByRole("textbox", { name: "Message #Friday's release" });
    expect(box.getAttribute("placeholder")).toBe("Writing here resumes the channel");
    fireEvent.change(box, { target: { value: "ship it on Monday" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await vi.waitFor(() => expect(release.chats).toHaveLength(1));
    expect(release.chats[0]).toMatchObject({ content: "ship it on Monday" });
    expect(linkOf()!.chats).toHaveLength(0);
    expect(within(pane).queryByRole("checkbox", { name: /also/i })).toBeNull();
    expect(document.querySelector('[data-message-id="p1"] .ptr-open')).toBeNull();
  });

  it("opens an archived one as a channel, its box saying writing reopens it", async () => {
    await opened();
    await vi.waitFor(() => expect(rowNamed(/^Old invoices, Done, Old channel$/)).toBeTruthy());
    fireEvent.click(rowNamed(/^Old invoices/));
    const pane = await screen.findByRole("complementary", { name: "Thread Old invoices" });
    const box = within(pane).getByRole("textbox", { name: "Message #Old invoices" });
    expect(box.getAttribute("placeholder")).toBe("Writing here reopens the channel");
    expect(within(pane).queryByRole("checkbox", { name: /also/i })).toBeNull();
    expect(within(pane).queryByRole("button", { name: "Stop" })).toBeNull();
  });

  it("keeps one archived meanwhile, reading the archived ones again", async () => {
    hub.listed = [];
    await opened();
    await vi.waitFor(() => expect(rowNamed(/^Billing export, 1 unread, Old channel$/)).toBeTruthy());
    hub.channels = hub.channels.map((c) => (c.conversation === "c-1" ? { ...c, channel_state: "archived" } : c));
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    await vi.waitFor(() => expect(hub.asked.filter((a) => a.endsWith("/channels?archived"))).toHaveLength(2));
    await vi.waitFor(() => expect(rowNamed(/^Billing export, 1 unread, Done, Old channel$/)).toBeTruthy());
  });

  it("stops one at work and resumes one that kept failing, saying why it waits, from its thread", async () => {
    hub.channels = hub.channels.map((c) => (c.conversation === "c-1" ? { ...c, running: true } : c));
    await opened();
    await vi.waitFor(() => expect(rowNamed(/^Billing export, 1 unread, Running/)).toBeTruthy());
    fireEvent.click(rowNamed(/^Billing export/));
    const billing = await screen.findByRole("complementary", { name: "Thread Billing export" });
    await act(async () => fireEvent.click(within(billing).getByRole("button", { name: "Stop" })));
    await vi.waitFor(() => expect(hub.asked).toContain("POST /api/desk/conversations/wren/channels/c-1/stop"));
    await vi.waitFor(() => expect(rowNamed(/^Billing export, 1 unread, Stopped/)).toBeTruthy());

    fireEvent.click(rowNamed(/^Flaky deploys/));
    const flaky = await screen.findByRole("complementary", { name: "Thread Flaky deploys" });
    expect(within(flaky).getByText("Paused · its turns kept failing.")).toBeTruthy();
    await act(async () => fireEvent.click(within(flaky).getByRole("button", { name: "Resume" })));
    await vi.waitFor(() => expect(hub.asked).toContain("POST /api/desk/conversations/wren/channels/c-3/resume"));
    await vi.waitFor(() => expect(within(list()).queryByRole("button", { name: /^Flaky deploys, Stopped/ })).toBeNull());
    expect(screen.queryByRole("status", { name: /stays paused/ })).toBeNull();
  });

  it("follows a channel's question as its hub reads it again, pushed or not", async () => {
    await opened();
    await vi.waitFor(() => expect(rowNamed(/^Billing export, 1 unread, Old channel$/)).toBeTruthy());
    hub.channels = hub.channels.map((c) => (c.conversation === "c-1" ? { ...c, needs: 1 } : c));
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    await vi.waitFor(() => expect(rowNamed(/^Billing export, 1 unread, Needs you/)).toBeTruthy());

    followHubs(useChat.getState().hubs);
    await vi.waitFor(() => expect(FakeSocket.find("/ws/desk")).toBeDefined());
    const link = FakeSocket.find("/ws/desk")!;
    await act(async () => link.receive({ type: "hello", features: ["desk.deliveries", "desk.channels"] }));
    hub.channels = hub.channels.map((c) => (c.conversation === "c-1" ? { ...c, needs: 0, running: true } : c));
    await act(async () => link.receive({ type: "channels_changed", agent_id: "wren", channel: "desk:thread:row-1" }));
    await vi.waitFor(() => expect(rowNamed(/^Billing export, 1 unread, Running/)).toBeTruthy());
  });

  it("lists a retired hub's channels as plain threads, with no Stop of a channel", async () => {
    hub.retired = true;
    await opened(RETIRED);
    await vi.waitFor(() => expect(within(list()).getAllByRole("button", { name: /Wren’s DM$/ }).length).toBeGreaterThan(0));
    expect(within(list()).queryByRole("button", { name: /Old channel/ })).toBeNull();
    fireEvent.click(within(list()).getAllByRole("button", { name: /Wren’s DM$/ })[0]!);
    const pane = await screen.findByRole("complementary", { name: /^Thread / });
    expect(within(pane).queryByRole("button", { name: "Stop" })).toBeNull();
    expect(within(pane).getByRole("textbox", { name: /Reply in thread/ })).toBeTruthy();
    expect(hub.asked.filter((a) => a.endsWith("?retired"))).toEqual([]);
  });

  it("lists a retired hub's old channels by name and unread where it lists them, each a plain thread its pointer opens", async () => {
    hub.retired = true;
    await opened(LISTS_RETIRED);
    await vi.waitFor(() => expect(rowNamed(/^Billing export, 1 unread, Old channel$/)).toBeTruthy());
    expect(rowNamed(/^Friday's release, Old channel$/)).toBeTruthy();
    expect(rowNamed(/^Old invoices, Old channel$/)).toBeTruthy();
    expect(hub.asked.filter((a) => a.endsWith("?retired"))).toHaveLength(1);
    expect(within(screen.getByRole("tablist", { name: "Which threads" })).queryByRole("tab", { name: /Needs you/ })).toBeNull();

    fireEvent.click(rowNamed(/^Billing export/));
    const billing = await screen.findByRole("complementary", { name: "Thread Billing export" });
    expect(within(billing).queryByRole("button", { name: "Stop" })).toBeNull();
    expect(within(billing).queryByRole("button", { name: "Resume" })).toBeNull();
    const box = within(billing).getByRole("textbox", { name: /Reply in thread/ });
    expect(box.getAttribute("placeholder")).not.toMatch(/reopens|resumes/);

    await vi.waitFor(() => expect(document.querySelector('[data-message-id="p1"] .ptr-open')?.textContent).toBe("Open"));
    fireEvent.click(document.querySelector('[data-message-id="p1"] .ptr-open')!);
    expect(useThreads.getState().selected).toEqual({ kind: "dm", hub: "dw", agent: "wren", parent: "row-2" });
  });

  it("reads the retired ones once its hub lists them, mid-session", async () => {
    hub.retired = true;
    await opened(RETIRED);
    await vi.waitFor(() => expect(within(list()).getAllByRole("button", { name: /Wren’s DM$/ }).length).toBeGreaterThan(0));
    expect(within(list()).queryByRole("button", { name: /Old channel/ })).toBeNull();
    await connect(linkOf()!, LISTS_RETIRED);
    await vi.waitFor(() => expect(rowNamed(/^Billing export, 1 unread, Old channel$/)).toBeTruthy());
    expect(hub.asked.filter((a) => a.endsWith("?retired"))).toHaveLength(1);
  });

  it("keeps the retired ones read once its hub lists them, though an older read of the archived ones ends after", async () => {
    let release = () => {};
    hub.held = new Promise<void>((r) => (release = r));
    await opened();
    hub.retired = true;
    await connect(linkOf()!, LISTS_RETIRED);
    await vi.waitFor(() => expect(rowNamed(/^Billing export, 1 unread, Old channel$/)).toBeTruthy());
    await act(async () => release());
    await act(async () => new Promise((r) => setTimeout(r, 0)));
    expect(rowNamed(/^Billing export, 1 unread, Old channel$/)).toBeTruthy();
    expect(within(list()).queryByRole("button", { name: /Done, Old channel$/ })).toBeNull();
  });

  it("names a retired channel's thread by the helper it became, else by its work, keeping what's unread", async () => {
    hub.retired = true;
    await opened(LISTS_RETIRED);
    await vi.waitFor(() => expect(rowNamed(/^Billing export, 1 unread, Old channel$/)).toBeTruthy());
    const helping = (conversation: string, name: string | null) =>
      (hub.channels = hub.channels.map((c) => (c.conversation === conversation ? { ...c, item: null, helps: c.anchor, name, channel_state: "open" as const, needs: 0, running: true } : c)));
    helping("c-1", "Export helper");
    helping("c-2", null);
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    await vi.waitFor(() => expect(rowNamed(/^Export helper, 1 unread, Running, Wren’s DM$/)).toBeTruthy());
    expect(rowNamed(/^Friday's release, Running, Wren’s DM$/)).toBeTruthy();
    expect(within(list()).queryByRole("button", { name: /^Billing export/ })).toBeNull();
  });

  it("keeps the archived ones shown while reading them again fails", async () => {
    hub.listed = [];
    await opened();
    await vi.waitFor(() => expect(rowNamed(/^Old invoices, Done, Old channel$/)).toBeTruthy());
    hub.failArchived = true;
    const archive = async (conversation: string, reads: number) => {
      hub.channels = hub.channels.map((c) => (c.conversation === conversation ? { ...c, channel_state: "archived" as const } : c));
      await act(async () => document.dispatchEvent(new Event("visibilitychange")));
      await vi.waitFor(() => expect(hub.asked.filter((a) => a.endsWith("/channels?archived"))).toHaveLength(reads));
    };
    await archive("c-1", 2);
    await archive("c-2", 3);
    await act(async () => new Promise((r) => setTimeout(r, 0)));
    expect(rowNamed(/^Old invoices, Done, Old channel$/)).toBeTruthy();
  });

  it("clears what it read of the archived ones when its hub retires them, though the retired ones can't be read", async () => {
    await opened();
    await vi.waitFor(() => expect(rowNamed(/^Old invoices, Done, Old channel$/)).toBeTruthy());
    hub.retired = true;
    hub.failRetired = true;
    await connect(linkOf()!, LISTS_RETIRED);
    await vi.waitFor(() => expect(hub.asked.filter((a) => a.endsWith("?retired"))).toHaveLength(1));
    await vi.waitFor(() => expect(within(list()).queryByRole("button", { name: /^Old invoices/ })).toBeNull());
  });
});
