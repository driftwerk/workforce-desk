import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChat } from "../chat/store";
import { FEATURES } from "../chat/types";
import { useDesk } from "../hub/store";
import { NO_FILTERS, useThreadFind, type FoundMatch, type FoundThread } from "./search";
import { openMatch, ThreadFindBar, type Unloaded } from "./SearchResults";
import { selectThread, useThreads } from "./store";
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
  useThreadFind.setState({ text: "", filters: NO_FILTERS, ran: null, sources: {}, older: [], asked: 0 });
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

  it.each([
    ["marks only what its hub marked", "a brunch, then a \uE000run\uE001", ["run"]],
    ["marks the words searched for where its hub marked none", undefined, ["run", "run"]],
  ])("%s", async (_, mark, marked) => {
    hub([FEATURES.threads, FEATURES.threadsSearch]);
    answers.threads = {
      threads: [{ agent: "kestrel", parent: "p1", name: "Kestrel duplicate alerts", rank: 0.5, matches: [{ id: "r1", who: { kind: "agent", id: "kestrel", name: "Kestrel" }, at: new Date().toISOString(), kind: "reply", excerpt: "a brunch, then a run", mark }] }],
      more: false,
    };
    render(<Dock />);
    type("run");
    const group = await screen.findByRole("group", { name: "Kestrel duplicate alerts" });
    expect([...group.querySelectorAll("mark")].map((m) => m.textContent)).toEqual(marked);
    expect(group.textContent).toContain("a brunch, then a run");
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

  it("names, in one line, a source that didn't answer, and still shows the others", async () => {
    hub([FEATURES.threads, FEATURES.threadsSearch]);
    useDesk.setState({ hub: { search: async () => Promise.reject(new Error("down")) } as never });
    answers.threads = {
      threads: [{ agent: "kestrel", parent: "p1", name: "Kestrel duplicate alerts", rank: 0.5, matches: [{ id: "r1", who: { kind: "agent", id: "kestrel", name: "Kestrel" }, at: new Date().toISOString(), kind: "reply", excerpt: "rate limit" }] }],
      more: false,
    };
    render(<Dock />);
    type("rate limit");
    expect(await screen.findByText("Left out, as they didn’t answer: This computer’s rooms.")).toBeTruthy();
    expect(screen.getByRole("group", { name: "Kestrel duplicate alerts" })).toBeTruthy();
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

const ALL_READ: Unloaded = { state: "done", read: () => undefined };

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
    render(<ThreadFindBar find={{ q: "rate limit", at: "d" }} pane={el} unloaded={ALL_READ} />);
    await act(async () => undefined);
    expect(screen.getByText("2 of 2")).toBeTruthy();
    expect(el.querySelector("[data-found]")?.getAttribute("data-message-id")).toBe("d");
    fireEvent.click(screen.getByRole("button", { name: "Earlier match" }));
    expect(screen.getByText("1 of 2")).toBeTruthy();
    expect(el.querySelector("[data-found]")?.getAttribute("data-message-id")).toBe("b");
    fireEvent.click(screen.getByRole("button", { name: "Earlier match" }));
    expect(screen.getByText("2 of 2"), "it wraps").toBeTruthy();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search this thread" }), { target: { value: "sync" } });
    expect(screen.getByText("1 match")).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("searchbox", { name: "Search this thread" }), { key: "Enter" });
    expect(screen.getByText("1 of 1")).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("searchbox", { name: "Search this thread" }), { key: "Escape" });
    expect(useThreads.getState().find).toBeNull();
    expect(el.querySelector("[data-found]")).toBeNull();
    el.remove();
  });

  it("says when nothing in the thread holds the words", async () => {
    const el = pane([["a", "hello"]]);
    render(<ThreadFindBar find={{ q: "rate", at: null }} pane={el} unloaded={ALL_READ} />);
    await act(async () => undefined);
    expect(screen.getByText("No matches")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Later match" }).hasAttribute("disabled")).toBe(true);
    el.remove();
  });

  it("counts only messages holding every word, unquoted, and the match its hub found by a stem", async () => {
    const el = pane([
      ["a", "the rate is fine"],
      ["b", "it hits the rate limit"],
      ["c", "the vendor limited us"],
    ]);
    render(<ThreadFindBar find={{ q: '"rate limits"', at: "c" }} pane={el} unloaded={ALL_READ} />);
    await act(async () => undefined);
    expect(screen.getByText("2 of 2")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Earlier match" }));
    expect(el.querySelector("[data-found]")?.getAttribute("data-message-id")).toBe("b");
    el.remove();
  });

  it("reads the rest of the thread while it has words, then says when the match chosen is gone", async () => {
    const el = pane([["a", "newest reply about the rate limit"]]);
    const read = vi.fn(() => {
      if (!el.querySelector('[data-message-id="old"]')) pane([["old", "the first rate limit reply"]]).childNodes.forEach((n) => el.prepend(n));
    });
    const { rerender } = render(<ThreadFindBar find={{ q: "rate limit", at: "old" }} pane={el} unloaded={{ state: "reading", read }} />);
    await act(async () => undefined);
    expect(screen.getByText("1+ matches")).toBeTruthy();
    rerender(<ThreadFindBar find={{ q: "rate limit", at: "old" }} pane={el} unloaded={{ state: "more", read }} />);
    await act(async () => new Promise((r) => setTimeout(r, 400)));
    expect(read).toHaveBeenCalledTimes(1);
    rerender(<ThreadFindBar find={{ q: "rate limit", at: "old" }} pane={el} unloaded={{ state: "done", read }} />);
    await act(async () => new Promise((r) => setTimeout(r, 400)));
    expect(el.querySelector("[data-found]")?.getAttribute("data-message-id")).toBe("old");
    expect(screen.getByText("1 of 2")).toBeTruthy();
    cleanup();
    render(<ThreadFindBar find={{ q: "rate limit", at: "gone" }} pane={el} unloaded={ALL_READ} />);
    await act(async () => undefined);
    expect(screen.getByText("No longer here")).toBeTruthy();
    el.remove();
  });

  it("reads the rest of a thread searched from its header, and looks until it's read", async () => {
    const el = pane([["a", "hello"]]);
    const read = vi.fn();
    render(<ThreadFindBar find={{ q: "quokka", at: null }} pane={el} unloaded={{ state: "more", read }} />);
    await act(async () => undefined);
    expect(read).toHaveBeenCalled();
    expect(screen.getByText("Looking…")).toBeTruthy();
    el.remove();
  });

  it("says when the rest of the thread couldn't be read, not that nothing matches", async () => {
    const el = pane([["a", "hello"]]);
    render(<ThreadFindBar find={{ q: "quokka", at: null }} pane={el} unloaded={{ state: "failed", read: () => undefined }} />);
    await act(async () => undefined);
    expect(screen.getByText("Couldn’t read it all")).toBeTruthy();
    cleanup();
    render(<ThreadFindBar find={{ q: "", at: null }} pane={el} unloaded={{ state: "failed", read: () => undefined }} />);
    await act(async () => undefined);
    expect(screen.queryByText("Couldn’t read it all")).toBeNull();
    el.remove();
  });

  it("counts a message holding any word where the words are joined by or", async () => {
    const el = pane([
      ["a", "the vendor"],
      ["b", "a quokka"],
      ["c", "nothing"],
    ]);
    render(<ThreadFindBar find={{ q: "vendor or quokka", at: null }} pane={el} unloaded={ALL_READ} />);
    await act(async () => undefined);
    expect(screen.getByText("2 matches")).toBeTruthy();
    el.remove();
  });
});

describe("a room thread's match", () => {
  it("has its thread's replies read around it before the thread opens at it", async () => {
    const page = vi.fn(async () => undefined);
    useChat.setState({ hubs: [] as never, roster: [] as never, hubFeatures: {} });
    useDesk.setState({
      hub: { search: async () => [{ roomId: "r1", message: { id: "m9", roomId: "r1", threadId: "t1", author: "desk", content: "rate limit again", createdAt: new Date().toISOString() }, snippet: "\uE000rate limit\uE001 again" }] } as never,
      rooms: { r1: { id: "r1", name: "releases" } } as never,
      page,
    } as never);
    render(<Dock />);
    type("rate limit");
    const group = await screen.findByRole("group", { name: "A thread" });
    fireEvent.click(within(group).getAllByRole("button")[0]!);
    await act(async () => undefined);
    expect(page).toHaveBeenCalledWith("r1", "t1", { around: "m9" });
    expect(useThreads.getState()).toMatchObject({ selected: { kind: "room", room: "r1", thread: "t1" }, find: { q: "rate limit", at: "m9" } });
  });

  it("opens only if nothing else was opened while its replies were read", async () => {
    let done = () => undefined as void;
    useDesk.setState({ page: vi.fn(() => new Promise<void>((r) => (done = r))) } as never);
    selectThread(null);
    const thread = (room: string) => ({ name: room, target: { kind: "thread", ref: { kind: "room", room, thread: "t" } } }) as FoundThread;
    const match = { id: "m" } as FoundMatch;
    const slow = openMatch(thread("slow"), match, "q");
    selectThread({ kind: "dm", hub: "h", agent: "a", parent: "p" });
    done();
    await slow;
    expect(useThreads.getState().selected).toMatchObject({ kind: "dm" });
    const first = openMatch(thread("first"), match, "q");
    const firstDone = done;
    const second = openMatch(thread("second"), match, "q");
    done();
    firstDone();
    await Promise.all([first, second]);
    expect(useThreads.getState().selected).toMatchObject({ room: "second" });
  });
});
