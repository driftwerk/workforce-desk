import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChat } from "../chat/store";
import { FEATURES } from "../chat/types";
import { useDesk } from "../hub/store";
import { NO_FILTERS, useThreadFind } from "./search";
import { ThreadFindBar } from "./SearchResults";
import { useThreads } from "./store";
import { ThreadsDock, useThreadsLayout } from "./ThreadsView";

// The Threads view's search, as the person meets it: results for what's
// typed, grouped by thread; a match opening its thread at the reply; an
// older hub's one line; and the search inside a thread, "2 of 3 ↑ ↓".

vi.mock("@workforce/rich", () => ({
  RichHostProvider: ({ children }: { children: ReactNode }) => children,
  RichMarkdown: ({ text }: { text: string }) => text,
}));
vi.mock("../chat/thread", async (orig) => ({
  ...(await orig<typeof import("../chat/thread")>()),
  fetchThreadPage: async () => [
    { parent: "p1", replies: 4, lastAt: new Date().toISOString(), authors: ["agent"], working: false, name: "Kestrel duplicate alerts", snippet: null, mark: "running", helper: null, origin: null, unread: null, anchor: null },
  ],
}));
vi.mock("../chat/history", async (orig) => ({
  ...(await orig<typeof import("../chat/history")>()),
  fetchHistory: async () => ({ messages: [], more: false }),
}));
const answers = vi.hoisted(() => ({ threads: {} as unknown, dm: [] as unknown[] }));
vi.mock("../hub/net", async (orig) => ({
  ...(await orig<typeof import("../hub/net")>()),
  pairedHub: () => ({
    fetch: async () => new Response(JSON.stringify(answers.threads), { status: 200 }),
    socket: () => {
      throw new Error("no sockets here");
    },
  }),
}));
vi.mock("../chat/search", async (orig) => ({
  ...(await orig<typeof import("../chat/search")>()),
  searchDm: async () => ({ matches: answers.dm, more: false }),
}));

const hub = (features: string[]) =>
  useChat.setState({
    hubs: [{ id: "h", label: "Team hub", url: "http://hub.test", local: false }] as never,
    roster: [{ hubId: "h", id: "kestrel", name: "Kestrel", model: null, provider: null, isDefault: false }] as never,
    rosterRead: true,
    hubFeatures: { h: new Set([FEATURES.dmThreads, ...features]) },
  });

function Dock() {
  return <ThreadsDock layout={useThreadsLayout(0)} />;
}

Element.prototype.scrollIntoView = () => {};

const fresh = useThreads.getState();
beforeEach(() => {
  useThreads.setState({ ...fresh, open: true }, true);
  useThreadFind.setState({ text: "", filters: NO_FILTERS, sources: {}, older: [], asked: 0 });
  useDesk.setState({ hub: null });
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
});
afterEach(cleanup);

const type = (text: string) => fireEvent.change(screen.getByRole("searchbox", { name: "Search threads and replies" }), { target: { value: text } });

describe("searching threads", () => {
  it("shows the matches inside replies, grouped by thread, and a match opens its thread at it", async () => {
    hub([FEATURES.threads, FEATURES.threadsSearch]);
    useChat.setState({ watchDm: () => undefined, release: () => undefined } as never);
    answers.threads = {
      threads: [
        {
          agent: "kestrel",
          parent: "p1",
          name: "Kestrel duplicate alerts",
          rank: 0.5,
          matches: [
            { id: "r1", who: { kind: "agent", id: "kestrel", name: "Kestrel" }, at: new Date().toISOString(), kind: "reply", excerpt: "…the alert API has its own rate limit, so the retry fires on a 429" },
            { id: "p1", who: { kind: "you", id: "you", name: "You" }, at: new Date().toISOString(), kind: "anchor", excerpt: "why do alerts post twice" },
          ],
        },
      ],
      more: false,
    };
    render(<Dock />);
    type("rate limit");
    expect(await screen.findByRole("heading", { name: "Results for “rate limit”" })).toBeTruthy();
    const group = await screen.findByRole("group", { name: "Kestrel duplicate alerts" });
    expect(within(group).getByText("Kestrel’s DM", { exact: false })).toBeTruthy();
    expect(await within(group).findByText("Running"), "the list's mark").toBeTruthy();
    expect(screen.getByText("2 matches in 1 thread · best match first")).toBeTruthy();
    const reply = within(group).getAllByRole("button")[0]!;
    expect(reply.textContent).toContain("Kestrel · ");
    expect(reply.textContent).toContain("· reply");
    expect(reply.querySelector("mark")?.textContent, "the phrase marked whole").toBe("rate limit");
    fireEvent.click(reply);
    expect(useThreads.getState()).toMatchObject({ selected: { kind: "dm", hub: "h", agent: "kestrel", parent: "p1" }, find: { q: "rate limit", at: "r1" } });
    expect(await screen.findByRole("searchbox", { name: "Search this thread" })).toBeTruthy();
  });

  it("says so in one line when no thread matches, and points to what Desk remembers", async () => {
    hub([FEATURES.threads, FEATURES.threadsSearch]);
    answers.threads = { threads: [], more: false };
    render(<Dock />);
    type("nothing like it");
    expect(await screen.findByText("No threads match “nothing like it”. Search what Desk remembers with ⌘K.")).toBeTruthy();
  });

  it("searches an older hub's DMs and says, in one line, that it can't search inside threads", async () => {
    hub([FEATURES.search]);
    answers.dm = [{ id: "d1", from: "agent", at: new Date().toISOString(), excerpt: "the rate limit is per minute" }];
    render(<Dock />);
    type("rate limit");
    expect(await screen.findByRole("group", { name: "Your DM with Kestrel" })).toBeTruthy();
    expect(screen.getByText("Team hub can’t search inside threads yet, so only its DMs are searched.")).toBeTruthy();
    expect(screen.getByRole("group", { name: "Your DM with Kestrel" }).textContent).toContain("· message");
  });

  it("goes back to the list when the field is cleared with Escape", async () => {
    hub([FEATURES.threads, FEATURES.threadsSearch]);
    answers.threads = { threads: [], more: false };
    render(<Dock />);
    type("rate");
    expect(await screen.findByRole("heading", { name: "Results for “rate”" })).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("searchbox", { name: "Search threads and replies" }), { key: "Escape" });
    expect(screen.getByRole("heading", { name: "Threads" })).toBeTruthy();
    expect(useThreadFind.getState().text).toBe("");
  });
});

/** A thread's messages, as the pane draws them. */
const pane = (said: [string, string][]): HTMLElement => {
  const el = document.createElement("section");
  for (const [id, text] of said) {
    const row = document.createElement("article");
    row.dataset.messageId = id;
    const body = document.createElement("div");
    body.className = "msg-body";
    body.textContent = text;
    row.append(body);
    el.append(row);
  }
  document.body.append(el);
  return el;
};

describe("searching inside a thread", () => {
  it("opens at the match chosen, counts the messages that hold the words, and steps through them", async () => {
    const el = pane([
      ["a", "The sync job fails at 02:00"],
      ["b", "the job hits the rate limit and gives up"],
      ["c", "nothing here"],
      ["d", "no rate limit errors. Closing this."],
    ]);
    render(<ThreadFindBar find={{ q: "rate limit", at: "d" }} pane={el} />);
    await act(async () => undefined);
    expect(screen.getByText("2 of 2")).toBeTruthy();
    expect(el.querySelector("[data-found]")?.getAttribute("data-message-id")).toBe("d");
    fireEvent.click(screen.getByRole("button", { name: "Earlier match" }));
    expect(screen.getByText("1 of 2")).toBeTruthy();
    expect(el.querySelector("[data-found]")?.getAttribute("data-message-id")).toBe("b");
    fireEvent.click(screen.getByRole("button", { name: "Earlier match" }));
    expect(screen.getByText("2 of 2"), "it wraps").toBeTruthy();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search this thread" }), { target: { value: "sync" } });
    expect(screen.getByText("0 of 1")).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("searchbox", { name: "Search this thread" }), { key: "Enter" });
    expect(screen.getByText("1 of 1")).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("searchbox", { name: "Search this thread" }), { key: "Escape" });
    expect(useThreads.getState().find).toBeNull();
    expect(el.querySelector("[data-found]")).toBeNull();
    el.remove();
  });

  it("says when nothing in the thread holds the words", async () => {
    const el = pane([["a", "hello"]]);
    render(<ThreadFindBar find={{ q: "rate", at: null }} pane={el} />);
    await act(async () => undefined);
    expect(screen.getByText("No matches")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Later match" }).hasAttribute("disabled")).toBe(true);
    el.remove();
  });
});
