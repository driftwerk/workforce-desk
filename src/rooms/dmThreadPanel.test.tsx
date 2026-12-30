import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage, ServerMessage } from "../chat/types";
import type { ListedThread } from "../threads/list";

// A thread of the DM beside the chat: what it shows, and what you select in
// it copied, as the chat does.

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

// Drawn by the thread's reply box alone, each time it is.
const composerDraws = vi.hoisted(() => ({ n: 0 }));
vi.mock("../attachments/Compose", async (orig) => {
  const m = await orig<typeof import("../attachments/Compose")>();
  return {
    ...m,
    AttachButton: (p: Parameters<typeof m.AttachButton>[0]) => {
      composerDraws.n++;
      return <m.AttachButton {...p} />;
    },
  };
});

const { useChat } = await import("../chat/store");
const { emptyConversation, reduce } = await import("../chat/conversation");
const { threadKey } = await import("../chat/thread");
const { DmThreadPanel } = await import("./DmThread");
const { useThreads } = await import("../threads/store");
const { dmRow } = await import("../threads/list");

Element.prototype.scrollIntoView = () => {};

const hub = { id: "dw", label: "Acme", url: "https://acme.example.com", local: false, revision: "t" };
const agent = { hubId: "dw", id: "allan", name: "Allan", model: null, provider: null, isDefault: false };
const BASE = "dw/allan";

const message = (id: string, role: ChatMessage["role"], content: string, over: Partial<ChatMessage> = {}): ChatMessage => ({
  id,
  role,
  content,
  at: "2026-12-14T09:00:00Z",
  status: "complete",
  tools: [],
  ...over,
});

const read = (messages: ChatMessage[]) => ({ state: "ready" as const, messages, more: false, earlier: "idle" as const, loadedAt: "2026-12-14T09:00:00Z" });

const writeText = vi.fn(async () => undefined);
beforeEach(() => {
  writeText.mockClear();
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  useChat.setState({
    hubs: [hub],
    roster: [agent],
    histories: {
      [BASE]: read([message("k4", "user", "Start a session on the flaky login test.")]),
      [threadKey(BASE, "k4")]: read([message("r1", "assistant", "On it: a session is fixing it.")]),
    },
    watchDm: () => undefined,
    release: () => undefined,
  });
});
afterEach(() => {
  cleanup();
  useThreads.setState({ dms: {}, reading: {} });
  window.getSelection()?.removeAllRanges();
});

describe("a thread of the DM", () => {
  it("copies what the mouse selects in it as the button is let go, and says so", async () => {
    render(<DmThreadPanel agent={agent} hub={hub} parent="k4" />);
    const reply = screen.getByText("On it: a session is fixing it.");
    const range = document.createRange();
    range.selectNodeContents(reply);
    window.getSelection()!.addRange(range);

    fireEvent.mouseUp(reply, { button: 0 });

    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith("On it: a session is fixing it."));
    expect((await screen.findByRole("status")).textContent).toBe("Copied");
  });

  it("leaves what is selected in its reply box alone", async () => {
    render(<DmThreadPanel agent={agent} hub={hub} parent="k4" />);
    const range = document.createRange();
    range.selectNodeContents(screen.getByText("On it: a session is fixing it."));
    window.getSelection()!.addRange(range);

    fireEvent.mouseUp(screen.getByRole("textbox", { name: "Reply in thread to Allan" }), { button: 0 });

    await Promise.resolve();
    expect(writeText).not.toHaveBeenCalled();
  });

  it("shows the boss's reaction on your reply, never as a reply of its own", () => {
    useChat.setState({
      histories: {
        ...useChat.getState().histories,
        [threadKey(BASE, "k4")]: read([message("u1", "user", "Thanks, that's all."), message("x1", "assistant", "👍", { reactsTo: "u1" })]),
      },
    });
    render(<DmThreadPanel agent={agent} hub={hub} parent="k4" />);

    expect(screen.getByText("1 reply")).toBeTruthy();
    const on = screen.getByRole("group", { name: "Reactions" });
    expect(on.textContent).toBe("👍");
    expect(on.closest(".room-msg")?.textContent).toContain("Thanks, that's all.");
  });

  it("draws its reply box for what you type, never for a turn's frames", () => {
    const key = threadKey(BASE, "k4");
    const frame = (m: Partial<ServerMessage>) =>
      act(() =>
        useChat.setState((s) => ({
          conversations: { ...s.conversations, [key]: reduce(s.conversations[key]!, { session_id: "s1", turn_ref: "r1", ...m } as ServerMessage) },
        })),
      );
    useChat.setState({ conversations: { [key]: { ...emptyConversation(), connected: true } } });
    render(<DmThreadPanel agent={agent} hub={hub} parent="k4" />);
    frame({ type: "typing" });
    composerDraws.n = 0;
    for (let i = 0; i < 10; i++) {
      frame({ type: "tool_start", content: `desk_sessions: read ${i}` });
      frame({ type: "tool_end", content: "desk_sessions (12ms, ok)" });
      frame({ type: "turn_alive" });
    }
    expect(composerDraws.n).toBe(0);
    const box = screen.getByRole("textbox", { name: "Reply in thread to Allan" });
    fireEvent.change(box, { target: { value: "and the flaky one?" } });
    expect((box as HTMLTextAreaElement).value).toBe("and the flaky one?");
    expect(composerDraws.n).toBe(1);
  });
});

describe("the name of a thread of the DM", () => {
  const listed = (over: Partial<ListedThread>): ListedThread => ({
    parent: "k9",
    replies: 2,
    lastAt: "2026-12-14T09:05:00Z",
    authors: ["user", "agent"],
    working: false,
    name: null,
    snippet: null,
    mark: null,
    helper: null,
    origin: null,
    unread: null,
    anchor: null,
    summary: null,
    line: null,
    ...over,
  });
  const lists = (t: ListedThread) => useThreads.setState({ dms: { [BASE]: { hub: "dw", agent: "allan", threads: [t], more: false, oldest: null, state: "ready", paged: true } } });
  const rowOf = (t: ListedThread, reading = false) =>
    dmRow(t, { hub: "dw", agent: "allan", name: "Allan", main: false }, undefined, undefined, { reading });
  const head = () => document.querySelector(".rpanel-name");

  it("is its row's, from the line its hub sent where it sent no summary and nothing of it is loaded", () => {
    const t = listed({ line: "Move the nightly export to the new storage bucket and check every report still reads from it afterwards" });
    lists(t);
    render(<DmThreadPanel agent={agent} hub={hub} parent="k9" />);

    const row = rowOf(t);
    expect(row.name).not.toBe(t.line);
    expect(head()?.textContent).toBe(row.name);
    expect(head()?.getAttribute("title")).toBe(row.line);
  });

  it("says what its row says while nothing names it: none yet, else being read", () => {
    const t = listed({});
    lists(t);
    render(<DmThreadPanel agent={agent} hub={hub} parent="k9" />);
    expect(head()?.textContent).toBe(rowOf(t).name);
    expect(head()?.textContent).toBe("No words yet");

    act(() => useThreads.setState({ reading: { [`${BASE}#k9`]: true } }));
    expect(head()?.textContent).toBe(rowOf(t, true).name);
    expect(head()?.textContent).toBe("Reading…");
  });

  it("is read from its words loaded where the list hasn't it", () => {
    render(<DmThreadPanel agent={agent} hub={hub} parent="k4" />);
    expect(head()?.textContent).toBe("Start a session on the flaky login test");
  });
});
