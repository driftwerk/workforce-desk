import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkChannel } from "../chat/channels";
import { emptyConversation } from "../chat/conversation";
import { useChat } from "../chat/store";
import { threadKey } from "../chat/thread";
import { FEATURES, type ChatMessage } from "../chat/types";
import type { DeskHub } from "../hub/client";
import { useDesk } from "../hub/store";
import { useNeedsYou } from "../needs/store";
import { servePictures } from "../pictures/testing";
import { useUi } from "../shell/ui";
import { notesHidden } from "./BossConversation";
import { useSettled } from "./settled";
import { STAYS_PAUSED } from "./ChannelPane";
import { DmMessage } from "./Rooms";
import { WorkSplit } from "./WorkChannels";

// A work channel in main's place shows where it stands and the facts of
// its work its hub says, and what can be done to it; main shows lines
// pointing to its channels, your words moved to one, and the offer to
// move them there.

const net = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock("../hub/net", async (original) => ({
  ...(await original<typeof import("../hub/net")>()),
  pairedHub: () => net,
}));
vi.mock("@workforce/rich", () => ({
  RichHostProvider: ({ children }: { children: ReactNode }) => children,
  RichMarkdown: ({ text }: { text: string }) => text,
}));

Element.prototype.scrollIntoView = () => {};

const BASE = "dw/allan";
const hub = { id: "dw", label: "Driftwerk", url: "https://dw", local: false, revision: "t" };
const agent = { hubId: "dw", id: "allan", name: "Allan", model: null, provider: null, isDefault: false };
const json = (body: unknown, status = 200) => ({ ok: status < 400, status, headers: new Headers({ "content-type": "application/json" }), json: async () => body });

const channel = (over: Partial<WorkChannel> = {}): WorkChannel => ({
  conversation: "c-1",
  item: "i-1",
  handle: "w1",
  anchor: "row-1",
  title: "Billing export",
  ticket: null,
  pr: null,
  state: "open",
  paused: null,
  pausedSaid: null,
  resumable: null,
  running: false,
  queued: false,
  sessions: [],
  replies: 1,
  lastAt: null,
  needs: 0,
  doneEvidence: null,
  ticketTitle: null,
  openedAt: null,
  archivesAt: null,
  slack: null,
  read: null,
  unread: null,
  ...over,
});

const read = (messages: ChatMessage[]) => ({ state: "ready" as const, messages, more: false, earlier: "idle" as const, loadedAt: "2026-12-18T10:00:00.000Z" });
const live = (features: string[] = [FEATURES.stream, FEATURES.clientIds, FEATURES.dmThreads, FEATURES.workChannels]) => ({
  ...emptyConversation(),
  connected: true,
  endsOwn: true,
  features: new Set(features),
  messages: [],
});
const loadChannels = vi.fn<(key: string) => Promise<void>>(async () => undefined);

/** Channel `c` open in main's place. */
const opened = async (c: WorkChannel, features?: string[]) => {
  useUi.getState().setChannel(BASE, c.anchor);
  useChat.setState({
    channels: { [BASE]: [c] },
    conversations: { [BASE]: live(features), [threadKey(BASE, c.anchor)]: live(features) },
    histories: { [BASE]: read([]), [threadKey(BASE, c.anchor)]: read([]) },
  });
  render(<WorkSplit base={BASE} main={<p>main</p>} />);
  await act(() => new Promise((r) => setTimeout(r, 0)));
  loadChannels.mockClear();
};

const pane = () => screen.getByRole("main", { name: "#Billing export" });
const head = () => pane().querySelector(".channel-head") as HTMLElement;
const posted = () => net.fetch.mock.calls.filter(([method]) => method === "POST").map(([, path, body]) => [path, body?.data]);

beforeEach(() => {
  servePictures();
  net.fetch.mockReset();
  net.fetch.mockResolvedValue(json({}));
  loadChannels.mockClear();
  useDesk.setState({ view: "rooms", activeRoom: null, inbox: false, hub: null });
  useUi.setState({ channels: {}, workDoneOpen: {}, dmThreads: {} });
  useChat.setState({ hubs: [hub], roster: [agent], activeAgent: BASE, watchDm: () => undefined, release: () => undefined, loadChannels });
});
afterEach(cleanup);

describe("a channel's header", () => {
  it("names it, says where it stands, and the facts of its work its hub says", async () => {
    await opened(
      channel({
        running: true,
        ticket: "DW-902",
        ticketTitle: "CSV and Parquet exports for invoices",
        sessions: [{ id: "s-1", name: "billing-export", state: "working" }],
        pr: "driftwerk/workforce#612",
        openedAt: new Date().toISOString(),
      }),
    );
    expect(within(head()).getByRole("heading", { name: "Billing export" })).toBeTruthy();
    expect(within(head()).getByText("Thinking").className).toContain("tone-working");
    const facts = head().querySelector(".channel-facts")!.textContent;
    expect(facts).toContain("DW-902CSV and Parquet exports for invoices");
    expect(facts).toContain("billing-export");
    expect(facts).toContain("PR #612");
    expect(facts).toContain("opened ");
    expect(within(head()).queryByRole("button", { name: "Slack" })).toBeNull();
    expect(screen.getByRole("textbox", { name: "Message #Billing export" }).getAttribute("placeholder")).toBe("Message #Billing export");
  });

  it("says no fact its hub doesn't", async () => {
    await opened(channel());
    expect(head().querySelector(".channel-facts")).toBeNull();
    expect(within(head()).getByText("Open")).toBeTruthy();
  });

  it("is named as its row is when its work has no title", async () => {
    await opened(channel({ title: "" }));
    expect(screen.getByRole("heading", { name: "Untitled work" })).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Message #Untitled work" })).toBeTruthy();
  });

  it("goes to its thread in Slack where it has one", async () => {
    await opened(channel({ slack: "https://slack.example/t/1" }));
    expect(within(head()).getByRole("button", { name: "Slack" })).toBeTruthy();
  });

  it("marks it done on its hub, and reads the list again", async () => {
    await opened(channel());
    await act(async () => void fireEvent.click(within(head()).getByRole("button", { name: "Mark done" })));
    expect(posted()).toEqual([["/api/desk/conversations/allan/channels/c-1/state?scope=main", '{"state":"done"}']]);
    expect(loadChannels).toHaveBeenCalledWith(BASE);
  });

  it("stops it, or archives it, from its menu, resumes it there only where the hub can, and says writing resumes it", async () => {
    await opened(channel({ running: true }));
    fireEvent.click(within(head()).getByRole("button", { name: "More for #Billing export" }));
    expect(screen.getAllByRole("menuitem").map((m) => m.textContent)).toEqual(["Stop this channel", "Archive"]);
    await act(async () => void fireEvent.click(screen.getByRole("menuitem", { name: "Stop this channel" })));
    expect(posted().at(-1)).toEqual(["/api/desk/conversations/allan/channels/c-1/stop?scope=main", "{}"]);
    cleanup();
    await opened(channel({ paused: "stop" }));
    expect(screen.getByRole("textbox", { name: "Message #Billing export" }).getAttribute("placeholder")).toBe("Writing here resumes the channel");
    fireEvent.click(within(head()).getByRole("button", { name: "More for #Billing export" }));
    expect(screen.getAllByRole("menuitem").map((m) => m.textContent)).toEqual(["Archive"]);
    cleanup();
    await opened(channel({ paused: "stop" }), [FEATURES.stream, FEATURES.clientIds, FEATURES.workChannels, FEATURES.channelResume]);
    fireEvent.click(within(head()).getByRole("button", { name: "More for #Billing export" }));
    await act(async () => void fireEvent.click(screen.getByRole("menuitem", { name: "Resume" })));
    expect(posted().at(-1)).toEqual(["/api/desk/conversations/allan/channels/c-1/resume?scope=main", "{}"]);
  });

  it("resumes one paused for failing turns, and says when the hub lifted nothing", async () => {
    const resumes = [FEATURES.stream, FEATURES.clientIds, FEATURES.workChannels, FEATURES.channelResume];
    net.fetch.mockResolvedValue(json({ conversation: "c-1", resumed: "failing" }));
    await opened(channel({ paused: "failing" }), resumes);
    fireEvent.click(within(head()).getByRole("button", { name: "More for #Billing export" }));
    await act(async () => void fireEvent.click(screen.getByRole("menuitem", { name: "Resume" })));
    expect(posted().at(-1)).toEqual(["/api/desk/conversations/allan/channels/c-1/resume?scope=main", "{}"]);
    expect(loadChannels).toHaveBeenCalledWith(BASE);
    expect(within(head()).queryByRole("alert")).toBeNull();
    net.fetch.mockResolvedValue(json({ conversation: "c-1", resumed: null }));
    loadChannels.mockClear();
    fireEvent.click(within(head()).getByRole("button", { name: "More for #Billing export" }));
    await act(async () => void fireEvent.click(screen.getByRole("menuitem", { name: "Resume" })));
    expect(within(head()).getByRole("alert").textContent).toBe(STAYS_PAUSED);
    expect(loadChannels).toHaveBeenCalledWith(BASE);
    loadChannels.mockImplementationOnce(async () => useChat.setState({ channels: { [BASE]: [channel()] } }));
    fireEvent.click(within(head()).getByRole("button", { name: "More for #Billing export" }));
    await act(async () => void fireEvent.click(screen.getByRole("menuitem", { name: "Resume" })));
    expect(within(head()).queryByRole("alert")).toBeNull();
    cleanup();
    await opened(channel({ paused: "global_stop" }), resumes);
    fireEvent.click(within(head()).getByRole("button", { name: "More for #Billing export" }));
    expect(screen.getAllByRole("menuitem").map((m) => m.textContent)).toEqual(["Archive"]);
  });

  it("says why it is paused, offers Resume where its hub says Resume lifts it, and says why it stays when it does", async () => {
    const resumes = [FEATURES.stream, FEATURES.clientIds, FEATURES.workChannels, FEATURES.channelResume];
    const said = "Paused: I ran far more turns than usual. Say \"go on\", or resume, to let me continue.";
    net.fetch.mockResolvedValue(json({ conversation: "c-1", resumed: "runaway", said: null }));
    await opened(channel({ paused: "runaway", pausedSaid: said, resumable: true }), resumes);
    const note = within(head()).getByRole("status", { name: "#Billing export is paused" });
    expect(note.textContent).toContain(said);
    await act(async () => void fireEvent.click(within(note).getByRole("button", { name: "Resume" })));
    expect(posted().at(-1)).toEqual(["/api/desk/conversations/allan/channels/c-1/resume?scope=main", "{}"]);
    expect(within(head()).queryByRole("alert")).toBeNull();
    const stays = "It stays paused: this hub can't weigh its limits just now.";
    net.fetch.mockResolvedValue(json({ conversation: "c-1", resumed: null, said: stays }));
    await act(async () => void fireEvent.click(within(note).getByRole("button", { name: "Resume" })));
    expect(within(head()).getByRole("alert").textContent).toBe(stays);
    cleanup();
    await opened(channel({ paused: "channels", pausedSaid: "Paused: work channels are off.", resumable: false }), resumes);
    const held = within(head()).getByRole("status", { name: "#Billing export is paused" });
    expect(within(held).queryByRole("button", { name: "Resume" })).toBeNull();
  });

  it("says what the hub refused", async () => {
    net.fetch.mockResolvedValue(json({ error: "A channel is open, done or archived." }, 400));
    await opened(channel());
    await act(async () => void fireEvent.click(within(head()).getByRole("button", { name: "Mark done" })));
    expect(within(head()).getByRole("alert").textContent).toBeTruthy();
    expect(loadChannels).not.toHaveBeenCalled();
  });

  it("once done, says what finished it and when it is archived, offers Reopen, and writing reopens it", async () => {
    await opened(channel({ state: "done", doneEvidence: "PR #676 merged" }));
    expect(within(head()).getByText("Done").className).toContain("tone-done");
    expect(screen.getByRole("status").textContent).toContain("Done · PR #676 merged. It moves to Archived when its ticket closes, or a week after it was done");
    expect(screen.getByRole("textbox", { name: "Message #Billing export" }).getAttribute("placeholder")).toBe("Writing here reopens the channel");
    await act(async () => void fireEvent.click(within(head()).getByRole("button", { name: "Reopen" })));
    expect(posted().at(-1)).toEqual(["/api/desk/conversations/allan/channels/c-1/state?scope=main", '{"state":"open"}']);
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Archive now" })));
    expect(posted().at(-1)).toEqual(["/api/desk/conversations/allan/channels/c-1/state?scope=main", '{"state":"archived"}']);
  });

  it("says the day a done one is archived, where the hub says", async () => {
    await opened(channel({ state: "done", archivesAt: "2026-12-25T09:00:00Z" }));
    expect(screen.getByRole("status").textContent).toMatch(/It moves to Archived on .+; it stays searchable/);
  });
});

describe("a new channel", () => {
  it("opens for the work typed, and shows in main's place", async () => {
    net.fetch.mockResolvedValue(json({ conversation: "c-2", item: "i-2" }));
    loadChannels.mockImplementationOnce(async () => {
      useChat.setState((s) => ({ channels: { ...s.channels, [BASE]: [...s.channels[BASE]!, channel({ conversation: "c-2", anchor: "row-2", title: "Sentinel tags" })] } }));
    });
    await opened(channel());
    fireEvent.click(screen.getByRole("button", { name: "New channel" }));
    fireEvent.change(screen.getByRole("textbox", { name: "New channel's work" }), { target: { value: " Sentinel tags " } });
    await act(async () => void fireEvent.submit(screen.getByRole("textbox", { name: "New channel's work" })));
    expect(posted()).toEqual([["/api/desk/conversations/allan/channels?scope=main", '{"title":"Sentinel tags"}']]);
    expect(useUi.getState().channels[BASE]).toBe("row-2");
    expect(screen.queryByRole("textbox", { name: "New channel's work" })).toBeNull();
  });
});

describe("main's lines about its channels", () => {
  const row = (m: Partial<ChatMessage>) =>
    render(
      <DmMessage
        message={{ id: "p1", role: "assistant", content: "", at: "2026-12-18T10:48:00Z", status: "complete", tools: [], ...m }}
        author="Allan"
        authorKey={BASE}
        youOn="dw"
        sentOn={{ local: false, crew: [], overseer: null, person: null }}
        onSubmitForm={() => true}
        conversation
      />,
    );

  beforeEach(() => useChat.setState({ channels: { [BASE]: [channel()] } }));

  it("points to what a channel said, opening it", () => {
    row({ content: "#Billing export · 3 updates · last: PR #612 opened", delivery: "notice", pointer: { conversation: "c-1", updates: 3 } });
    expect(document.querySelector(".ptr-name")!.textContent).toBe("Billing export");
    expect(document.querySelector(".ptr-what")!.textContent).toBe("3 updates · last: PR #612 opened");
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(useUi.getState().channels[BASE]).toBe("row-1");
  });

  it("is never folded away with working notes, which the hub already weighed it by", () => {
    const pointer: ChatMessage = { id: "p", role: "assistant", content: "#Billing export · green", at: "", status: "complete", tools: [], delivery: "notice", pointer: { conversation: "c-1", updates: 1 } };
    for (const notes of ["off", "important"] as const) expect(notesHidden(notes, true, new Set(), () => true)(pointer)).toBe(false);
  });

  it("marks what a channel asks you", () => {
    row({ content: "#Billing export · needs you: one file per month?", pointer: { conversation: "c-1", updates: 1 } });
    expect(document.querySelector(".ptr-needs .ptr-label")!.textContent).toBe("Needs you");
    expect(screen.getByRole("button", { name: "Open channel" })).toBeTruthy();
  });

  it("offers no Open for a channel no list has", () => {
    row({ content: "#Gone · tests green", pointer: { conversation: "c-9", updates: 1 } });
    expect(document.querySelector(".ptr-name")!.textContent).toBe("Gone");
    expect(screen.queryByRole("button", { name: "Open" })).toBeNull();
  });

  it("says your words moved to a channel", () => {
    row({ role: "user", content: "Moved to #Billing export.", moved: "c-1" });
    expect(document.querySelector(".ptr-moved")!.textContent).toContain("Moved to #Billing export.");
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(useUi.getState().channels[BASE]).toBe("row-1");
  });

  it("offers to move your words in one line, answered on the boss's hub with nothing held", async () => {
    const answerItem = vi.fn(async () => ({ done: "Elsewhere." }));
    useDesk.setState({ hub: { answerItem } as unknown as DeskHub });
    net.fetch.mockResolvedValue(json({ done: "Moved to #Billing export." }));
    row({ content: "This is about #Billing export.", desk: { item: { itemId: "it-1", options: ["Move it there", "Keep here"] } } });
    const offer = document.querySelector(".move-offer") as HTMLElement;
    expect(within(offer).getByText("Allan asks")).toBeTruthy();
    expect(within(offer).getByText("This is about #Billing export.")).toBeTruthy();
    expect(within(offer).queryByRole("button", { name: /Hold/ })).toBeNull();
    expect(within(offer).getByRole("button", { name: "Move it there" }).className).toContain("btn-signal");
    await act(async () => void fireEvent.click(within(offer).getByRole("button", { name: "Move it there" })));
    expect(posted()).toEqual([["/api/desk/items/it-1/answer", '{"answer":"Move it there"}']]);
    expect(answerItem).not.toHaveBeenCalled();
    expect(within(offer).getByRole("status").textContent).toBe("You answered: Move it there. Moved to #Billing export.");
  });

  it("carries the buttons of the card a channel asked on, read from its thread and answered on the boss's hub", async () => {
    const card = { itemId: "it-7", question: "One file per month?", options: ["Yes", "No"], recommendation: "Yes" };
    net.fetch.mockImplementation(async (method: string) =>
      method === "GET"
        ? json({ messages: [{ id: "m-1", from: "agent", text: "Earlier" }, { id: "m-2", from: "agent", text: "One file per month?", desk: { item: card } }] })
        : json({ done: "Answered." }),
    );
    row({ content: "#Billing export · needs you: one file per month?", pointer: { conversation: "c-1", updates: 1, itemId: "it-7" } });
    const answers = await screen.findByRole("group", { name: "Your answer: One file per month?" });
    expect(net.fetch).toHaveBeenCalledWith("GET", "/api/desk/conversations/allan?limit=200&channel=desk%3Athread%3Arow-1");
    expect(within(answers).getByRole("button", { name: "Yes" }).className).toContain("btn-blocked");
    await act(async () => void fireEvent.click(within(answers).getByRole("button", { name: "No" })));
    expect(posted()).toEqual([["/api/desk/items/it-7/answer", '{"answer":"No"}']]);
    expect(screen.getByRole("button", { name: "Open channel" })).toBeTruthy();
  });

  it("only turns down a request to talk a channel asks, and opens it to allow it", async () => {
    const card = { itemId: "it-9", question: "Desk wants to talk to quill?", options: ["Allow once", "Allow for this pair", "No"] };
    net.fetch.mockImplementation(async () => json({ messages: [{ id: "m-2", from: "agent", text: "Desk wants to talk to quill?", desk: { item: card } }] }));
    row({ content: "#Billing export · needs you: Desk wants to talk to quill?", pointer: { conversation: "c-1", updates: 1, itemId: "it-9" } });
    const answers = await screen.findByRole("group", { name: "Your answer: Desk wants to talk to quill?" });
    expect(within(answers).getAllByRole("button").map((b) => b.textContent)).toEqual(["Open the request to allow it", "No", "Hold, I'll look"]);
    fireEvent.click(within(answers).getByRole("button", { name: "Open the request to allow it" }));
    expect(useNeedsYou.getState().picked).toEqual({ hubId: "dw", id: "it-9" });
    useNeedsYou.setState({ picked: null });
  });

  it("offers Open channel alone where the card isn't in the channel's thread", async () => {
    net.fetch.mockResolvedValue(json({ messages: [{ id: "m-1", from: "agent", text: "Earlier" }] }));
    row({ content: "#Billing export · needs you: one file per month?", pointer: { conversation: "c-1", updates: 1, itemId: "it-8" } });
    await act(() => new Promise((r) => setTimeout(r, 0)));
    expect(document.querySelector(".ptr-acts")).toBeNull();
    expect(screen.getByRole("button", { name: "Open channel" })).toBeTruthy();
  });

  it("reads a channel's thread once for every card asked of it, keeping the cards it holds", async () => {
    const card = (itemId: string) => ({ id: `m-${itemId}`, from: "agent", text: itemId, desk: { item: { itemId, question: itemId, options: ["Yes", "No"] } } });
    net.fetch.mockResolvedValue(json({ messages: [card("it-20"), card("it-21"), card("it-22")] }));
    const asks = (itemId: string) => row({ content: `#Billing export · needs you: ${itemId}`, pointer: { conversation: "c-1", updates: 1, itemId } });
    asks("it-20");
    asks("it-21");
    await screen.findByRole("group", { name: "Your answer: it-21" });
    asks("it-22");
    await screen.findByRole("group", { name: "Your answer: it-22" });
    expect(screen.getAllByRole("group", { name: /^Your answer/ })).toHaveLength(3);
    expect(net.fetch.mock.calls.filter(([method]) => method === "GET")).toHaveLength(1);
  });

  it("draws no buttons for a card Desk heard settled, nor for one with nothing to press", async () => {
    useSettled.setState({ by: { "it-30": "you" } });
    net.fetch.mockResolvedValue(json({ messages: [{ id: "m-1", from: "agent", text: "Rotate the key", desk: { item: { itemId: "it-31", forYou: true } } }] }));
    row({ content: "#Billing export · needs you: deploy?", pointer: { conversation: "c-1", updates: 1, itemId: "it-30" } });
    await act(() => new Promise((r) => setTimeout(r, 0)));
    expect(net.fetch).not.toHaveBeenCalled();
    cleanup();
    row({ content: "#Billing export · needs you: rotate the key", pointer: { conversation: "c-1", updates: 1, itemId: "it-31" } });
    await act(() => new Promise((r) => setTimeout(r, 0)));
    expect(net.fetch).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".ptr-acts")).toBeNull();
    expect(screen.queryByText("Answer in this chat.")).toBeNull();
    expect(screen.getByRole("button", { name: "Open channel" })).toBeTruthy();
    useSettled.setState({ by: {} });
  });

  it("asks as any card does when the hub says it is no move", () => {
    row({ content: "This is about #Billing export.", desk: { item: { itemId: "it-2", kind: "ask", options: ["Move it there", "Keep here"] } } });
    expect(document.querySelector(".move-offer")).toBeNull();
  });
});

describe("a boss's Work list kept live", () => {
  const column = () => screen.getByRole("complementary", { name: "Allan’s work" });
  const listed = async (channels: WorkChannel[], features?: string[]) => {
    useChat.setState({
      channels: { [BASE]: channels },
      conversations: { [BASE]: live(features) },
      histories: { [BASE]: read([]) },
    });
    render(<WorkSplit base={BASE} main={<p>main</p>} />);
    await act(() => new Promise((r) => setTimeout(r, 0)));
  };

  it("counts what's unread in each channel as its hub does", async () => {
    const unread = { count: 4, for_you: 1, first: "m-1", last: { at: "2026-12-18T10:00:00Z", message_id: "m-4" }, capped: false };
    await listed([
      channel({ lastAt: "2026-12-18T10:00:00Z", unread }),
      channel({ conversation: "c-2", anchor: "row-2", title: "Sentinel tags", lastAt: "2026-12-18T10:00:00Z" }),
      channel({ conversation: "c-3", anchor: "row-3", title: "Stripe retries", lastAt: "2026-12-18T10:00:00Z", needs: 1, unread }),
    ]);
    const asks = within(column()).getByRole("button", { name: /Stripe retries/ });
    expect([...asks.querySelectorAll(".badge")].map((b) => b.getAttribute("title"))).toEqual(["1 needs you"]);
    const billing = within(column()).getByRole("button", { name: /Billing export/ });
    expect(billing.classList.contains("unread")).toBe(true);
    expect(within(billing).getByTitle("4 unread")).toBeTruthy();
    const older = within(column()).getByRole("button", { name: /Sentinel tags/ });
    expect(older.classList.contains("unread")).toBe(true);
    expect(older.querySelector(".badge")).toBeNull();
    fireEvent.click(billing);
    expect(within(column()).getByRole("button", { name: /Billing export/ }).querySelector(".badge")).toBeNull();
  });

  it("reads the list every 15 seconds on a hub that pushes nothing, and every minute on one that says when a channel turns", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      useChat.setState({ hubFeatures: {} });
      await listed([channel()]);
      loadChannels.mockClear();
      act(() => void vi.advanceTimersByTime(15_000));
      expect(loadChannels).toHaveBeenCalledTimes(1);
      cleanup();
      useChat.setState({ hubFeatures: { dw: new Set([FEATURES.channelsPushed]) } });
      await listed([channel()]);
      loadChannels.mockClear();
      act(() => void vi.advanceTimersByTime(45_000));
      expect(loadChannels).not.toHaveBeenCalled();
      act(() => void vi.advanceTimersByTime(15_000));
      expect(loadChannels).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
      useChat.setState({ hubFeatures: {} });
    }
  });

  it("reads the archived list again while it is open, as the list moves, and never after it is closed", async () => {
    const gone = (title: string) => channel({ conversation: `c-${title}`, anchor: `row-${title}`, title, state: "archived" });
    let archived = [gone("Old work")];
    let late: ((r: unknown) => void) | null = null;
    net.fetch.mockImplementation(async () =>
      late ? new Promise((r) => (late = r)) : json({ conversations: [{ channels: archived.map((c) => ({ ...c, channel_state: c.state, last_at: null })) }] }),
    );
    await listed([channel()]);
    const toggle = () => within(column()).getByRole("button", { name: "Archived" });
    await act(async () => void fireEvent.click(toggle()));
    expect(within(column()).getByRole("group", { name: "Archived" }).textContent).toContain("Old work");
    archived = [gone("Old work"), gone("Login copy")];
    await act(async () => useChat.setState((s) => ({ channels: { [BASE]: [...s.channels[BASE]!] } })));
    expect(within(column()).getByRole("group", { name: "Archived" }).textContent).toContain("Login copy");
    late = () => undefined;
    await act(async () => useChat.setState((s) => ({ channels: { [BASE]: [...s.channels[BASE]!] } })));
    await act(async () => void fireEvent.click(toggle()));
    await act(async () => late?.(json({ conversations: [{ channels: [] }] })));
    expect(within(column()).queryByRole("group", { name: "Archived" })).toBeNull();
  });
});
