import { describe, expect, it } from "vitest";
import { channelMark, channelName, holdsAnything, isWorkChannel, leftOf, pausedLine, pausedWhy, titleOf, withChannel, withChannels, workChannelOn, writingIn } from "./channels";
import { dmRow, type ListedThread } from "./list";
import { helperChild } from "./testing";

// A boss's old work channels among its DM's threads, on each kind of hub:
// one that still runs channels and lists threads as it always did, one that
// lists threads a page at a time but still runs channels, and one that
// retired them, listing only its helpers.

const channel = helperChild({ conversation: "c-9", item: "i-9", helps: null, name: null, anchor: "row-9", title: "Billing export", replies: 2, lastAt: "2026-12-19T09:30:00Z" });

const older = (parent: string, over: Partial<ListedThread> = {}): ListedThread => ({
  parent,
  replies: 5,
  lastAt: "2026-12-19T09:30:00Z",
  authors: ["agent"],
  working: false,
  name: null,
  snippet: null,
  mark: null,
  helper: null,
  origin: null,
  unread: null,
  anchor: null,
  ...over,
});

const paged = (parent: string, over: Partial<ListedThread> = {}): ListedThread =>
  older(parent, { replies: 1, name: "Named by its hub", snippet: { who: "agent", text: "Half done.", at: "2026-12-19T09:30:00Z" }, origin: "main", unread: { count: 0, for_you: 0, first: null, last: null, capped: false }, ...over });

const owner = { hub: "dw", agent: "wren", name: "Wren", main: true };

describe("which children are old work channels", () => {
  it("is those holding work that are no helper, the Watch and plain threads left out", () => {
    expect(isWorkChannel(channel)).toBe(true);
    expect(isWorkChannel(helperChild())).toBe(false);
    expect(isWorkChannel({ ...channel, item: null })).toBe(false);
    expect(isWorkChannel({ ...channel, helps: "ask-1" })).toBe(false);
  });

  it("is a retired one too, its work main's again", () => {
    const retired = { ...channel, item: null, state: "archived" as const, retiredAt: "2026-12-20T08:00:00Z" };
    expect(isWorkChannel(retired)).toBe(true);
    expect(isWorkChannel({ ...retired, helps: "ask-1" })).toBe(false);
  });

  it("goes by its work's title, else says it has none", () => {
    expect(titleOf(channel)).toBe("Billing export");
    expect(titleOf({ ...channel, title: "" })).toBe("Untitled work");
  });

  it("says why it is paused in plain words, any reason it doesn't know just paused", () => {
    expect(pausedLine("stop")).toBe("stopped");
    expect(pausedLine("budget")).toBe("paused · its budget is spent");
    expect(pausedLine("something new")).toBe("paused");
  });

  it("takes the open one where a row has more", () => {
    const done = { ...channel, conversation: "c-old", state: "archived" as const };
    expect(workChannelOn([done, channel], "row-9")?.conversation).toBe("c-9");
    expect(workChannelOn([done], "row-9")?.conversation).toBe("c-old");
    expect(workChannelOn([helperChild({ anchor: "row-9" })], "row-9")).toBeUndefined();
  });
});

describe("whether a channel holds anything", () => {
  const empty = { ...channel, replies: 0, lastAt: null };
  it.each([
    ["nothing", empty, false],
    ["replies", channel, true],
    ["notes alone", { ...empty, lastAt: "2026-12-19T09:30:00Z" }, true],
    ["a question", { ...empty, needs: 1 }, true],
    ["a turn queued", { ...empty, queued: true }, true],
    ["a pause", { ...empty, paused: "stop" }, true],
    ["a session", { ...empty, sessions: [{ id: "s-1", name: "fix", state: "working" }] }, true],
    ["unread for you", { ...empty, unread: { count: 1, for_you: 1, first: null, last: null, capped: false } }, true],
  ])("with %s: %s", (_, c, holds) => expect(holdsAnything(c as typeof channel)).toBe(holds));
});

describe("a channel leaving a boss's children", () => {
  it("is a work channel there before and gone after, a helper's going not counted", () => {
    const helper = helperChild();
    expect(leftOf([channel, helper], [channel])).toBe(false);
    expect(leftOf([channel], [])).toBe(true);
    expect(leftOf([], [channel])).toBe(false);
  });
});

describe("a channel's mark", () => {
  it.each([
    [{}, null],
    [{ running: true }, "running"],
    [{ queued: true }, "running"],
    [{ needs: 2, running: true }, "needs"],
    [{ paused: "stop", running: true }, "stopped"],
    [{ paused: "failing" }, "stopped"],
    [{ state: "done" as const, needs: 1 }, "done"],
    [{ state: "archived" as const }, "done"],
    [{ state: "archived" as const, retiredAt: "2026-12-20T08:00:00Z", needs: 1 }, null],
  ])("%o is %s", (over, mark) => expect(channelMark({ ...channel, ...over })).toBe(mark));
});

describe("a DM's threads with its old work channels", () => {
  it("on a hub that still runs channels and lists threads whole: named, marked and counted from the channel", () => {
    const [t] = withChannels([older("row-9")], [{ ...channel, needs: 1, unread: { count: 3, for_you: 2, first: "m1", last: null, capped: false } }]);
    expect(t).toMatchObject({ parent: "row-9", name: "Billing export", mark: "needs", origin: "retired", replies: 2, unread: { for_you: 2 } });
    expect(dmRow(t!, owner, undefined)).toMatchObject({ name: "Billing export", mark: "needs", where: "Old channel", unread: 2 });
  });

  it("counts a channel its hub doesn't count unread once until it is read since its last", () => {
    const [t] = withChannels([older("row-9")], [channel]);
    expect(dmRow(t!, owner, undefined).unread).toBe(1);
    expect(dmRow(t!, owner, { at: "2026-12-19T09:31:00Z", message: null }).unread).toBe(0);
    expect(withChannels([older("row-9")], [{ ...channel, lastAt: null }])[0]!.unread).toBeNull();
  });

  it("lists every channel the listing hasn't that holds anything, once, its archived ones too, by when it was last written in", () => {
    const archived = { ...channel, conversation: "c-8", anchor: "row-8", title: "Old invoices", state: "archived" as const, lastAt: null, openedAt: "2026-12-01T08:00:00Z" };
    const quiet = { ...channel, conversation: "c-7", anchor: "row-7", title: "Waits on you", needs: 1, replies: 0, lastAt: null, openedAt: "2026-12-18T08:00:00Z" };
    const empty = { ...channel, conversation: "c-6", anchor: "row-6", replies: 0, lastAt: null };
    const stopped = { ...empty, conversation: "c-5", anchor: "row-5", title: "Stopped early", paused: "stop", openedAt: "2026-12-17T08:00:00Z" };
    const threads = withChannels([older("plain")], [channel, archived, quiet, empty, stopped, { ...channel, conversation: "c-9b", state: "done" }]);
    expect(threads.map((t) => [t.parent, t.name, t.mark, t.lastAt])).toEqual([
      ["plain", null, null, "2026-12-19T09:30:00Z"],
      ["row-9", "Billing export", null, "2026-12-19T09:30:00Z"],
      ["row-8", "Old invoices", "done", "2026-12-01T08:00:00Z"],
      ["row-7", "Waits on you", "needs", "2026-12-18T08:00:00Z"],
      ["row-5", "Stopped early", "stopped", "2026-12-17T08:00:00Z"],
    ]);
  });

  it("on a hub that lists threads a page at a time but still runs channels: its own words kept, the origin an old channel's", () => {
    const [t] = withChannels([paged("row-9", { mark: "running" })], [channel]);
    expect(t).toMatchObject({ name: "Named by its hub", mark: "running", origin: "retired", replies: 1, unread: { for_you: 0 } });
  });

  it("marks a channel that waits on you so, whatever its hub's listing marks it", () => {
    expect(withChannels([paged("row-9", { mark: "running" })], [{ ...channel, needs: 1 }])[0]!.mark).toBe("needs");
    expect(withChannels([paged("row-9", { mark: "running" })], [{ ...channel, needs: 1, state: "done" }])[0]!.mark).toBe("running");
  });

  it("counts nothing unread its hub's read point has passed, where its hub doesn't count", () => {
    const read = { at: "2026-12-19T09:31:00Z", message: null };
    expect(withChannels([older("row-9")], [{ ...channel, read }])[0]!.unread).toBeNull();
    expect(withChannels([older("row-9")], [{ ...channel, read: { ...read, at: "2026-12-19T09:00:00Z" } }])[0]!.unread).toMatchObject({ for_you: 1 });
  });

  it("on a hub that retired its channels, listing only helpers: every thread as it was", () => {
    const listed = [paged("row-9"), older("row-1")];
    expect(withChannels(listed, [helperChild()])).toEqual(listed);
    expect(withChannels(listed, [])).toEqual(listed);
  });

  it("leaves a thread no channel is on alone", () => {
    const t = older("row-1");
    expect(withChannel(t, channel).origin).toBe("retired");
    expect(withChannels([t], [channel])[0]).toBe(t);
  });
});

describe("an old channel's thread", () => {
  it("names it by its work in the reply box, and says what writing there does besides", () => {
    expect(channelName(channel)).toBe("Billing export");
    expect(channelName({ ...channel, title: "" })).toBe("Untitled work");
    expect(writingIn(channel)).toBeUndefined();
    expect(writingIn({ ...channel, state: "archived" })).toBe("Writing here reopens the channel");
    expect(writingIn({ ...channel, paused: "stop" })).toBe("Writing here resumes the channel");
  });

  it("says why an open one is paused: its hub's words, else the reason, your Stop left to its mark", () => {
    expect(pausedWhy(channel)).toBeNull();
    expect(pausedWhy({ ...channel, paused: "failing", pausedSaid: "Its turns kept failing; Resume tries again." })).toBe("Its turns kept failing; Resume tries again.");
    expect(pausedWhy({ ...channel, paused: "failing" })).toBe("Paused · its turns kept failing.");
    expect(pausedWhy({ ...channel, paused: "stop" })).toBeNull();
    expect(pausedWhy({ ...channel, paused: "budget", state: "done" })).toBeNull();
  });
});

describe("a retired channel among a DM's threads", () => {
  it("is listed as an old channel by its work's name with what's unread in it, and no mark", () => {
    const retired = { ...channel, item: null, state: "archived" as const, retiredAt: "2026-12-20T08:00:00Z", unread: { count: 2, for_you: 1, first: null, last: null, capped: false } };
    const [t] = withChannels([], [retired]);
    expect(t).toMatchObject({ parent: "row-9", name: "Billing export", mark: null, origin: "retired", unread: { for_you: 1 } });
    expect(dmRow(t!, owner, undefined)).toMatchObject({ name: "Billing export", mark: null, where: "Old channel", unread: 1 });
  });
});
