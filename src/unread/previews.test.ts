import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HubMessage } from "../chat/history";
import type { ChatMessage } from "../chat/types";

const page = vi.hoisted(() => ({ messages: [] as HubMessage[] }));
vi.mock("../chat/history", async (real) => ({
  ...(await real<object>()),
  readConversation: vi.fn(async () => ({ messages: page.messages, more: false })),
}));

const { useChat } = await import("../chat/store");
const { forgetPreviews, useDmPreview } = await import("./previews");

const KEY = "dw/allan";
const said = (id: string, from: string, text: string, mark?: HubMessage["mark"]): HubMessage => ({ id, from, text, at: "2026-12-27T09:00:00Z", ...(mark ? { mark } : {}) });
const shown = (id: string, over: Partial<ChatMessage>): ChatMessage => ({ id, role: "assistant", content: "", at: "2026-12-27T09:00:00Z", status: "complete", tools: [], ...over });
const preview = (last: string | null) => renderHook(() => useDmPreview(KEY, last)).result;

beforeEach(() => {
  forgetPreviews();
  useChat.setState({ hubs: [{ id: "dw", label: "Atlas", url: "http://atlas.test", local: false, revision: "" }], histories: {} });
});
afterEach(() => vi.clearAllMocks());

describe("a DM's preview", () => {
  it("is never a boss's working note, read from its hub, even where the newest one is named", async () => {
    page.messages = [
      said("u1", "user", "how is the export?"),
      said("t1", "agent", "The export is merged.", { told: true }),
      said("n1", "agent", "| PR | Checks |\n| --- | --- |", { note: true }),
    ];
    const latest = preview(null);
    await waitFor(() => expect(latest.current).toEqual({ line: "The export is merged.", name: "" }));
    forgetPreviews();
    const named = preview("n1");
    await waitFor(() => expect(named.current).toEqual({ line: "The export is merged.", name: "" }));
  });

  it("is its words to you, a card a note carries, or an ordinary answer", async () => {
    page.messages = [said("a1", "agent", "Done: 3 files changed.")];
    const answer = preview("a1");
    await waitFor(() => expect(answer.current?.line).toBe("Done: 3 files changed."));
    forgetPreviews();
    page.messages = [said("c1", "agent", "Which branch?\n\n```wf-form\n{}\n```", { note: true })];
    const card = preview(null);
    await waitFor(() => expect(card.current?.line).toBe("Which branch?"));
  });

  it("is read from the DM where it's open, past its working notes", () => {
    useChat.setState({
      histories: {
        [KEY]: {
          state: "ready",
          messages: [shown("t1", { content: "Merged.", told: true }), shown("n1", { content: "Watching CI.", note: true })],
          more: false,
          earlier: "idle",
          loadedAt: null,
        },
      },
    });
    expect(preview(null).current?.line).toBe("Merged.");
    expect(preview("n1").current?.line).toBe("Merged.");
    expect(preview("t1").current?.line).toBe("Merged.");
  });
});
