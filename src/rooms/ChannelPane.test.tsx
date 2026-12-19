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
import { servePictures } from "../pictures/testing";
import { useUi } from "../shell/ui";
import { notesHidden } from "./BossConversation";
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
const loadChannels = vi.fn(async () => undefined);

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

  it("asks as any card does when the hub says it is no move", () => {
    row({ content: "This is about #Billing export.", desk: { item: { itemId: "it-2", kind: "ask", options: ["Move it there", "Keep here"] } } });
    expect(document.querySelector(".move-offer")).toBeNull();
  });
});
