import { describe, expect, it } from "vitest";
import type { ChatMessage } from "../chat/types";
import {
  anchorOf,
  clockOf,
  dayLabel,
  dmRow,
  filterRows,
  frontier,
  groupByDay,
  mergeLists,
  needsWords,
  nextSource,
  noConversation,
  parseThread,
  READING,
  readRepliesOf,
  refKey,
  refOf,
  sortRows,
  tabCounts,
  unreadThreads,
  wholeRows,
  WORDLESS,
  type ThreadRow,
} from "./list";
import { listed } from "./testing";


const owner = { hub: "h1", agent: "desk", name: "Desk", main: true };

const row = (key: string, over: Partial<ThreadRow> = {}): ThreadRow => ({
  ref: { kind: "dm", hub: "h1", agent: "desk", parent: key },
  key,
  name: `Thread ${key}`,
  line: `Thread ${key}`,
  reading: false,
  who: "Desk",
  snippet: "",
  lastAt: "2026-12-26T12:00:00Z",
  replies: 1,
  mark: null,
  origin: "main",
  where: "Main",
  unread: 0,
  mine: null,
  helper: null,
  paused: null,
  ...over,
});

describe("parseThread", () => {
  it("reads an older hub's row, leaving out what it doesn't say", () => {
    expect(parseThread({ parent: "p1", replies: 3, last_at: "2026-12-26T10:00:00Z", authors: ["user", "agent", "bot"], working: true })).toEqual(
      listed("p1", { replies: 3, lastAt: "2026-12-26T10:00:00Z", authors: ["user", "agent"], working: true }),
    );
  });

  it("reads a new hub's fields", () => {
    const t = parseThread({
      parent: "p1",
      replies: 7,
      last_at: "2026-12-26T14:52:00Z",
      authors: [],
      working: true,
      name: "Larkspur PRs",
      snippet: { who: "agent", text: "Config loader is rebased", at: "2026-12-26T14:52:00Z" },
      mark: "running",
      helper: { conversation: "c1", state: "working", said: null, sessions: [{ id: "s1" }, { id: "s2" }], pr: null },
      origin: "main",
      unread: { count: 2, for_you: 1, first: "m1", last: { at: "2026-12-26T14:52:00Z", message_id: "m2" }, capped: false },
      anchor: { who: "user", text: "check the larkspur PRs", at: "2026-12-26T14:01:00Z" },
      summary: "Larkspur PR checks",
      line: "check the larkspur PRs and tell me which are stuck on CI",
    });
    expect(t).toMatchObject({
      name: "Larkspur PRs",
      summary: "Larkspur PR checks",
      line: "check the larkspur PRs and tell me which are stuck on CI",
      mark: "running",
      origin: "main",
      helper: { conversation: "c1", sessions: 2 },
      unread: { count: 2, for_you: 1 },
      anchor: { who: "user" },
    });
  });

  it("drops what isn't a thread, and marks and origins it doesn't know", () => {
    expect(parseThread({ replies: 1 })).toBeNull();
    expect(parseThread(null)).toBeNull();
    expect(parseThread({ parent: "p", replies: 1, mark: "lost", origin: "fax" })).toMatchObject({ mark: null, origin: null });
    expect(parseThread({ parent: "p", replies: 1, summary: null, line: 7 })).toMatchObject({ summary: null, line: null });
    expect(parseThread({ parent: "p", replies: 1, summary: "", line: "" })).toMatchObject({ summary: null, line: null });
    expect(parseThread({ parent: "p", replies: 1, summary: "  \n ", line: "\t", name: " " })).toMatchObject({ summary: null, line: null, name: null });
    expect(parseThread({ parent: "p", replies: 1, summary: " Signing key\n", line: "  rotate the signing key tonight " })).toMatchObject({ summary: "Signing key", line: "rotate the signing key tonight" });
  });
});

describe("needsWords", () => {
  it("reads the words of a thread only where nothing listed names it", () => {
    const at = "2026-12-26T12:00:00Z";
    expect(needsWords(listed("p"))).toBe(true);
    expect(needsWords(listed("p", { anchor: { who: "agent", text: "Working note", at } }))).toBe(true);
    expect([{ name: "Quarry deploy" }, { summary: "Quarry deploy" }, { line: "ship the quarry release" }, { anchor: { who: "user", text: "ship it", at } }].map((o) => needsWords(listed("p", o)))).toEqual([false, false, false, false]);
  });
});

describe("dmRow", () => {
  it("names a thread by its work, else by what the message it hangs on is about", () => {
    expect(dmRow(listed("p", { name: "Quarry deploy" }), owner, undefined)).toMatchObject({ name: "Quarry deploy", line: "Quarry deploy" });
    expect(dmRow(listed("p"), owner, undefined, { text: "check the larkspur PRs\nand more", mine: true, note: false })).toMatchObject({ name: "Check the larkspur PRs", line: "Check the larkspur PRs" });
    expect(dmRow(listed("p"), owner, undefined, { text: "a".repeat(80), mine: true, note: false }).name).toHaveLength(48);
  });

  it("names a thread by its own words where its hub's summary or its work's name is blank", () => {
    const anchor = { who: "user" as const, text: "check the larkspur PRs", at: "2026-12-26T12:00:00Z" };
    expect(dmRow(listed("p", { summary: "  \n ", anchor }), owner, undefined).name).toBe("Check the larkspur PRs");
    expect(dmRow(listed("p", { name: " ", anchor }), owner, undefined).name).toBe("Check the larkspur PRs");
  });

  it("names a thread by its hub's summary, over its work's name, its whole first line kept unclipped", () => {
    const line = `rotate the signing key tonight ${"and tell the team ".repeat(20)}`.trim();
    const anchor = { text: "rotate the signing key", mine: true, note: false };
    expect(dmRow(listed("p", { summary: "Rotate the signing key", line, name: "Key work" }), owner, undefined, undefined, { reading: true })).toMatchObject({
      name: "Rotate the signing key",
      line,
      reading: false,
    });
    expect(dmRow(listed("p", { summary: "Rotate the signing key" }), owner, undefined, anchor)).toMatchObject({ name: "Rotate the signing key", line: "Rotate the signing key" });
    expect(dmRow(listed("p", { summary: "Signing key" }), owner, undefined)).toMatchObject({ name: "Signing key", line: "Signing key" });
  });

  it("caps a hub's long or many-line summary as it does a work's name, its whole words still the line", () => {
    const long = `Rotate the signing key\nand ${"tell every team ".repeat(6)}`;
    const row = dmRow(listed("p", { summary: long }), owner, undefined);
    expect(row.name).toHaveLength(48);
    expect(row.name).not.toContain("\n");
    expect(row.line).toBe(long.replace(/\s+/g, " ").trim());
  });

  it("names a thread by today's rule until its summary comes, its whole line from its hub where it has it", () => {
    const line = "ok so can you rotate the signing key tonight, before the release goes out to every team that ships on Friday";
    expect(dmRow(listed("p", { line }), owner, undefined)).toMatchObject({ name: "Rotate the signing key tonight, before…", line });
    expect(dmRow(listed("p", { name: "Quarry deploy", line }), owner, undefined)).toMatchObject({ name: "Quarry deploy", line });
  });

  it("never names a thread by a working note, but by its first reply that says something", () => {
    const note = { text: "Working note, 27 December, about 09:40: reading the cache keys", mine: false, note: true };
    expect(dmRow(listed("p"), owner, undefined, note, { replies: { first: "The nightly is slow because the cache key moved", count: 2, whole: true } })).toMatchObject({
      name: "The nightly is slow because the cache key…",
      replies: 2,
    });
    expect(dmRow(listed("p"), owner, undefined, note, { title: "Speed up the nightly" }).name).toBe("Speed up the nightly");
  });

  it("never names a thread by what the listing says an agent said, which may be an unmarked working note", () => {
    const at = "2026-12-26T12:00:00Z";
    const noted = listed("p", { anchor: { who: "agent", text: "Working note — retried the restore drill", at }, snippet: { who: "agent", text: "Working note — still reading", at } });
    expect(dmRow(noted, owner, undefined)).toMatchObject({ name: WORDLESS });
    expect(dmRow(noted, owner, undefined, undefined, { replies: { first: "Restored in 11 minutes", count: 1, whole: true } }).name).toBe("Restored in 11 minutes");
    expect(dmRow(listed("p", { anchor: { who: "user", text: "rotate the signing key tonight?", at } }), owner, undefined).name).toBe("Rotate the signing key tonight?");
  });

  it("names a wordless thread by what's known so far, never as just a thread", () => {
    expect(dmRow(listed("p"), owner, undefined, undefined, { reading: true })).toMatchObject({ name: READING, reading: true });
    expect(dmRow(listed("p"), owner, undefined)).toMatchObject({ name: WORDLESS, reading: false });
    expect(dmRow(listed("p", { snippet: { who: "user", text: "#ok merged both PRs", at: "2026-12-26T12:00:00Z" } }), owner, undefined).name).toBe("Merged both PRs");
    expect(dmRow(listed("p"), owner, undefined, { text: "", mine: true, note: false }).name).toBe(WORDLESS);
  });

  it("counts replies without working notes once every reply is read", () => {
    expect(dmRow(listed("p", { replies: 7 }), owner, undefined, undefined, { replies: { first: "x", count: 3, whole: true } }).replies).toBe(3);
    expect(dmRow(listed("p", { replies: 70 }), owner, undefined, undefined, { replies: { first: "x", count: 30, whole: false } }).replies).toBe(70);
  });

  it("marks an older hub's working thread running, and counts nothing unread there", () => {
    const r = dmRow(listed("p", { working: true }), owner, undefined);
    expect(r).toMatchObject({ mark: "running", unread: 0, origin: "main", where: "Main", mine: null });
  });

  it("counts what's for you, until read here past its newest", () => {
    const unread = { count: 3, for_you: 2, first: null, last: null, capped: false };
    expect(dmRow(listed("p", { unread }), owner, undefined).unread).toBe(2);
    expect(dmRow(listed("p", { unread }), owner, { at: "2026-12-26T12:00:00.000001Z", message: null }).unread).toBe(0);
  });

  it("says who spoke last and where it lives", () => {
    const r = dmRow(listed("p", { snippet: { who: "user", text: "squash it", at: "2026-12-26T14:20:00Z" }, origin: "slack" }), { ...owner, main: false, name: "Kestrel" }, undefined);
    expect(r).toMatchObject({ who: "You", snippet: "squash it", where: "Slack", origin: "slack", lastAt: "2026-12-26T14:20:00Z" });
    expect(dmRow(listed("p"), { ...owner, main: false, name: "Kestrel" }, undefined)).toMatchObject({ origin: "dm", where: "Kestrel’s DM", snippet: "2 replies" });
  });

  it("knows a thread is yours from the message it hangs on", () => {
    expect(dmRow(listed("p", { anchor: { who: "user", text: "x", at: "2026-12-26T10:00:00Z" } }), owner, undefined).mine).toBe(true);
    expect(dmRow(listed("p", { anchor: { who: "agent", text: "x", at: "2026-12-26T10:00:00Z" } }), owner, undefined).mine).toBe(false);
  });

  it("says why a stopped thread is paused", () => {
    const helper = { conversation: "c", state: "paused", said: "It stopped after two failed turns.", sessions: 0, pr: null };
    expect(dmRow(listed("p", { mark: "stopped", helper }), owner, undefined).paused).toBe("It stopped after two failed turns.");
    expect(dmRow(listed("p", { mark: "running", helper }), owner, undefined).paused).toBeNull();
  });
});

describe("mergeLists", () => {
  it("keeps each thread once at its newest, newest first", () => {
    const merged = mergeLists([[row("a", { lastAt: "2026-12-26T10:00:00Z" }), row("b", { lastAt: "2026-12-26T12:00:00Z" })], [row("a", { lastAt: "2026-12-26T13:00:00Z" })]]);
    expect(merged.map((r) => [r.key, r.lastAt])).toEqual([
      ["a", "2026-12-26T13:00:00Z"],
      ["b", "2026-12-26T12:00:00Z"],
    ]);
  });
});

describe("the frontier", () => {
  it("shows rows only down to the newest oldest among sources with more", () => {
    const sources = [
      { more: true, oldest: "2026-12-26T10:00:00Z", name: "a" },
      { more: true, oldest: "2026-12-26T08:00:00Z", name: "b" },
      { more: false, oldest: "2026-12-20T08:00:00Z", name: "c" },
    ];
    expect(frontier(sources)).toBe("2026-12-26T10:00:00Z");
    expect(nextSource(sources)?.name).toBe("a");
    const rows = [row("x", { lastAt: "2026-12-26T11:00:00Z" }), row("y", { lastAt: "2026-12-26T10:00:00Z" }), row("z", { lastAt: "2026-12-26T09:00:00Z" })];
    expect(wholeRows(rows, frontier(sources)).map((r) => r.key)).toEqual(["x", "y"]);
  });

  it("is open when every source is read out, and waits on none still reading its first page", () => {
    expect(frontier([{ more: false, oldest: "2026-12-26T10:00:00Z" }])).toBeNull();
    expect(frontier([{ more: true, oldest: null }])).toBeNull();
    expect(nextSource([{ more: true, oldest: null }])).toBeUndefined();
  });

  it("pages every thread of many sources once, newest first, without gaps", () => {
    const all = Array.from({ length: 600 }, (_, i) => ({
      source: i % 3,
      row: row(`t${i}`, { lastAt: new Date(Date.UTC(2026, 11, 26) - i * 61_000).toISOString() }),
    }));
    const pages = [0, 1, 2].map((s) => all.filter((x) => x.source === s).map((x) => x.row));
    const feeds = pages.map((rows) => ({ rows: [] as ThreadRow[], more: true, oldest: null as string | null, at: 0, all: rows }));
    const read = (f: (typeof feeds)[number]) => {
      const page = f.all.slice(f.at, f.at + 50);
      f.at += page.length;
      f.rows.push(...page);
      f.more = f.at < f.all.length;
      f.oldest = f.rows.at(-1)?.lastAt ?? null;
    };
    feeds.forEach(read);
    const seen: string[] = [];
    for (let i = 0; i < 100; i++) {
      const shown = wholeRows(mergeLists(feeds.map((f) => f.rows)), frontier(feeds));
      for (const r of shown.slice(seen.length)) seen.push(r.key);
      const next = nextSource(feeds);
      if (!next) break;
      read(next);
    }
    expect(seen).toEqual(all.map((x) => x.row.key));
  });
});

describe("filters, sorts and counts", () => {
  const rows = [
    row("a", { mark: "needs", unread: 1, mine: true }),
    row("b", { mark: "running", origin: "slack" }),
    row("c", { mark: "done", origin: "dm", replies: 9, lastAt: "2026-12-20T12:00:00Z" }),
    row("d", { origin: "room", unread: 2 }),
  ];
  it("filters by tab, where and unread", () => {
    expect(filterRows(rows, { tab: "needs", where: "all", unreadOnly: false }).map((r) => r.key)).toEqual(["a"]);
    expect(filterRows(rows, { tab: "all", where: "dm", unreadOnly: false }).map((r) => r.key)).toEqual(["c"]);
    expect(filterRows(rows, { tab: "all", where: "all", unreadOnly: true }).map((r) => r.key)).toEqual(["a", "d"]);
    expect(filterRows(rows, { tab: "mine", where: "all", unreadOnly: false }).map((r) => r.key)).toEqual(["a"]);
    expect(filterRows(rows, { tab: "finished", where: "all", unreadOnly: false }).map((r) => r.key)).toEqual(["c"]);
  });
  it("counts each tab and the unread threads", () => {
    expect(tabCounts(rows)).toEqual({ all: 4, needs: 1, running: 1, mine: 1, finished: 1 });
    expect(unreadThreads(rows)).toBe(2);
  });
  it("sorts by newest, oldest and most replies", () => {
    expect(sortRows(rows, "oldest")[0]!.key).toBe("c");
    expect(sortRows(rows, "newest").at(-1)!.key).toBe("c");
    expect(sortRows(rows, "replies")[0]!.key).toBe("c");
  });
});

describe("days", () => {
  const now = Date.parse("2026-12-26T12:00:00Z");
  const date = (iso: string, year = false) => new Intl.DateTimeFormat([], { timeZone: "UTC", weekday: "short", day: "numeric", month: "short", ...(year ? { year: "numeric" } : {}) }).format(new Date(iso));
  const time = (iso: string, timeZone: string) => new Intl.DateTimeFormat([], { timeZone, hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
  it("groups rows under Today, Yesterday and dates, in their order", () => {
    const groups = groupByDay(
      [row("a", { lastAt: "2026-12-26T09:00:00Z" }), row("b", { lastAt: "2026-12-25T23:00:00Z" }), row("c", { lastAt: "2026-12-22T08:00:00Z" }), row("d", { lastAt: "2025-12-22T08:00:00Z" })],
      now,
      "UTC",
    );
    expect(groups.map((g) => [g.label, g.rows.map((r) => r.key)])).toEqual([
      ["Today", ["a"]],
      ["Yesterday", ["b"]],
      [date("2026-12-22T08:00:00Z"), ["c"]],
      [date("2025-12-22T08:00:00Z", true), ["d"]],
    ]);
  });
  it("puts a day's edges in the person's timezone", () => {
    expect(dayLabel("2026-12-25T23:30:00Z", now, "UTC")).toBe("Yesterday");
    expect(dayLabel("2026-12-25T23:30:00Z", now, "Europe/Berlin")).toBe("Today");
    expect(dayLabel("2026-12-26T02:00:00Z", now, "America/Los_Angeles")).toBe("Yesterday");
    expect(clockOf("2026-12-26T14:52:00Z", "UTC")).toBe(time("2026-12-26T14:52:00Z", "UTC"));
    expect(clockOf("2026-12-26T14:52:00Z", "Asia/Tokyo")).toBe(time("2026-12-26T23:52:00Z", "UTC"));
  });
});

describe("refs", () => {
  it("keys a DM thread as its conversation, and reads back only whole refs", () => {
    expect(refKey({ kind: "dm", hub: "h", agent: "a", parent: "p" })).toBe("h/a#p");
    expect(refKey({ kind: "room", room: "r", thread: "t" })).toBe("room:r/t");
    expect(refOf({ kind: "dm", hub: "h", agent: "a", parent: "p" })).toEqual({ kind: "dm", hub: "h", agent: "a", parent: "p" });
    expect(refOf({ kind: "dm", hub: "h" })).toBeNull();
    expect(refOf("x")).toBeNull();
  });
});

const said = (over: Partial<ChatMessage>): ChatMessage => ({ id: "m", role: "assistant", content: "Merged both", at: "", status: "complete", tools: [], ...over });

describe("a thread's words and working notes", () => {
  it("reads a message as an anchor: a note marked, a file named where it has no words", () => {
    expect(anchorOf(said({ note: true }))).toEqual({ text: "Merged both", mine: false, note: true });
    expect(anchorOf(said({ role: "user", content: "check it" }))).toEqual({ text: "check it", mine: true, note: false });
    expect(anchorOf(said({ content: " ", attachments: [{ artifact_id: "a", media_type: "application/pdf", filename: "invoice-march.pdf", size: 1 }] })).text).toBe("invoice-march.pdf");
  });

  it("counts replies without working notes, notices or reactions, and keeps the first that says something", () => {
    const replies = [said({ note: true, content: "Reading the loader" }), said({ content: "" }), said({ content: "Rebased it" }), said({ note: true, told: true, content: "CI is green" }), said({ reactsTo: "x", content: "👍" }), said({ notice: "turn_end" })];
    expect(readRepliesOf(replies, true)).toEqual({ first: "Rebased it", count: 3, whole: true });
    expect(readRepliesOf([said({ note: true })], false)).toEqual({ first: null, count: 0, whole: false });
  });

  it("knows a thread holds no conversation only once every reply was read and none is one", () => {
    const note = { text: "x", mine: false, note: true };
    const yours = { text: "Why is CI red?", mine: true, note: false };
    const none = { first: null, count: 0, whole: true };
    expect(noConversation({ anchor: note, replies: none }, false)).toBe(true);
    expect(noConversation({ anchor: yours, replies: none }, false)).toBe(true);
    expect(noConversation({ replies: none }, false)).toBe(true);
    expect(noConversation({ anchor: note, replies: { ...none, whole: false } }, false)).toBe(false);
    expect(noConversation({ anchor: yours, replies: { first: "y", count: 1, whole: true } }, false)).toBe(false);
    expect(noConversation({ anchor: note }, false)).toBe(false);
  });

  it("leaves a helper's thread on your message to its answers in main", () => {
    const none = { first: null, count: 0, whole: true };
    expect(noConversation({ anchor: { text: "Why is CI red?", mine: true, note: false }, replies: none }, true)).toBe(false);
    expect(noConversation({ anchor: { text: "x", mine: false, note: true }, replies: none }, true)).toBe(true);
  });
});
