import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyConversation, reduce } from "../chat/conversation";
import { useChat } from "../chat/store";
import { threadKey } from "../chat/thread";
import { FEATURES, type ChatMessage, type ServerMessage } from "../chat/types";
import { useDesk } from "../hub/store";
import { servePictures } from "../pictures/testing";
import { DmThreadPanel } from "./DmThread";
import { DirectMessage } from "./Rooms";

// A thread of a boss's DM on a hub whose threads are its work channels runs
// its own turn: its thinking shows in it alone, its Stop is its own, and
// the DM goes on beside it, its box you type in never drawn for it.

const draws = { composer: 0, message: 0 };

vi.mock("@workforce/rich", () => ({
  RichHostProvider: ({ children }: { children: ReactNode }) => children,
  RichMarkdown: ({ text }: { text: string }) => text,
}));
// Drawn by the DM's composer alone, each time it is.
vi.mock("./ComposerMore", async (orig) => {
  const m = await orig<typeof import("./ComposerMore")>();
  return {
    ...m,
    ComposerMore: (p: Parameters<typeof m.ComposerMore>[0]) => {
      draws.composer++;
      return <m.ComposerMore {...p} />;
    },
  };
});
// Drawn by each message the DM's hub kept, each time it is.
vi.mock("./Message", async (orig) => {
  const m = await orig<typeof import("./Message")>();
  const { memo } = await import("react");
  return {
    ...m,
    Message: memo((p: Parameters<typeof m.Message>[0]) => {
      if (p.message.id.startsWith("h")) draws.message++;
      return <m.Message {...p} />;
    }),
  };
});

Element.prototype.scrollIntoView = () => {};

const BASE = "dw/allan";
const KEY = threadKey(BASE, "h0");
const hub = { id: "dw", label: "Driftwerk", url: "https://dw", local: false, revision: "t" };
const agent = { hubId: "dw", id: "allan", name: "Allan", model: null, provider: null, isDefault: false };

const kept = (i: number): ChatMessage => ({
  id: `h${i}`,
  role: i % 2 ? "assistant" : "user",
  content: `message ${i}`,
  at: new Date(Date.UTC(2026, 11, 18, 9, 0, i)).toISOString(),
  status: "complete",
  tools: [],
});
const read = (messages: ChatMessage[]) => ({ state: "ready" as const, messages, more: false, earlier: "idle" as const, loadedAt: "2026-12-18T10:00:00.000Z" });

/** Frame `m` of conversation `key`'s running turn, as the hub sends it. */
const frame = (key: string, m: Partial<ServerMessage>) =>
  act(() =>
    useChat.setState((s) => ({
      conversations: { ...s.conversations, [key]: reduce(s.conversations[key]!, { session_id: key, turn_ref: `r-${key}`, ...m } as ServerMessage) },
    })),
  );

const cancel = vi.fn();
const live = (features: string[]) => ({ ...emptyConversation(), connected: true, endsOwn: true, features: new Set(features), messages: [] });

const shown = async (features: string[]) => {
  useChat.setState({
    conversations: { [BASE]: live(features), [KEY]: live(features) },
    histories: { [BASE]: read(Array.from({ length: 20 }, (_, i) => kept(i))), [KEY]: read([]) },
  });
  render(
    <>
      <DirectMessage />
      <DmThreadPanel agent={agent} hub={hub} parent="h0" />
    </>,
  );
  await act(() => new Promise((r) => setTimeout(r, 0)));
  draws.composer = 0;
  draws.message = 0;
};

const thread = () => screen.getByRole("textbox", { name: "Reply in thread to Allan" }).closest(".thread-body") as HTMLElement;
const CHILDREN = [FEATURES.stream, FEATURES.clientIds, FEATURES.dmThreads, FEATURES.workChannels];

beforeEach(() => {
  servePictures();
  cancel.mockClear();
  useDesk.setState({ activeRoom: null, hub: null });
  useChat.setState({ hubs: [hub], roster: [agent], activeAgent: BASE, watchDm: () => undefined, release: () => undefined, cancel });
});
afterEach(cleanup);

describe("a thread that runs its own turns", () => {
  it("thinks in the thread alone, never drawing the DM's box you type in or its messages again", async () => {
    await shown(CHILDREN);
    frame(KEY, { type: "user_message", content: "and the flaky one?", id: "u1" });
    frame(KEY, { type: "typing" });
    for (let i = 0; i < 10; i++) {
      frame(KEY, { type: "tool_start", content: `desk_sessions: read ${i}` });
      frame(KEY, { type: "tool_end", content: "desk_sessions (12ms, ok)" });
      frame(KEY, { type: "turn_alive" });
    }
    expect(within(thread()).getByRole("article", { name: "Allan’s turn" })).toBeTruthy();
    expect(screen.getAllByRole("article", { name: "Allan’s turn" })).toHaveLength(1);
    expect(draws).toEqual({ composer: 0, message: 0 });
    const box = screen.getAllByRole("textbox").find((t) => !thread().contains(t))!;
    fireEvent.change(box, { target: { value: "meanwhile, the release" } });
    expect((box as HTMLTextAreaElement).value).toBe("meanwhile, the release");
    expect(draws.composer).toBe(1);
  });

  it("is stopped alone, and the DM's turn naming it stays the DM's", async () => {
    await shown(CHILDREN);
    frame(BASE, { type: "typing" });
    frame(BASE, { type: "turn_alive", thread: "h0" });
    frame(KEY, { type: "typing" });
    expect(screen.queryByText("Allan is working in a thread")).toBeNull();
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Reply in thread to Allan" }), { key: "Escape" });
    expect(cancel).toHaveBeenCalledWith(KEY);
    expect(cancel).not.toHaveBeenCalledWith(BASE);
  });

  it("on an older hub, shows the DM's turn answering in it, as it always has", async () => {
    await shown([FEATURES.stream, FEATURES.clientIds, FEATURES.dmThreads]);
    frame(BASE, { type: "typing" });
    frame(BASE, { type: "turn_alive", thread: "h0" });
    expect(screen.getByText("Allan is working in a thread")).toBeTruthy();
    expect(within(thread()).getByRole("article", { name: "Allan’s turn" })).toBeTruthy();
  });
});
