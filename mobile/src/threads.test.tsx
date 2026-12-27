import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "../../src/chat/types";
import { workspace } from "../dev/data";
import { StubNative } from "../dev/native";
import { RemoteHub } from "../dev/remote";
import { cannotReply, contextFor, keepsThreads } from "./threads";
import type { Place } from "./places";

let native: StubNative;
let close: (() => void) | undefined;

const LISTS = ["desk.dm_threads", "desk.threads"];
const SEARCHES = [...LISTS, "desk.threads_search", "desk.search"];
const NOW = "2026-12-27T10:00:00Z";

const AGENTS = [
  { id: "scout", name: "Scout", default: true },
  { id: "ledger", name: "Ledger" },
];

const joins = (id: string, link: string[], over: Parameters<typeof workspace>[1] = {}): RemoteHub => {
  const hub = new RemoteHub(id, AGENTS, () => native.cut(id));
  hub.link = link;
  native.hubs.set(id, hub.as());
  native.workspaces = { ...native.workspaces, hubs: [...native.workspaces.hubs, workspace(id, over)] };
  return hub;
};

/** Hub `hub` with the person's message `parent` in its DM, a thread on it
 *  named `name`, and `replies` in it. */
const threaded = (hub: RemoteHub, { name = "Fix the flaky upload test", replies = ["Found it: the retry loop never waits."], mark = "needs", unread = 1, agent = "scout" } = {}): string => {
  hub.keep(agent, { from: "user", text: "Can you look at the upload test?", at: "2026-12-27T09:00:00Z" });
  const parent = hub.saidWith(agent).at(-1)!.id;
  replies.forEach((text, i) => hub.keep(`${agent}#${parent}`, { text, at: `2026-12-27T09:1${i}:00Z` }));
  hub.threads[agent] = [
    {
      parent,
      replies: replies.length,
      last_at: "2026-12-27T09:30:00Z",
      authors: ["agent"],
      name,
      mark,
      snippet: replies.length ? { who: "agent", text: replies.at(-1), at: "2026-12-27T09:30:00Z" } : null,
      unread: { count: unread, for_you: unread },
    },
  ];
  return parent;
};

const open = async (): Promise<void> => {
  vi.resetModules();
  const [{ App }, { listenToComputers }, { followDesks }, { restoreTheme }, { listenToWorkspaces }] = await Promise.all([
    import("./App"),
    import("./computers"),
    import("./live"),
    import("./theme"),
    import("./workspaces"),
  ]);
  restoreTheme();
  const stop = followDesks();
  close = () => {
    cleanup();
    stop();
    close = undefined;
  };
  await Promise.all([listenToComputers(), listenToWorkspaces()]);
  await act(async () => void render(<App />));
};

const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const tab = (name: RegExp): boolean => fireEvent.click(within(screen.getByRole("navigation")).getByRole("button", { name }));
const threadsTab = async (): Promise<void> => {
  await within(await screen.findByRole("navigation")).findByRole("button", { name: /Threads/ });
  await pass(0);
  tab(/Threads/);
  await pass(0);
};
const search = async (q: string): Promise<void> => {
  fireEvent.change(screen.getByRole("searchbox", { name: "Search threads and replies" }), { target: { value: q } });
  await pass(300);
};

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date(NOW));
  localStorage.clear();
  vi.stubGlobal("ResizeObserver", class {
    observe(): void {}
    disconnect(): void {}
  });
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }));
  Element.prototype.scrollIntoView ??= () => undefined;
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  native = new StubNative().install();
});
afterEach(() => {
  close?.();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the Threads page", () => {
  it("lists each thread in two lines, with its mark, what’s unread and where it is", async () => {
    const hub = joins("w", LISTS);
    threaded(hub);
    await open();
    await threadsTab();
    const row = await screen.findByRole("button", { name: /Fix the flaky upload test/ });
    expect(within(row).getByText("Needs you")).toBeDefined();
    expect(within(row).getByLabelText("Unread")).toBeDefined();
    expect(within(row).getByText(/the retry loop never waits/)).toBeDefined();
    expect(within(row).getByText("Main")).toBeDefined();
    expect(row.dataset.unread).toBe("true");
  });

  it("filters by what a thread is waiting on, and says when nothing is left", async () => {
    const hub = joins("w", LISTS);
    threaded(hub, { mark: "done", unread: 0 });
    await open();
    await threadsTab();
    expect(await screen.findByRole("button", { name: /Fix the flaky upload test/ })).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: /^Needs you/, pressed: false }));
    expect(screen.queryByRole("button", { name: /Fix the flaky upload test/ })).toBeNull();
    expect(screen.getByText("No thread needs you")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: /^Finished/ }));
    expect(screen.getByRole("button", { name: /Fix the flaky upload test/ })).toBeDefined();
  });

  it("says there are no threads yet, and names a place too old to list them", async () => {
    joins("w", LISTS);
    joins("v", [], { name: "Old Works" });
    await open();
    await threadsTab();
    expect(await screen.findByText("No threads yet")).toBeDefined();
    expect(screen.getByText(/Old Works is too old to list threads/)).toBeDefined();
  });

  it("names a place with no link as too old, rather than waiting on it", async () => {
    joins("w", LISTS);
    joins("v", LISTS, { name: "Linkless Works" }).hasLink = false;
    await open();
    await threadsTab();
    expect(await screen.findByText(/Linkless Works is too old to list threads/)).toBeDefined();
    expect(screen.getByText("No threads yet")).toBeDefined();
    expect(screen.queryByText("Getting your threads…")).toBeNull();
  });
});

describe("searching threads", () => {
  it("finds replies at a place that searches threads, and opens the thread at the match", async () => {
    const hub = joins("w", SEARCHES);
    const parent = threaded(hub);
    const reply = hub.saidWith(`scout#${parent}`)[0]!.id;
    hub.found = [{ agent: "scout", parent, name: "Fix the flaky upload test", matches: [{ id: reply, at: "2026-12-27T09:10:00Z", who: { kind: "agent" }, kind: "reply", excerpt: "Found it: the retry loop never waits." }] }];
    await open();
    await threadsTab();
    await search("retry loop");
    const card = await screen.findByRole("region", { name: "Fix the flaky upload test" });
    expect(within(card).getByText("retry loop").tagName).toBe("MARK");
    expect(screen.queryByText(/can only search each chat’s own messages/)).toBeNull();
    fireEvent.click(within(card).getByRole("button"));
    expect(await screen.findByText(/1 of 1 for “retry loop”/)).toBeDefined();
    await waitFor(() => expect(document.querySelector(`[data-message-id="${reply}"]`)?.getAttribute("data-hit")).toBe("true"));
  });

  it("names a place too old to search at all, beside what the others found", async () => {
    const hub = joins("w", SEARCHES);
    const parent = threaded(hub);
    const reply = hub.saidWith(`scout#${parent}`)[0]!.id;
    hub.found = [{ agent: "scout", parent, name: "Fix the flaky upload test", matches: [{ id: reply, at: "2026-12-27T09:10:00Z", who: { kind: "agent" }, kind: "reply", excerpt: "Found it: the retry loop never waits." }] }];
    joins("v", LISTS, { name: "Old Works" });
    joins("u", LISTS, { name: "Linkless Works" }).hasLink = false;
    await open();
    await threadsTab();
    await search("retry loop");
    expect(await screen.findByRole("region", { name: "Fix the flaky upload test" })).toBeDefined();
    expect(screen.getByText(/Old Works and Linkless Works are too old to search/)).toBeDefined();
    expect(screen.queryByText(/didn’t answer/)).toBeNull();
  });

  it("searches each chat’s own messages at an older place, and says so", async () => {
    const hub = joins("w", ["desk.dm_threads", "desk.search"]);
    hub.keep("scout", { text: "The deploy finished at noon.", at: "2026-12-27T08:00:00Z" });
    await open();
    await threadsTab();
    await search("deploy");
    expect(await screen.findByText(/can only search each chat’s own messages, not the replies in threads/)).toBeDefined();
    const card = await screen.findByRole("region", { name: "Main" });
    expect(within(card).getByText(/opens the chat/)).toBeDefined();
    fireEvent.click(within(card).getByRole("button"));
    expect(await screen.findByText("The deploy finished at noon.")).toBeDefined();
  });

  it("names a place that didn’t answer, and shows what the others found", async () => {
    const hub = joins("w", SEARCHES);
    const parent = threaded(hub);
    hub.found = [{ agent: "scout", parent, name: "Fix the flaky upload test", matches: [{ id: "x", at: "2026-12-27T09:10:00Z", who: { kind: "you" }, kind: "anchor", excerpt: "upload" }] }];
    const down = joins("v", SEARCHES, { name: "Far Works" });
    down.fails = { status: 500, body: { error: "down" } };
    await open();
    await threadsTab();
    await search("upload");
    expect(await screen.findByText(/Far Works didn’t answer: its threads aren’t searched/)).toBeDefined();
    expect(screen.getByRole("region", { name: "Fix the flaky upload test" })).toBeDefined();
  });

  it("says when nothing matches", async () => {
    joins("w", SEARCHES);
    await open();
    await threadsTab();
    await search("nothing like this");
    expect(await screen.findByText("No matches in your threads")).toBeDefined();
  });
});

describe("a thread’s page", () => {
  it("shows the message it’s on and its replies, and reads it", async () => {
    const hub = joins("w", LISTS);
    threaded(hub, { replies: ["First look: it times out.", "Fixed in the retry loop."] });
    await open();
    await threadsTab();
    fireEvent.click(await screen.findByRole("button", { name: /Fix the flaky upload test/ }));
    const log = await screen.findByRole("log", { name: "Thread: Fix the flaky upload test" });
    expect(await within(log).findByText("Can you look at the upload test?")).toBeDefined();
    expect(await within(log).findByText("Fixed in the retry loop.")).toBeDefined();
    expect(within(log).getByText("2 replies")).toBeDefined();
  });

  it("says a thread with only notes has no replies yet", async () => {
    const hub = joins("w", LISTS);
    const parent = threaded(hub, { replies: [] });
    hub.keep(`scout#${parent}`, { text: "", from: "system", mark: { note: true } as never });
    await open();
    await threadsTab();
    fireEvent.click(await screen.findByRole("button", { name: /Fix the flaky upload test/ }));
    expect(await screen.findByText("No replies yet")).toBeDefined();
  });

  it("sends a reply on the thread’s own line, with the chat up to its message, and reads it there", async () => {
    const hub = joins("w", LISTS);
    const parent = threaded(hub);
    await open();
    await threadsTab();
    fireEvent.click(await screen.findByRole("button", { name: /Fix the flaky upload test/ }));
    const box = await screen.findByRole("textbox", { name: "Reply in the thread" });
    fireEvent.change(box, { target: { value: "Ship it" } });
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Send" })));
    await waitFor(() => expect(hub.heard.filter((f) => f.type === "chat")).toHaveLength(1));
    const [frame] = hub.heard.filter((f) => f.type === "chat");
    expect(frame).toMatchObject({ content: "Ship it", channel: `desk:thread:${parent}`, desk: { place: { kind: "dm", thread: parent } } });
    expect((frame!.desk as { context: unknown[] }).context).toEqual([{ from: "You", text: "Can you look at the upload test?" }]);
    expect(await within(screen.getByRole("log")).findByText(`w heard: Ship it`)).toBeDefined();
    await waitFor(() => expect((screen.getByRole("textbox", { name: "Reply in the thread" }) as HTMLTextAreaElement).value).toBe(""));
    expect(hub.askedOf("scout")).toEqual(["Can you look at the upload test?"]);
  });

  it("reads a thread of a chat never opened with the messages around it, for its answers and a reply’s lines", async () => {
    const hub = joins("w", LISTS);
    hub.keep("ledger", { text: "The invoices are in.", at: "2026-12-27T08:50:00Z" });
    const parent = threaded(hub, { agent: "ledger", name: "Invoice check", mark: "running" });
    hub.keep("ledger", { text: "All three match now.", at: "2026-12-27T09:40:00Z", mark: { told: true, in_reply_to: parent } as never });
    await open();
    await threadsTab();
    fireEvent.click(await screen.findByRole("button", { name: /Invoice check/ }));
    const log = await screen.findByRole("log", { name: "Thread: Invoice check" });
    expect(await within(log).findByText("All three match now.")).toBeDefined();
    expect(within(log).getByText("Can you look at the upload test?")).toBeDefined();
    fireEvent.change(await screen.findByRole("textbox", { name: "Reply in the thread" }), { target: { value: "Thanks" } });
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Send" })));
    await waitFor(() => expect(hub.heard.filter((f) => f.type === "chat")).toHaveLength(1));
    expect((hub.heard.find((f) => f.type === "chat")!.desk as { context: unknown[] }).context).toEqual([
      { from: "Ledger", text: "The invoices are in." },
      { from: "You", text: "Can you look at the upload test?" },
    ]);
  });

  it("highlights the message a thread is on when a search opened it there", async () => {
    const hub = joins("w", SEARCHES);
    const parent = threaded(hub);
    hub.found = [{ agent: "scout", parent, name: "Fix the flaky upload test", matches: [{ id: parent, at: "2026-12-27T09:00:00Z", who: { kind: "you" }, kind: "anchor", excerpt: "Can you look at the upload test?" }] }];
    await open();
    await threadsTab();
    await search("upload");
    fireEvent.click(within(await screen.findByRole("region", { name: "Fix the flaky upload test" })).getByRole("button"));
    await waitFor(() => expect(document.querySelector(`[data-message-id="${parent}"]`)?.getAttribute("data-hit")).toBe("true"));
    expect(screen.getByText(/1 of 1 for “upload”/)).toBeDefined();
  });

  it("sends a reply lost on its way again as the same message", async () => {
    const hub = joins("w", LISTS);
    threaded(hub);
    hub.does.push("lostBefore");
    await open();
    await threadsTab();
    fireEvent.click(await screen.findByRole("button", { name: /Fix the flaky upload test/ }));
    fireEvent.change(await screen.findByRole("textbox", { name: "Reply in the thread" }), { target: { value: "Ship it" } });
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Send" })));
    expect(await screen.findByText(/it may not have arrived/)).toBeDefined();
    await pass(5_000);
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Send" })));
    await waitFor(() => expect(hub.heard.filter((f) => f.type === "chat")).toHaveLength(2));
    const [first, again] = hub.heard.filter((f) => f.type === "chat").map((f) => (f.desk as { message: string }).message);
    expect(again).toBe(first);
  });

  it("keeps a reply that wasn’t taken, and says why", async () => {
    const hub = joins("w", LISTS);
    threaded(hub);
    hub.does.push("busy");
    await open();
    await threadsTab();
    fireEvent.click(await screen.findByRole("button", { name: /Fix the flaky upload test/ }));
    const box = await screen.findByRole("textbox", { name: "Reply in the thread" });
    fireEvent.change(box, { target: { value: "Ship it" } });
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Send" })));
    expect(await screen.findByText("Scout is busy with something else. Try again in a moment.")).toBeDefined();
    expect((screen.getByRole("textbox", { name: "Reply in the thread" }) as HTMLTextAreaElement).value).toBe("Ship it");
  });

  it("won’t send a command in a thread", async () => {
    const hub = joins("w", LISTS);
    threaded(hub);
    await open();
    await threadsTab();
    fireEvent.click(await screen.findByRole("button", { name: /Fix the flaky upload test/ }));
    fireEvent.change(await screen.findByRole("textbox", { name: "Reply in the thread" }), { target: { value: "/new" } });
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Send" })));
    expect(screen.getByText(/A command can’t be sent in a thread/)).toBeDefined();
    expect(hub.heard.filter((f) => f.type === "chat")).toEqual([]);
  });
});

describe("a chat’s threads", () => {
  it("quotes the message a helper’s answer answers, and opens the thread on a message from its chip", async () => {
    const hub = joins("w", LISTS);
    const parent = threaded(hub);
    hub.keep("scout", { text: "All green now.", at: "2026-12-27T09:40:00Z", mark: { told: true, in_reply_to: parent } as never });
    await open();
    const quote = await screen.findByText(/↳ answering “Can you look at the upload test\?”/);
    expect(quote.closest("article")?.textContent).toContain("All green now.");
    const chip = await screen.findByRole("button", { name: /Fix the flaky upload test/ });
    expect(within(chip).getByText(/1 reply/)).toBeDefined();
    fireEvent.click(chip);
    const log = await screen.findByRole("log", { name: "Thread: Fix the flaky upload test" });
    expect(await within(log).findByText("All green now.")).toBeDefined();
  });
});

describe("replying from the phone", () => {
  const place = (kind: "computer" | "workspace"): Place => ({ id: "c", kind, name: "Home Mac" }) as unknown as Place;

  it("isn’t for a thread on a computer, which takes no replies from a phone", () => {
    expect(cannotReply("c/scout#m1", place("computer"), "Home Mac", "Scout")).toBe("Replies to a thread can’t go from this phone through Home Mac. Reply in Desk on your computer.");
  });

  it("needs a place that keeps threads", () => {
    expect(keepsThreads(null)).toBe(false);
    expect(keepsThreads(new Set(["desk.search"]))).toBe(false);
    expect(keepsThreads(new Set(["desk.dm_threads"]))).toBe(true);
  });

  it("carries the chat before the message, unless that message began the thread", () => {
    const said = (m: Pick<ChatMessage, "id" | "role" | "content"> & Partial<ChatMessage>): ChatMessage => ({ at: NOW, status: "complete", tools: [], ...m });
    const main = [
      said({ id: "a", role: "assistant", content: "Tests are red." }),
      said({ id: "m1", role: "user", content: "Look into it" }),
      said({ id: "m2", role: "user", content: "Start a thread on this", startsThread: true }),
    ];
    expect(contextFor(main, "m1", "Scout").length).toBeGreaterThan(0);
    expect(contextFor(main, "m2", "Scout")).toEqual([]);
  });
});
