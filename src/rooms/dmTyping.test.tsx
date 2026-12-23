import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { emptyConversation, reduce } from "../chat/conversation";
import { useChat } from "../chat/store";
import { FEATURES, type ChatMessage, type ServerMessage } from "../chat/types";
import { useDesk } from "../hub/store";
import { servePictures } from "../pictures/testing";
import { DirectMessage } from "./Rooms";

const draws = { composer: 0, message: 0 };

vi.mock("@workforce/rich", () => ({
  RichHostProvider: ({ children }: { children: ReactNode }) => children,
  RichMarkdown: ({ text }: { text: string }) => text,
}));
// Drawn by the composer alone, each time it is.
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
// Drawn by each message the hub kept, each time it is.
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

const KEY = "dw/allan";

const kept = (i: number): ChatMessage => ({
  id: `h${i}`,
  role: i % 2 ? "assistant" : "user",
  content: `message ${i} with **bold** and \`code\``,
  at: new Date(Date.UTC(2026, 11, 18, 9, 0, i)).toISOString(),
  status: "complete",
  tools: [],
});

/** Frame `m` of Allan's running turn, as the hub sends it. */
const frame = (m: Partial<ServerMessage>) =>
  act(() =>
    useChat.setState((s) => ({
      conversations: { ...s.conversations, [KEY]: reduce(s.conversations[KEY]!, { session_id: "s1", turn_ref: "r1", ...m } as ServerMessage) },
    })),
  );

beforeEach(async () => {
  servePictures();
  useDesk.setState({ activeRoom: null, hub: null });
  useChat.setState({
    hubs: [{ id: "dw", label: "Driftwerk", url: "https://dw", local: false, revision: "t" }],
    roster: [{ hubId: "dw", id: "allan", name: "Allan", model: null, provider: null, isDefault: false }],
    activeAgent: KEY,
    conversations: {
      [KEY]: { ...emptyConversation(), connected: true, endsOwn: true, features: new Set([FEATURES.stream, FEATURES.clientIds]), messages: [] },
    },
    histories: { [KEY]: { state: "ready", messages: Array.from({ length: 60 }, (_, i) => kept(i)), more: false, earlier: "idle", loadedAt: "2026-12-18T10:00:00.000Z" } },
  });
  render(<DirectMessage />);
  frame({ type: "user_message", content: "what's going on?", id: "u1" });
  frame({ type: "typing" });
  // What the DM reads from its hub as it opens (its commands, its state) has come.
  await act(() => new Promise((r) => setTimeout(r, 0)));
  draws.composer = 0;
  draws.message = 0;
});
afterEach(cleanup);

// Typing froze while the boss was thinking: every frame of its turn drew
// the whole conversation again, the box you type in with it.
it("draws neither the box you type in nor the chat's messages again for a thinking turn's frames", () => {
  expect(screen.getByRole("group", { name: "Allan’s activity" }).hasAttribute("data-busy")).toBe(true);
  for (let i = 0; i < 20; i++) {
    frame({ type: "tool_start", content: `desk_sessions: read ${i}` });
    frame({ type: "tool_end", content: "desk_sessions (12ms, ok)" });
    frame({ type: "turn_progress", progress: { steps: [{ tool: "desk_sessions", age_ms: i * 100, took_ms: 12, ok: true }], earlier: i, earlier_ms: 0, quiet_ms: 0 } });
    frame({ type: "turn_alive" });
  }
  expect(screen.getByRole("group", { name: "Allan’s activity" }).textContent).toContain("Step 20");
  expect(draws).toEqual({ composer: 0, message: 0 });
});

it("draws the note being written as it streams, and neither the box you type in nor what was said before", () => {
  frame({ type: "stream_start", id: "n1" });
  draws.composer = 0;
  draws.message = 0;
  for (const w of ["Checking ", "the ", "sessions ", "now."]) frame({ type: "stream_delta", id: "n1", content: w });
  expect(screen.getByText("Checking the sessions now.")).toBeTruthy();
  expect(draws).toEqual({ composer: 0, message: 0 });
});

it("still draws the box for what you type while the turn runs", () => {
  const box = screen.getByRole("textbox");
  fireEvent.change(box, { target: { value: "restart anything stuck" } });
  frame({ type: "turn_alive" });
  expect((box as HTMLTextAreaElement).value).toBe("restart anything stuck");
  expect(draws.composer).toBe(1);
});
