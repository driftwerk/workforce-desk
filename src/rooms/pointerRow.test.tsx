import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { WorkChannel } from "../chat/channels";
import { useChat } from "../chat/store";
import type { ChatMessage } from "../chat/types";
import { resetNeeds, useNeedsYou } from "../needs/store";
import { PointerRow } from "./ChannelRows";

const net = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock("../hub/net", async (original) => ({
  ...(await original<typeof import("../hub/net")>()),
  pairedHub: () => net,
}));

afterEach(() => {
  cleanup();
  resetNeeds();
  useChat.setState({ hubs: [], roster: [], channels: {} });
});

it("only turns down a request to talk a channel asks, and opens it on the chat's own hub to allow it", async () => {
  const card = { itemId: "it-9", question: "Desk wants to talk to quill?", options: ["Allow once", "Allow for this pair", "No"] };
  net.fetch.mockResolvedValue({
    ok: true,
    status: 200,
    headers: new Headers({ "content-type": "application/json" }),
    json: async () => ({ messages: [{ id: "m-2", from: "agent", text: card.question, desk: { item: card } }] }),
  });
  useChat.setState({
    hubs: [
      { id: "home", label: "This computer", url: "http://home", local: true, revision: "t" },
      { id: "far", label: "Harbor", url: "https://far", local: false, revision: "t" },
    ],
    roster: [{ hubId: "far", id: "robin", name: "Robin", model: null, provider: null, isDefault: false }],
    channels: { "far/robin": [{ conversation: "c-1", anchor: "row-1", title: "Billing export" } as WorkChannel] },
  });
  const message: ChatMessage = {
    id: "p1",
    role: "assistant",
    content: "#Billing export · needs you: Desk wants to talk to quill?",
    at: "2026-12-18T10:48:00Z",
    status: "complete",
    tools: [],
    pointer: { conversation: "c-1", updates: 1, itemId: "it-9" },
  };
  render(<PointerRow message={message} />);
  const answers = await screen.findByRole("group", { name: "Your answer: Desk wants to talk to quill?" });
  expect(within(answers).getAllByRole("button").map((b) => b.textContent)).toEqual(["Open the request to allow it", "No", "Hold, I'll look"]);
  fireEvent.click(within(answers).getByRole("button", { name: "Open the request to allow it" }));
  expect(useNeedsYou.getState().picked).toEqual({ hubId: "far", id: "it-9" });
});
