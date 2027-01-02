import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACME, ticket } from "../board/testing";
import { useBoard } from "../board/store";
import { useChat } from "../chat/store";
import { FEATURES } from "../chat/types";
import { useHubLayout } from "../groups/hubLayout";
import { useMachineSessions } from "../groups/machines";
import { useMachines } from "../hub/engines";
import { useDesk } from "../hub/store";
import type { MemoryHit, MemorySearch, Ticket } from "../hub/types";
import { lined } from "../line/testing";
import { useUi } from "../shell/ui";
import { useThreads } from "../threads/store";
import { FOUND_DEADLINE_MS } from "../threads/found";
import { NEAR, ticketRow } from "./everything";
import { DEBOUNCE_MS } from "./search";
import { SearchMemory } from "./SearchMemory";
import { settingsOf } from "./testing";

// ⌘K asks every place Desk keeps things, in one list: tickets, Desk's
// conversation and the threads on this computer's hub, sessions by name, and
// memory. What's typed is found where it is, the nearest first.

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve()) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})), emitTo: vi.fn(() => Promise.resolve()) }));

/** What the hub's DM and thread searches answer, and what they were asked. */
const chat = vi.hoisted(() => ({ dm: [] as unknown[], dmMore: false, threads: [] as unknown[], status: 200, asked: [] as string[] }));
vi.mock("../hub/net", async (orig) => ({
  ...(await orig<typeof import("../hub/net")>()),
  pairedHub: () => ({
    fetch: async (_method: string, url: string) => {
      chat.asked.push(url);
      const body = url.includes("/threads/search") ? { threads: chat.threads, more: false } : url.includes("/search?") ? { matches: chat.dm, more: chat.dmMore } : { messages: [], more: false };
      return new Response(JSON.stringify(body), { status: url.includes("/search") ? chat.status : 200 });
    },
    socket: () => {
      throw new Error("no sockets here");
    },
  }),
}));

const NOW = new Date("2027-01-02T10:25:00Z");
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

const hit = (more: Partial<MemoryHit> = {}): MemoryHit => ({
  session: "s-release",
  group: null,
  project: "/work/release",
  at: ago(5),
  asker: "person",
  ask: "",
  answer: "Ship the release on Friday.",
  compaction: false,
  kind: "decision",
  notedByDesk: true,
  confirmed: false,
  superseded: false,
  name: "release",
  engine: "claude",
  groupName: null,
  ...more,
});

const CHECKLIST = ticket(305, { title: "[Northwind] Go-live checklist: agree it and send it", body: "Work through it with them.", updatedAt: ago(22) });
const MENTIONS = ticket(7, { title: "Order new chairs", body: "Northwind asked for the checklist of chairs.", updatedAt: ago(1) });
const SAID = { id: "m-list", from: "user", at: ago(30), excerpt: "Can you draft the Northwind go-live checklist?" };

let memory: MemorySearch;
let tickets = [CHECKLIST];
const hub = {
  searchMemory: vi.fn(async () => memory),
  searchTickets: vi.fn(async (_q: string) => tickets),
  memorySettings: vi.fn(async () => settingsOf()),
  sessionMemory: vi.fn(async () => null),
  ticket: vi.fn(async () => CHECKLIST),
};

const settle = async (ms = DEBOUNCE_MS) => {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
  for (let i = 0; i < 5; i++) await act(async () => {});
};
const rows = () => [...document.querySelectorAll<HTMLElement>(".memory-result")];
const said = () => rows().map((r) => r.textContent ?? "");
/** Each row's first words: what it is. */
const kinds = () => rows().map((r) => r.querySelector(".memory-result-line")!.textContent!.split(" · ")[0]);
const field = () => screen.getByRole("combobox", { name: /^Search/ });
const search = async (q: string) => {
  fireEvent.change(field(), { target: { value: q } });
  await settle();
};
const open = async () => {
  const onClose = vi.fn();
  render(<SearchMemory onClose={onClose} />);
  await act(async () => {});
  return onClose;
};

Element.prototype.scrollIntoView = () => {};

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: false, toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(NOW);
  vi.clearAllMocks();
  memory = { hits: [hit(), hit({ kind: "fact", answer: "The staging server restarts at night." })], keywordOnly: false, notice: null };
  tickets = [CHECKLIST];
  Object.assign(chat, { dm: [SAID], dmMore: false, threads: [], status: 200, asked: [] });
  useHubLayout.setState({ layout: { groups: [{ id: "g-acme", name: "Acme", collapsed: false, items: ["session:s-web"] }], ungrouped: { collapsed: false, items: [] } } });
  useMachineSessions.setState({ seen: {} });
  useMachines.setState({ machines: [{ id: "m-1", name: "devbox" }] } as never);
  useDesk.setState({
    hub: hub as never,
    view: "dashboard",
    openId: null,
    sessions: {
      "s-web": lined({ id: "s-web", name: "acme-web", updatedAt: ago(60) }),
      "m-1/s-far": lined({ id: "s-far", machine: "m-1", name: "billing-import", displayName: "Invoice import", updatedAt: ago(50) }),
    },
  });
  useBoard.setState({ supported: true, boards: { [ACME.id]: ACME }, tickets: { [CHECKLIST.id]: CHECKLIST }, open: null });
  useChat.setState({
    hubs: [{ id: "h", label: "This computer", url: "http://hub.test", local: true, revision: "1" }],
    roster: [
      { hubId: "h", id: "desk", name: "Desk", model: null, provider: null, isDefault: true },
      { hubId: "h", id: "kestrel", name: "Kestrel", model: null, provider: null, isDefault: false },
    ],
    rosterErrors: {},
    rosterRead: true,
    hubFeatures: { h: new Set([FEATURES.search, FEATURES.threadsSearch, FEATURES.dmThreads, FEATURES.threads]) },
    conversations: {},
    histories: {},
    around: {},
    activeAgent: null,
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("⌘K finds what is there, wherever Desk keeps it", () => {
  it.each(["Northwind Checklist", "northwind", "checklist"])("puts the ticket and the conversation first for “%s”", async (q) => {
    await open();
    await search(q);
    expect(said()[0]).toContain("[Northwind] Go-live checklist");
    expect(said()[1]).toContain("Can you draft the Northwind go-live checklist?");
    expect(kinds().slice(0, 2)).toEqual(["Ticket", "Conversation"]);
    // What memory found only by its meaning is after them, and says so.
    expect(said().slice(2)).toHaveLength(2);
    for (const row of said().slice(2)) expect(row).toMatch(/^Related/);
  });

  it("puts the ticket of a key first, a session named for it next, and what only mentions it after", async () => {
    const board = ticket(88, { title: "Sidebar filter", updatedAt: ago(900) });
    tickets = [ticket(9, { title: "Follow-up", body: "After ACM-88.", updatedAt: ago(1) }), board];
    useBoard.setState({ tickets: {} });
    useDesk.setState((s) => ({ sessions: { ...s.sessions, "s-88": lined({ id: "s-88", name: "ACM-88 filter work", updatedAt: ago(2) }), "s-8": lined({ id: "s-8", name: "ACM-8" }), "s-880": lined({ id: "s-880", name: "ACM-880" }) } }));
    chat.dm = [];
    await open();
    await search("acm-88");
    expect(rows().slice(0, 3).map((r) => r.querySelector(".memory-result-text")!.textContent)).toEqual(["Sidebar filter", "ACM-88 filter work", "Follow-up"]);
    expect(said().some((r) => /ACM-88?0?$/.test(r))).toBe(false);
  });

  it("lists no board by its letters, and no more of a kind than can be read, saying so", async () => {
    const many = Array.from({ length: 300 }, (_, n) => ticket(n + 1, { title: `Redo page ${n}` }));
    useBoard.setState({ tickets: Object.fromEntries(many.map((t) => [t.id, t])) });
    tickets = [];
    await open();
    await search("acm");
    expect(kinds()).not.toContain("Ticket");
    await search("redo");
    expect(kinds().filter((k) => k === "Ticket")).toHaveLength(20);
    expect(screen.getByText(/There may be more tickets than these/)).toBeTruthy();
  });

  it("counts a key's words beside the title's, whole, and a key typed as that key alone", () => {
    const of = (q: string, over: Partial<Ticket>, holds = false) => ticketRow(q, ticket(23, { title: "Redo page", body: "", ...over }), undefined, holds)?.near;
    expect(of("acm redo", {})).toBe(NEAR.title);
    expect(of("redo 23", {})).toBe(NEAR.title);
    expect(of("redo 2", {})).toBeUndefined();
    expect(of("acm", {})).toBeUndefined();
    expect(of("acm-8", { body: "After ACM-88." }, true)).toBeUndefined();
    expect(of("acm-88", { body: "After ACM-88." }, true)).toBe(NEAR.text);
    // Typed with a space, or of a longer board's name than most.
    expect(of("acm 23", {})).toBe(NEAR.named);
    expect(of("platform-12", { key: "PLATFORM-12" })).toBe(NEAR.named);
    expect(of("acm-12", { key: "ACME-482" }, true), "its number on its own board, which the hub knows").toBe(NEAR.named);
  });

  it("finds a session on a machine Desk can't reach, as the sidebar keeps it, and says where it is", async () => {
    const fail = vi.fn();
    useDesk.setState({ sessions: {}, engines: {}, fail });
    useMachineSessions.setState({ seen: { "m-1/s-far": { name: "billing-import", engine: "claude" } } });
    await open();
    await search("billing import");
    expect(said()[0]).toBe("Session · Claude Code · devbox · not connectedbilling-import");
    fireEvent.click(rows()[0]!);
    expect(fail).toHaveBeenCalledWith("billing-import is on devbox, which Desk isn’t connected to right now.");
  });

  it("finds an old ticket by its title though the hub's newest twenty leave it out", async () => {
    tickets = [MENTIONS];
    await open();
    await search("northwind checklist");
    expect(said()[0]).toContain("[Northwind] Go-live checklist");
    expect(said().findIndex((r) => r.includes("Order new chairs"))).toBe(1);
  });

  it("finds a session by its name, here and on another machine, and opens it", async () => {
    const closed = await open();
    await search("acme web");
    expect(said()[0]).toMatch(/^Session · Claude Code · Acme · .*acme-web$/);
    await search("invoice");
    expect(said()[0]).toMatch(/^Session · Claude Code · devbox · .*Invoice import$/);
    // The name it had before it was given one finds it, and says so.
    await search("billing import");
    expect(said()[0]).toMatch(/started as billing-import · .*Invoice import$/);
    fireEvent.click(rows()[0]!);
    expect(useDesk.getState().openId).toBe("m-1/s-far");
    expect(closed).toHaveBeenCalled();
  });

  it("puts a hit that holds every word above one only near in meaning, as the hub says it", async () => {
    memory = {
      hits: [hit({ answer: "Near, but other words.", words: false }), hit({ kind: "fact", at: ago(9000), answer: "Long, its words past what is shown…", words: true })],
      keywordOnly: false,
      notice: null,
    };
    tickets = [];
    chat.dm = [];
    await open();
    await search("zebra crossing");
    expect(said()[0]).toMatch(/^Fact/);
    expect(said()[1]).toMatch(/^Related.*Near, but other words/);
  });

  it("judges an older hub's hits by what they show", async () => {
    memory = { hits: [hit(), hit({ kind: "fact", at: ago(9000), answer: "The zebra crossing is painted." })], keywordOnly: false, notice: null };
    tickets = [];
    chat.dm = [];
    await open();
    await search("zebra crossing");
    expect(said()[0]).toMatch(/^Fact/);
    expect(said()[1]).toMatch(/^Related/);
  });

  it("says plainly when nothing has the words, and when nothing is found", async () => {
    tickets = [];
    chat.dm = [];
    await open();
    await search("zeppelin");
    expect(screen.getByText("Nothing has all of those words. These are related.")).toBeTruthy();
    for (const row of said()) expect(row).toMatch(/^Related/);
    memory = { hits: [], keywordOnly: false, notice: null };
    await search("zeppelins");
    expect(screen.getByText("Nothing found.")).toBeTruthy();
    expect(rows()).toHaveLength(0);
  });

  it.each([
    ["Tickets", () => hub.searchTickets.mockImplementationOnce(() => Promise.reject(new Error("no")))],
    ["What Desk remembers", () => hub.searchMemory.mockImplementationOnce(() => { throw new Error("no"); })],
    ["Desk’s conversation", () => void (chat.status = 503)],
    ["Threads", () => void (chat.status = 503)],
  ] as [string, () => void][])("still shows the rest when one fails: %s", async (place, breaks) => {
    await open();
    breaks();
    await search("northwind checklist");
    expect(screen.getAllByRole("alert").some((a) => a.textContent!.startsWith(`${place} couldn’t be searched`))).toBe(true);
    expect(said()[0], "the ticket Desk already holds").toContain("[Northwind] Go-live checklist");
    expect(screen.queryByText("Nothing found.")).toBeNull();
  });

  it("shows what has answered while another place is slow, then says that one didn't", async () => {
    hub.searchTickets.mockImplementationOnce(() => new Promise(() => undefined));
    useBoard.setState({ tickets: {} });
    await open();
    await search("northwind checklist");
    expect(said()[0]).toContain("Can you draft");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Still searching: Tickets.")).toBeTruthy();
    await settle(FOUND_DEADLINE_MS);
    expect(screen.getByRole("alert").textContent).toMatch(/^Tickets couldn’t be searched/);
    expect(said()[0]).toContain("Can you draft");
  });

  it("keeps the row chosen when a nearer one arrives above it", async () => {
    let late!: (t: (typeof tickets)[number][]) => void;
    hub.searchTickets.mockImplementationOnce(() => new Promise((r) => (late = r)));
    useBoard.setState({ tickets: {} });
    const closed = await open();
    await search("northwind checklist");
    const chosen = () => rows().find((r) => r.getAttribute("aria-selected") === "true")!.textContent;
    expect(chosen()).toContain("Can you draft");
    await act(async () => late([CHECKLIST]));
    expect(said()[0]).toContain("[Northwind] Go-live checklist");
    expect(chosen()).toContain("Can you draft");
    fireEvent.keyDown(field(), { key: "ArrowUp" });
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(useBoard.getState().open).toBe(CHECKLIST.id);
    expect(closed).toHaveBeenCalled();
  });

  it("opens Desk's conversation at the message, and a thread at its match", async () => {
    const at = { id: "r1", who: { kind: "agent", id: "kestrel", name: "Kestrel" }, at: ago(40), kind: "reply", excerpt: "the northwind checklist is sent" };
    chat.threads = [{ agent: "kestrel", parent: "p1", name: "Alerts", rank: 0.5, matches: [at] }];
    // From the Unread page over that very chat, and with Settings open.
    useChat.setState({ openDm: (key) => useChat.setState({ activeAgent: key }), activeAgent: "h/desk" });
    useDesk.setState({ view: "rooms", inbox: true, activeRoom: null });
    useUi.setState({ settings: "memory" as never });
    const asks = useThreads.getState().stageAsks;
    await open();
    await search("northwind checklist");
    expect(chat.asked.filter((u) => u.includes("/search"))).toHaveLength(2);
    fireEvent.click(rows().find((r) => r.textContent!.includes("Can you draft"))!);
    await settle(0);
    expect(useChat.getState().activeAgent).toBe("h/desk");
    expect(useDesk.getState()).toMatchObject({ view: "rooms", inbox: false });
    expect(useUi.getState().settings).toBeNull();
    expect(useThreads.getState().stageAsks, "a view covering the chat steps back").toBeGreaterThan(asks);
    expect(useChat.getState().around["h/desk"]?.around).toBe("m-list");
    expect(useUi.getState().flash?.id).toBe("m-list");
    const thread = rows().find((r) => r.textContent!.startsWith("Thread"))!;
    expect(thread.textContent).toContain("Alerts: the northwind checklist is sent");
    fireEvent.click(thread);
    expect(useThreads.getState()).toMatchObject({ selected: { kind: "dm", hub: "h", agent: "kestrel", parent: "p1" }, find: { q: "northwind checklist", at: "r1" } });
  });

  it("shows a message once, as its thread's, and only the newest few of a chat", async () => {
    const many = [1, 2, 3, 4, 5, 6, 7].map((n) => ({ ...SAID, id: `m${n}`, at: ago(30 + n), excerpt: `northwind checklist ${n}` }));
    chat.dm = many;
    chat.threads = [{ agent: "desk", parent: "m1", name: null, rank: 1, matches: [{ id: "m1", who: { kind: "you", id: "you", name: "You" }, at: ago(31), kind: "anchor", excerpt: "northwind checklist 1" }] }];
    await open();
    await search("northwind checklist");
    expect(said().filter((r) => r.endsWith("checklist 1"))).toHaveLength(1);
    expect(kinds().filter((k) => k === "Conversation")).toHaveLength(5);
    expect(screen.getByText(/There may be more messages from your chat with Desk than these/)).toBeTruthy();
  });

  it("keeps to what a group and a kind are of", async () => {
    await open();
    fireEvent.change(screen.getByRole("combobox", { name: "Group" }), { target: { value: "g-acme" } });
    await search("acme web");
    expect(said()[0]).toMatch(/^Session.*acme-web$/);
    expect(hub.searchMemory).toHaveBeenLastCalledWith({ q: "acme web", group: "g-acme", kind: undefined, limit: 20 });
    expect(hub.searchTickets).not.toHaveBeenCalled();
    expect(screen.getByText(/aren’t in a group, so they’re left out/)).toBeTruthy();
    await search("invoice");
    expect(said().some((r) => r.includes("Invoice import"))).toBe(false);
    fireEvent.change(screen.getByRole("combobox", { name: "Group" }), { target: { value: "" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Kind" }), { target: { value: "decisions" } });
    await search("northwind checklist");
    expect(kinds().every((k) => k === "Decision" || k === "Fact")).toBe(true);
    fireEvent.change(screen.getByRole("combobox", { name: "Kind" }), { target: { value: "exchanges" } });
    await settle();
    expect(said()[0]).toContain("Can you draft the Northwind go-live checklist?");
    expect(hub.searchTickets).not.toHaveBeenCalled();
  });

  it("asks an older hub only what it can answer, and says nothing of the rest", async () => {
    useChat.setState({ hubFeatures: { h: new Set([FEATURES.search]) } });
    await open();
    await search("northwind checklist");
    expect(chat.asked.every((u) => !u.includes("/threads/search"))).toBe(true);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(kinds().slice(0, 2)).toEqual(["Ticket", "Conversation"]);
  });
});
