import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChat } from "../chat/store";
import { FEATURES } from "../chat/types";
import { useDesk } from "../hub/store";
import { NO_FILTERS, useThreadFind } from "./search";
import { ThreadFindBar, type Unloaded } from "./SearchResults";
import { useThreads } from "./store";
import { ThreadsDock, useThreadPanel, useThreadsLayout } from "./ThreadsView";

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
const answers = vi.hoisted(() => ({ threads: {} as unknown, dm: [] as unknown[], status: 200, urls: [] as string[] }));
vi.mock("../hub/net", async (orig) => ({
  ...(await orig<typeof import("../hub/net")>()),
  pairedHub: () => ({
    fetch: async (_method: string, url: string) => {
      answers.urls.push(url);
      return new Response(JSON.stringify(answers.threads), { status: answers.status });
    },
    socket: () => {
      throw new Error("no sockets here");
    },
  }),
}));
vi.mock("../chat/search", async (orig) => ({
  ...(await orig<typeof import("../chat/search")>()),
  searchDm: async () => ({ matches: answers.dm, more: false }),
}));

/** A hub with `features` and its agent Kestrel, whose chat main shows. */
const hub = (features: string[]) => {
  useChat.setState({
    hubs: [{ id: "h", label: "Team hub", url: "http://hub.test", local: false }] as never,
    roster: [{ hubId: "h", id: "kestrel", name: "Kestrel", model: null, provider: null, isDefault: false }] as never,
    rosterRead: true,
    activeAgent: "h/kestrel",
    hubFeatures: { h: new Set([FEATURES.dmThreads, ...features]) },
  });
  useDesk.setState({ view: "rooms", activeRoom: null });
};

function Dock() {
  const thread = useThreadPanel();
  return (
    <>
      {thread?.element}
      <ThreadsDock layout={useThreadsLayout(thread ? 1 : 0, !!thread)} />
    </>
  );
}

Element.prototype.scrollIntoView = () => {};

const fresh = useThreads.getState();
beforeEach(() => {
  useThreads.setState({ ...fresh, open: true }, true);
  useThreadFind.setState({ text: "", filters: NO_FILTERS, ran: null, scope: null, sources: {}, older: [], asked: 0 });
  answers.urls = [];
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

  it("names, in one line, its hub when it didn't answer", async () => {
    hub([FEATURES.threads, FEATURES.threadsSearch]);
    answers.status = 503;
    render(<Dock />);
    type("rate limit");
    expect(await screen.findByText("Left out, as they didn’t answer: Team hub.")).toBeTruthy();
    answers.status = 200;
  });


  it("shows another agent's chat none of the last agent's results, and asks its hub for that agent's alone", async () => {
    hub([FEATURES.threads, FEATURES.threadsSearch]);
    useChat.setState({
      roster: [
        { hubId: "h", id: "kestrel", name: "Kestrel", model: null, provider: null, isDefault: false },
        { hubId: "h", id: "wren", name: "Wren", model: null, provider: null, isDefault: false },
      ] as never,
    });
    const said = (agent: string, name: string) => ({
      threads: [{ agent, parent: `${agent}-p`, name, rank: 0.5, matches: [{ id: `${agent}-r`, who: { kind: "agent", id: agent, name: agent }, at: new Date().toISOString(), kind: "reply", excerpt: "the rate limit" }] }],
      more: false,
    });
    answers.threads = said("kestrel", "Kestrel's rate limit");
    render(<Dock />);
    type("rate");
    expect(await screen.findByRole("group", { name: "Kestrel's rate limit" })).toBeTruthy();
    answers.threads = said("wren", "Wren's rate limit");
    act(() => useChat.setState({ activeAgent: "h/wren" }));
    expect(screen.queryByRole("group", { name: "Kestrel's rate limit" })).toBeNull();
    expect(screen.getByText("Searching…")).toBeTruthy();
    expect(await screen.findByRole("group", { name: "Wren's rate limit" })).toBeTruthy();
    expect(answers.urls.map((u) => new URL(u, "http://x").searchParams.get("agent"))).toEqual(["kestrel", "wren"]);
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

describe("a search", () => {
  it("covers the open agent's threads alone, its rooms and other agents left out", async () => {
    useChat.setState({
      hubs: [{ id: "h", label: "Team hub", url: "http://hub.test", local: false }] as never,
      roster: [
        { hubId: "h", id: "kestrel", name: "Kestrel", isDefault: false },
        { hubId: "h", id: "wren", name: "Wren", isDefault: true },
      ] as never,
      rosterRead: true,
      activeAgent: "h/kestrel",
      hubFeatures: { h: new Set([FEATURES.dmThreads, FEATURES.threads, FEATURES.threadsSearch]) },
    });
    const search = vi.fn(async () => []);
    useDesk.setState({ view: "rooms", activeRoom: null, hub: { search } as never });
    answers.threads = {
      threads: [
        { agent: "kestrel", parent: "p1", name: "Kestrel duplicate alerts", rank: 0.5, matches: [{ id: "r1", who: { kind: "agent", id: "kestrel", name: "Kestrel" }, at: new Date().toISOString(), kind: "reply", excerpt: "rate limit" }] },
        { agent: "wren", parent: "w1", name: "Wren rate limits", rank: 0.6, matches: [{ id: "r2", who: { kind: "agent", id: "wren", name: "Wren" }, at: new Date().toISOString(), kind: "reply", excerpt: "rate limit" }] },
      ],
      more: false,
    };
    render(<Dock />);
    type("rate limit");
    expect(await screen.findByRole("group", { name: "Kestrel duplicate alerts" })).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Wren rate limits" })).toBeNull();
    expect(search).not.toHaveBeenCalled();
  });
});

