import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "../../src/chat/types";
import { workspace } from "../dev/data";
import { StubNative } from "../dev/native";
import { RemoteHub } from "../dev/remote";
import { cannotReply, contextFor, keepsThreads } from "./threads";
import { hitsIn, stepped } from "./screens/Thread";
import type { Place } from "./places";

let native: StubNative;
let close: (() => void) | undefined;

const LISTS = ["desk.dm_threads", "desk.threads"];
const SEARCHES = [...LISTS, "desk.threads_search", "desk.search"];
const PIXEL = "data:image/png;base64,iVBORw0KGgo=";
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

  it("keeps what was typed while a reply was on its way", async () => {
    const hub = joins("w", LISTS);
    threaded(hub);
    await open();
    await threadsTab();
    fireEvent.click(await screen.findByRole("button", { name: /Fix the flaky upload test/ }));
    const box = await screen.findByRole("textbox", { name: "Reply in the thread" });
    fireEvent.change(box, { target: { value: "Ship it" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    fireEvent.change(box, { target: { value: "Ship it, and the docs" } });
    await waitFor(() => expect(hub.heard.filter((f) => f.type === "chat")).toHaveLength(1));
    expect(await within(screen.getByRole("log")).findByText("w heard: Ship it")).toBeDefined();
    expect((screen.getByRole("textbox", { name: "Reply in the thread" }) as HTMLTextAreaElement).value).toBe("Ship it, and the docs");
  });

  it("shows a reply’s words, files and card as the chat does", async () => {
    const hub = joins("w", LISTS);
    const parent = threaded(hub, { replies: ["Three **don’t match**."] });
    hub.keep(`scout#${parent}`, { text: "", at: "2026-12-27T09:20:00Z", attachments: [{ artifact_id: "f9", media_type: "application/pdf", filename: "Reconciliation.pdf", size: 2_400_000 }] });
    hub.files.set("f8", { type: "image/png", data: PIXEL });
    hub.keep(`scout#${parent}`, { text: "", at: "2026-12-27T09:20:30Z", attachments: [{ artifact_id: "f8", media_type: "image/png", filename: "Chart.png", size: 1_000, width: 4, height: 3 }] });
    hub.keep(`scout#${parent}`, { text: "Shall I write to the supplier?", at: "2026-12-27T09:21:00Z", desk: { item: { itemId: "ask-1", question: "Write to the supplier?" } } as never });
    await open();
    await threadsTab();
    fireEvent.click(await screen.findByRole("button", { name: /Fix the flaky upload test/ }));
    const log = await screen.findByRole("log", { name: "Thread: Fix the flaky upload test" });
    expect((await within(log).findByText("don’t match")).tagName).toBe("STRONG");
    const picture = await within(log).findByRole("button", { name: "Picture, Chart.png" });
    await waitFor(() => expect(picture.querySelector("img")).not.toBeNull());
    fireEvent.click(await within(log).findByText(/Reconciliation\.pdf/));
    await waitFor(() => expect(native.viewed).toEqual(["Reconciliation.pdf"]));
    expect(native.filesAsked).toEqual([{ agent: "scout", artifact: "f8" }, { agent: "scout", artifact: "f9" }]);
    const asks = (await within(log).findByText("Shall I write to the supplier?")).closest("article")!;
    expect(asks.textContent!.length).toBeGreaterThan("Shall I write to the supplier?".length);
  });

  it("shows the picture of the message it’s on without getting it again", async () => {
    const hub = joins("w", LISTS);
    hub.files.set("f1", { type: "image/png", data: PIXEL });
    hub.keep("scout", { text: "Here is the chart.", at: "2026-12-27T09:00:00Z", attachments: [{ artifact_id: "f1", media_type: "image/png", filename: "Chart.png", size: 1_000, width: 4, height: 3 }] });
    const parent = hub.saidWith("scout")[0]!.id;
    hub.keep(`scout#${parent}`, { text: "It has no title.", at: "2026-12-27T09:10:00Z" });
    hub.threads.scout = [{ parent, replies: 1, last_at: "2026-12-27T09:10:00Z", authors: ["agent"], name: "The chart", snippet: null }];
    await open();
    const shown = async (log: HTMLElement) => waitFor(() => expect(within(log).getByRole("button", { name: "Picture, Chart.png" }).querySelector("img")?.src).toMatch(/^data:image/));
    await shown(await screen.findByRole("log"));
    fireEvent.click(await screen.findByRole("button", { name: /The chart/ }));
    await shown(await screen.findByRole("log", { name: "Thread: The chart" }));
    expect(native.filesAsked).toEqual([{ agent: "scout", artifact: "f1" }]);
  });

  it("marks the thread read up to the newest thing in it", async () => {
    const hub = joins("w", LISTS);
    const parent = threaded(hub);
    hub.keep(`scout#${parent}`, { text: "Read the logs again.", at: "2026-12-27T09:50:00Z", mark: { note: true } as never });
    const note = hub.saidWith(`scout#${parent}`).at(-1)!.id;
    await open();
    await threadsTab();
    fireEvent.click(await screen.findByRole("button", { name: /Fix the flaky upload test/ }));
    await screen.findByRole("log", { name: "Thread: Fix the flaky upload test" });
    const { useThreads } = await import("./threads");
    await waitFor(() => expect(useThreads.getState().seen[`w/scout#${parent}`]?.message).toBe(note));
  });

  it("opens at a helper’s answer a search found, without reading back for it", async () => {
    const hub = joins("w", SEARCHES);
    const parent = threaded(hub);
    hub.keep("scout", { text: "The upload test is green.", at: "2026-12-27T09:40:00Z", mark: { told: true, in_reply_to: parent } as never });
    const answer = hub.saidWith("scout").at(-1)!.id;
    hub.found = [{ agent: "scout", parent, name: "Fix the flaky upload test", matches: [{ id: answer, at: "2026-12-27T09:40:00Z", who: { kind: "agent" }, kind: "reply", excerpt: "The upload test is green." }] }];
    await open();
    await threadsTab();
    await search("green");
    fireEvent.click(within(await screen.findByRole("region", { name: "Fix the flaky upload test" })).getByRole("button"));
    await waitFor(() => expect(document.querySelector(`[data-message-id="${answer}"]`)?.getAttribute("data-hit")).toBe("true"));
    expect(screen.getByText(/1 of 1 for “green”/)).toBeDefined();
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

describe("a chat’s threads, by what their place counts", () => {
  it("counts a helper’s answers among the replies where the place lists threads without them", async () => {
    const hub = joins("w", ["desk.dm_threads"]);
    const parent = threaded(hub);
    hub.keep("scout", { text: "All green now.", at: "2026-12-27T09:40:00Z", mark: { told: true, in_reply_to: parent } as never });
    await open();
    const chip = await screen.findByRole("button", { name: /Fix the flaky upload test/ });
    expect(within(chip).getByText(/2 replies/)).toBeDefined();
  });

  it("finds the message a thread and an answer are on by Desk’s own id", async () => {
    const own = crypto.randomUUID();
    const hub = joins("w", LISTS);
    hub.keep("scout", { from: "user", text: "Check the invoices", at: "2026-12-27T09:00:00Z", client_id: own });
    hub.keep(`scout#${own}`, { text: "Two match.", at: "2026-12-27T09:10:00Z" });
    hub.keep("scout", { text: "Both match now.", at: "2026-12-27T09:40:00Z", mark: { told: true, in_reply_to: own } as never });
    hub.threads.scout = [{ parent: own, replies: 2, last_at: "2026-12-27T09:40:00Z", authors: ["agent"], name: "Invoices", snippet: { who: "agent", text: "Two match.", at: "2026-12-27T09:10:00Z" } }];
    await open();
    expect(await screen.findByText(/↳ answering “Check the invoices”/)).toBeDefined();
    const chip = await screen.findByRole("button", { name: /Invoices/ });
    expect(within(chip).getByText(/2 replies/)).toBeDefined();
    expect(chip.closest("article")?.textContent).toContain("Check the invoices");
  });
});

describe("an agent whose own id holds a “#”", () => {
  it("is asked for its files, heard and written to under all of it", async () => {
    const hub = new RemoteHub("w", [{ id: "ops#2", name: "Ops", default: true }], () => native.cut("w"));
    native.hubs.set("w", hub.as());
    native.workspaces = { ...native.workspaces, hubs: [workspace("w")] };
    hub.files.set("f1", { type: "image/png", data: PIXEL });
    hub.keep("ops#2", { text: "", attachments: [{ artifact_id: "f1", media_type: "image/png", filename: "Chart.png", size: 1_000, width: 4, height: 3 }] });
    await open();
    const picture = await screen.findByRole("button", { name: "Picture, Chart.png" });
    await waitFor(() => expect(picture.querySelector("img")).not.toBeNull());
    fireEvent.click(picture);
    await waitFor(() => expect(native.viewed).toEqual(["Chart.png"]));
    await waitFor(() => expect(hub.connectedTo("ops#2")).toBe(1));
    fireEvent.change(await screen.findByRole("textbox"), { target: { value: "Thanks" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(hub.heard.filter((f) => f.type === "chat")).toMatchObject([{ agent_id: "ops#2", content: "Thanks", channel: "desk" }]));
  });
});

describe("a thread’s matches", () => {
  const said = (id: string, content: string): ChatMessage => ({ id, role: "assistant", content, at: NOW, status: "complete", tools: [] });

  it("are the messages holding the words searched for", () => {
    expect(hitsIn([said("a", "the retry loop"), said("b", "no"), said("c", "Retry later")], ["retry"])).toEqual(["a", "c"]);
    expect(hitsIn([said("a", "the retry loop")], [])).toEqual([]);
  });

  it("step from the first, or back from the last, when none is chosen yet", () => {
    const hits = ["a", "b", "c"];
    expect(stepped(hits, -1, 1)).toBe("a");
    expect(stepped(hits, -1, -1)).toBe("c");
    expect(stepped(hits, 2, 1)).toBe("a");
    expect(stepped(hits, 0, -1)).toBe("c");
    expect(stepped([], -1, 1)).toBeNull();
  });
});

describe("replying from the phone", () => {
  const place = (kind: "computer" | "workspace"): Place => ({ id: "c", kind, name: "Home Mac" }) as unknown as Place;

  it("isn’t for a thread on a computer, which takes no replies from a phone", () => {
    expect(cannotReply(`c/scout#${crypto.randomUUID()}`, place("computer"), "Home Mac", "Scout")).toBe("Replies to a thread can’t go from this phone through Home Mac. Reply in Desk on your computer.");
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
