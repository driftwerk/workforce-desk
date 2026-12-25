import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyConversation, type ConversationState } from "./conversation";
import { cursorIn, fetchHistory, prepend, readConversation } from "./history";
import { covered, settle, withHistory } from "./legacy";
import { STREAM_END_GRACE_MS, useChat } from "./store";
import type { Attachment, ChatMessage, HubAccount } from "./types";
import { setDevToken } from "../hub/devTokens";
import { useBossStates } from "../rooms/bossState";

/** The DMs opened, to tell what they hear and see what they're told. */
const opened = vi.hoisted(
  () => [] as { change: (s: ConversationState) => void; dropped: Set<string>[]; sent: unknown[][]; forgotten: string[]; lapsedOwn: number; endsOwn: boolean[] }[],
);

vi.mock("./conversation", async (original) => ({
  ...(await original<typeof import("./conversation")>()),
  Conversation: class {
    dropped: Set<string>[] = [];
    sent: unknown[][] = [];
    forgotten: string[] = [];
    lapsedOwn = 0;
    endsOwn: boolean[] = [];
    constructor(_hub: unknown, _agent: unknown, readonly change: (s: ConversationState) => void) {
      opened.push(this);
    }
    send(...args: unknown[]) {
      this.sent.push(args);
      return { turnRef: "t1" };
    }
    forget(ref: string) {
      this.forgotten.push(ref);
    }
    drop(ids: Set<string>) {
      this.dropped.push(ids);
    }
    lapseOwn() {
      this.lapsedOwn++;
    }
    place() {}
    unkeep() {}
    remove() {}
    restore() {}
    cancel() {}
    close() {}
    endsOwnTurns(on: boolean) {
      this.endsOwn.push(on);
    }
  },
}));

const hub: HubAccount = { id: "local", label: "This computer", url: "http://127.0.0.1:4100", local: true, revision: "tok" };
// Outside the app the page reaches hubs itself, with these.
setDevToken("local", "tok");
setDevToken("dw", "tok");

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const msg = (id: string, role: ChatMessage["role"], content: string, at = "2026-10-28T09:00:00.000Z"): ChatMessage => ({
  id,
  role,
  content,
  at,
  status: "complete",
  tools: [],
});

const fetched: URL[] = [];
const answer = (f: (url: URL) => Response) =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async (u: URL, init?: RequestInit) => {
      expect((init?.headers as Record<string, string>).authorization).toBe("Bearer tok");
      fetched.push(new URL(u));
      return f(new URL(u));
    }),
  );

beforeEach(() => {
  fetched.length = 0;
});
afterEach(() => vi.unstubAllGlobals());

describe("reading a DM's history", () => {
  it("reads the latest page, oldest first, as chat messages", async () => {
    answer(() =>
      json({
        messages: [
          { id: "h1", from: "user", text: "what's open?", at: "2026-10-27T10:00:00Z" },
          { id: "h2", from: "agent", text: "Two PRs.\n\n```chart\n{}\n```", at: "2026-10-27T10:00:05Z" },
        ],
        more: true,
      }),
    );
    const page = await fetchHistory(hub, "release captain");
    expect(fetched[0]!.pathname).toBe("/api/desk/conversations/release%20captain");
    expect(fetched[0]!.searchParams.get("limit")).toBe("200");
    expect(fetched[0]!.searchParams.has("before")).toBe(false);
    expect(page).toEqual({
      more: true,
      messages: [
        msg("h1", "user", "what's open?", "2026-10-27T10:00:00Z"),
        msg("h2", "assistant", "Two PRs.\n\n```chart\n{}\n```", "2026-10-27T10:00:05Z"),
      ],
    });
  });

  it("reads main's lines pointing to its work channels, and your words moved to one", async () => {
    answer(() =>
      json({
        messages: [
          { id: "h1", from: "agent", text: "#Billing export · 2 updates · last: green", mark: { noticed: true, delivery: "notice", pointer: { conversation: "c-1", updates: 2 } } },
          { id: "h2", from: "user", text: "Moved to #Billing export.", mark: { moved: "c-1" } },
          { id: "h3", from: "agent", text: "#Odd · x", mark: { pointer: { conversation: "c-2", updates: "lots" } } },
          { id: "h4", from: "user", text: "not mine", mark: { pointer: { conversation: "c-3", updates: 1 } } },
          { id: "h5", from: "agent", text: "#Billing export · needs you: monthly?", mark: { pointer: { conversation: "c-1", updates: 1, itemId: "it-7" } } },
          { id: "h6", from: "agent", text: "#Billing export · x", mark: { pointer: { conversation: "c-1", updates: 1, itemId: 7 } } },
        ],
        more: false,
      }),
    );
    const page = await fetchHistory(hub, "allan");
    expect(page!.messages.map((m) => [m.pointer, m.moved])).toEqual([
      [{ conversation: "c-1", updates: 2 }, undefined],
      [undefined, "c-1"],
      [{ conversation: "c-2", updates: 1 }, undefined],
      [undefined, undefined],
      [{ conversation: "c-1", updates: 1, itemId: "it-7" }, undefined],
      [{ conversation: "c-1", updates: 1 }, undefined],
    ]);
  });

  it("reads the Slack draft an agent's row carries, never on your own words", async () => {
    answer(() =>
      json({
        messages: [
          { id: "h1", from: "agent", text: "A message to #ops waits for your OK.", mark: { delivery: "notice", draft: "d-1" } },
          { id: "h2", from: "user", text: "mine", mark: { draft: "d-2" } },
          { id: "h3", from: "agent", text: "odd", mark: { draft: 7 } },
        ],
        more: false,
      }),
    );
    const page = await fetchHistory(hub, "allan");
    expect(page!.messages.map((m) => m.slackDraft)).toEqual(["d-1", undefined, undefined]);
  });

  it("says who said each message, where the hub does", async () => {
    answer(() =>
      json({
        messages: [
          { id: "h1", from: "user", author: { kind: "overseer", id: "atlas", name: "Atlas" }, text: "Atlas asks: and staging?" },
          { id: "h2", from: "agent", author: { kind: "agent", id: "scout", name: "Scout" }, text: "Green." },
          { id: "h3", from: "user", author: { kind: "someone", id: "x", name: "X" }, text: "hi" },
          { id: "h4", from: "user", text: "older" },
        ],
        more: false,
      }),
    );
    const page = await fetchHistory(hub, "scout");
    expect(page!.messages.map((m) => m.author)).toEqual([
      { kind: "overseer", id: "atlas", name: "Atlas" },
      { kind: "agent", id: "scout", name: "Scout" },
      undefined,
      undefined,
    ]);
    expect("author" in page!.messages[3]!).toBe(false);
  });

  it("reads where a message was delivered, its files (as the hub's own, whatever they claim), and a room's page after a message", async () => {
    const file = { artifact_id: "art_1", media_type: "application/pdf", filename: "q3.pdf", size: 9, thumbnail_url: null };
    const batch = { id: "b1", since: "2026-12-22T06:10:00Z", card: "h4" };
    answer(() =>
      json({
        messages: [
          { id: "h1", from: "agent", text: "🔔 Reminder: stand-up", mark: { delivery: "reminder" } },
          { id: "h2", from: "agent", text: "", mark: { delivery: "approval", request_id: "q1" } },
          { id: "h4", from: "agent", text: "", mark: { delivery: "approval", request_id: "q2", batch } },
          { id: "file:art_1", from: "agent", text: "", attachments: [{ ...file, hub: "local", agent: "overseer" }] },
          { id: "h3", from: "agent", text: "" },
        ],
        more: false,
      }),
    );
    const page = await fetchHistory(hub, "scout");
    expect(page!.messages.map((m) => [m.id, m.delivery, m.requestId, m.batch, m.attachments])).toEqual([
      ["h1", "reminder", undefined, undefined, undefined],
      ["h2", "approval", "q1", undefined, undefined],
      ["h4", "approval", "q2", batch, undefined],
      ["file:art_1", undefined, undefined, undefined, [file]],
    ]);
    answer(() => json({ messages: [], more: false }));
    await readConversation(hub, "scout", { channel: "desk:6f1c", after: "m4" });
    expect(Object.fromEntries(fetched.at(-1)!.searchParams)).toEqual({ limit: "200", channel: "desk:6f1c", after: "m4" });
  });

  it("reads a boss's working notes, never your own words given to it", async () => {
    answer(() =>
      json({
        messages: [
          { id: "h1", from: "user", text: "keep going", mark: { noticed: true } },
          { id: "h2", from: "agent", text: "Looking at the export.", mark: { note: true } },
          { id: "h3", from: "user", text: "odd", mark: { note: true } },
          { id: "h4", from: "agent", text: "Merged." },
        ],
        more: false,
      }),
    );
    const page = await fetchHistory(hub, "scout");
    expect(page!.messages.map((m) => [m.id, m.note])).toEqual([
      ["h1", undefined],
      ["h2", true],
      ["h3", undefined],
      ["h4", undefined],
    ]);
  });

  it("reads the turn of a boss's conversation that said each of its words, never of yours", async () => {
    answer(() =>
      json({
        messages: [
          { id: "h1", from: "agent", text: "The export is merged.", mark: { delivery: "update", told: true, turn: "c:4" } },
          { id: "h2", from: "agent", text: "Sent them an update.", mark: { note: true, turn: "c:4" } },
          { id: "h3", from: "user", text: "odd", mark: { turn: "c:4" } },
          { id: "h4", from: "agent", text: "Merged.", mark: { note: true } },
        ],
        more: false,
      }),
    );
    const page = await fetchHistory(hub, "scout");
    expect(page!.messages.map((m) => [m.id, m.turn])).toEqual([
      ["h1", "c:4"],
      ["h2", "c:4"],
      ["h3", undefined],
      ["h4", undefined],
    ]);
  });

  it("reads a boss's own words to you and its conversation's notices by their kind, never as your words", async () => {
    answer(() =>
      json({
        messages: [
          { id: "h1", from: "agent", text: "The export is merged.", mark: { delivery: "update", told: true } },
          { id: "h2", from: "agent", text: "Ticket 3 finished.", mark: { delivery: "notice", noticed: true, notice: "turn_end" } },
          { id: "h3", from: "agent", text: "Back: running again.", mark: { delivery: "notice" } },
          { id: "h4", from: "user", text: "odd", mark: { told: true, noticed: true, notice: "turn_end" } },
        ],
        more: false,
      }),
    );
    const page = await fetchHistory(hub, "scout");
    expect(page!.messages.map((m) => [m.id, m.delivery, m.told, m.notice])).toEqual([
      ["h1", "update", true, undefined],
      ["h2", "notice", undefined, "turn_end"],
      ["h3", "notice", undefined, undefined],
      ["h4", undefined, undefined, undefined],
    ]);
  });

  it("reads how much a boss's working note or notice row matters, never on your words nor a weight it doesn't know", async () => {
    answer(() =>
      json({
        messages: [
          { id: "h1", from: "agent", text: "Checked the queue.", mark: { note: true, weight: "routine" } },
          { id: "h2", from: "agent", text: "Ticket 3 failed.", mark: { delivery: "notice", noticed: true, notice: "failed", weight: "important" } },
          { id: "h3", from: "agent", text: "Looked again.", mark: { note: true, weight: "trivial" } },
          { id: "h4", from: "user", text: "odd", mark: { weight: "routine" } },
          { id: "h5", from: "agent", text: "Older hub's note.", mark: { note: true } },
        ],
        more: false,
      }),
    );
    const page = await fetchHistory(hub, "scout");
    expect(page!.messages.map((m) => [m.id, m.weight])).toEqual([
      ["h1", "routine"],
      ["h2", "important"],
      ["h3", undefined],
      ["h4", undefined],
      ["h5", undefined],
    ]);
  });

  it("keeps a row that said nothing but carries a card, never one that only read", async () => {
    const ran = (tool: string) => [{ tool, ok: true, ms: 3 }];
    answer(() =>
      json({
        messages: [
          { id: "h1", from: "agent", text: "", mark: { note: true, turn: "c:3", weight: "important", steps: ran("theme.propose") } },
          { id: "h2", from: "agent", text: "", mark: { note: true, turn: "c:4", weight: "important", steps: ran("connections.setup") } },
          { id: "h3", from: "agent", text: "", mark: { note: true, turn: "c:5", weight: "routine", steps: ran("crew.read") } },
          { id: "h4", from: "user", text: "", mark: { steps: ran("theme.propose") } },
          { id: "h5", from: "agent", text: "", desk: { plan: { id: "p1", revision: 2 } } },
        ],
        more: false,
      }),
    );
    const page = await fetchHistory(hub, "scout");
    expect(page!.messages.map((m) => [m.id, m.steps?.map((s) => s.tool)])).toEqual([
      ["h1", ["theme.propose"]],
      ["h2", ["connections.setup"]],
      ["h5", undefined],
    ]);
  });

  it("asks for the page before a message", async () => {
    answer(() => json({ messages: [], more: false }));
    await fetchHistory(hub, "scout", "h1");
    expect(fetched[0]!.searchParams.get("before")).toBe("h1");
  });

  it("finds nothing, quietly, on a hub without the route", async () => {
    answer(() => json({ error: "not found" }, 404));
    expect(await fetchHistory(hub, "scout")).toBeNull();
    answer(() => new Response("<!doctype html><title>Hub</title>", { status: 200, headers: { "content-type": "text/html" } }));
    expect(await fetchHistory(hub, "scout")).toBeNull();
    answer(() => new Response("", { status: 405 }));
    expect(await fetchHistory(hub, "scout")).toBeNull();
  });

  it("fails on anything else", async () => {
    answer(() => json({ error: "boom" }, 500));
    await expect(fetchHistory(hub, "scout")).rejects.toThrow();
  });
});

describe("history and live messages together", () => {
  const history = [msg("h1", "user", "hi"), msg("h2", "assistant", "Hello.")];
  const loadedAt = "2026-10-28T10:00:00.000Z";

  it("puts an earlier page first, each message once", () => {
    expect(prepend([msg("h0", "user", "x"), msg("h1", "user", "hi")], history).map((m) => m.id)).toEqual(["h0", "h1", "h2"]);
  });

  it("shows live messages after the history", () => {
    const live = [msg("m-1", "user", "and now?", "2026-10-28T10:01:00.000Z")];
    expect(withHistory(history, live, loadedAt).map((m) => m.id)).toEqual(["h1", "h2", "m-1"]);
  });

  it("drops live messages the history already has when it was read after them", () => {
    const live = [msg("m-1", "user", "hi", "2026-10-28T09:59:00.000Z"), msg("m-2", "assistant", "Hello.", "2026-10-28T09:59:30.000Z")];
    expect(withHistory(history, live, loadedAt).map((m) => m.id)).toEqual(["h1", "h2"]);
    const answeredLater = [live[0]!, { ...live[1]!, at: "2026-10-28T10:00:30.000Z" }];
    expect(withHistory(history.slice(0, 1), answeredLater, loadedAt).map((m) => m.id)).toEqual(["h1", "m-2"]);
  });

  it("drops an answer the socket repeats before you've said anything", () => {
    const echo = [msg("m-1", "assistant", "Hello.", "2026-10-28T10:05:00.000Z")];
    expect(withHistory(history, echo, loadedAt).map((m) => m.id)).toEqual(["h1", "h2"]);
  });

  it("shows a message the hub sent live by its id once, kept or not", () => {
    const sent = { ...msg("h3", "user", "Atlas asks: and staging?", "2026-10-28T10:05:00.000Z"), sentOn: true };
    const answer = msg("m-1", "assistant", "Green.", "2026-10-28T10:05:09.000Z");
    expect(withHistory(history, [sent, answer], loadedAt).map((m) => m.id)).toEqual(["h1", "h2", "h3", "m-1"]);
    const reread = [
      ...history,
      msg("h3", "user", "Atlas asks: and staging?", "2026-10-28T10:05:00.000Z"),
      msg("h4", "assistant", "Green.", "2026-10-28T10:05:09.000Z"),
    ];
    expect(withHistory(reread, [sent, answer], "2026-10-28T10:06:00.000Z").map((m) => m.id)).toEqual(["h1", "h2", "h3", "h4"]);
    expect([...covered(reread, [sent, answer], "2026-10-28T10:06:00.000Z")].sort()).toEqual(["h3", "m-1"]);
  });

  it("keeps the same words said again after the history was read", () => {
    const again = [msg("m-1", "user", "hi", "2026-10-28T10:05:00.000Z"), msg("m-2", "assistant", "Hello.", "2026-10-28T10:05:09.000Z")];
    expect(withHistory(history, again, loadedAt).map((m) => m.id)).toEqual(["h1", "h2", "m-1", "m-2"]);
  });
});

describe("the live messages the hub's copy now shows", () => {
  const before = "2026-10-28T10:00:00.000Z";
  const at = "2026-10-28T09:59:00.000Z";

  it("are known by their id on a hub that streams answers by it, never by what they say", () => {
    const kept = [msg("h1", "user", "status?"), msg("r1", "assistant", "Green.")];
    const live = [msg("m-1", "user", "status?"), msg("r9", "assistant", "Green."), msg("r1", "assistant", "Green.")];
    expect([...covered(kept, live, before, true)].sort()).toEqual(["m-1", "r1"]);
    expect([...covered(kept, live.slice(0, 2), before)].sort()).toEqual(["m-1", "r9"]);
  });

  it("are paged from a message of the transcript, never a file of its own", () => {
    const page = [msg("file:a", "assistant", ""), msg("h1", "user", "x"), msg("h2", "assistant", "y"), msg("file:b", "assistant", "")];
    expect([cursorIn(page, "first"), cursorIn(page, "last"), cursorIn([page[0]!], "last")]).toEqual(["h1", "h2", undefined]);
  });

  it("are the ones it has, matched in order from the end", () => {
    const kept = [
      msg("h1", "user", "hi", at),
      msg("h2", "assistant", "Hello.", at),
      msg("h3", "user", "Atlas asks: how is staging?", at),
      msg("h4", "assistant", "Green.", "2026-10-28T09:59:08.000Z"),
    ];
    const live = [msg("m-1", "user", "hi", at), msg("m-2", "assistant", "Hello.", at), msg("m-3", "assistant", "Green.", at)];
    expect([...covered(kept, live, before)].sort()).toEqual(["m-1", "m-2", "m-3"]);
  });

  it("leave a reply it hasn't kept yet live, even when an older one says the same", () => {
    const kept = [msg("h1", "assistant", "Done.", "2026-10-28T08:00:00.000Z"), msg("h2", "user", "Atlas asks: and the docs?", at)];
    expect(covered(kept, [msg("m-1", "assistant", "Done.", at)], before).size).toBe(0);
  });

  it("cover one sent while the read ran that it has, as its copy", () => {
    const kept = [msg("h1", "user", "hi", at), msg("h2", "user", "look", at)];
    const sent = [msg("m-1", "user", "hi", "2026-10-28T09:59:40.000Z")];
    expect([...settle(kept, sent, before, false, { began: "2026-10-28T09:59:30.000Z", seen: new Set() }).ids]).toEqual(["m-1"]);
    // Its words alone, on a hub that keeps no files, aren't enough: an
    // earlier message that said the same may be all the read saw.
    const image = [
      { ...msg("m-2", "user", "look", "2026-10-28T09:59:40.000Z"), attachments: [{ artifact_id: "a", media_type: "image/png", filename: "a.png", size: 1 }] },
    ];
    const { ids, twins, anchors } = settle(kept, image, before, false, { began: "2026-10-28T09:59:30.000Z", seen: new Set() });
    expect([ids.size, twins.size, anchors.size]).toEqual([0, 0, 0]);
  });

  it("don't take one sent while the read ran for what an earlier read had, or for an earlier live message's copy", () => {
    const kept = [msg("h1", "user", "ok", "2026-10-28T09:58:00.000Z"), msg("h2", "assistant", "Sure.", "2026-10-28T09:58:30.000Z")];
    const again = msg("m-3", "user", "ok", "2026-10-28T09:59:40.000Z");
    const read = { began: "2026-10-28T09:59:30.000Z", seen: new Set<string>() };
    const live = [msg("m-1", "user", "ok", "2026-10-28T09:58:00.000Z"), msg("m-2", "assistant", "Sure.", "2026-10-28T09:58:30.000Z"), again];
    expect([...settle(kept, live, before, false, read).ids].sort()).toEqual(["m-1", "m-2"]);
    expect(settle(kept, [again], before, false, { ...read, seen: new Set(["h1", "h2"]) }).ids.size).toBe(0);
  });

  it("leave errors, unfinished answers and anything after the read alone", () => {
    const kept = [msg("h1", "assistant", "Green.", at)];
    expect(covered(kept, [{ ...msg("m-1", "assistant", "Green.", at), status: "streaming" }], before).size).toBe(0);
    expect(covered(kept, [msg("m-1", "assistant", "Green.", "2026-10-28T10:00:01.000Z")], before).size).toBe(0);
    expect(covered([msg("h1", "system", "x", at)], [msg("m-1", "system", "x", at)], before).size).toBe(0);
  });
});

describe("a person's files, against the hub's copy", () => {
  const before = "2026-10-28T10:30:00.000Z";
  const at = (minute: number) => `2026-10-28T10:${String(minute).padStart(2, "0")}:00.000Z`;
  const file = (id: string): Attachment => ({ artifact_id: id, media_type: "image/png", filename: `${id}.png`, size: 1 });
  const withFiles = (m: ChatMessage, ...ids: string[]): ChatMessage => ({ ...m, attachments: ids.map(file) });
  const shape = (list: ChatMessage[]) => list.map((m) => [m.content, (m.attachments ?? []).map((f) => f.artifact_id)]);

  /** What Desk holds live: 2 images with text, reply, 1 image alone, reply,
   *  more chat, reply. */
  const live = [
    withFiles(msg("m-1", "user", "two of these", at(0)), "a", "b"),
    msg("m-2", "assistant", "Seen two.", at(1)),
    withFiles(msg("m-3", "user", "", at(2)), "c"),
    msg("m-4", "assistant", "Seen one.", at(3)),
    msg("m-5", "user", "more chat", at(4)),
    msg("m-6", "assistant", "Sure.", at(5)),
  ];

  /** The live messages after each `refreshHistory`, as the store folds them. */
  const refresh = (page: ChatMessage[], held: ChatMessage[], seen = before) => {
    const { ids, anchors, twins } = settle(page, held, seen);
    return held
      .filter((m) => !ids.has(m.id))
      .map((m) => (anchors.has(m.id) ? { ...m, placedBefore: anchors.get(m.id)! } : m))
      .map((m) => (twins?.has(m.id) ? { ...m, keptAs: twins.get(m.id)! } : m));
  };

  describe("a hub that returns them", () => {
    const kept = [
      withFiles(msg("h1", "user", "two of these", at(0)), "a", "b"),
      msg("h2", "assistant", "Seen two.", at(1)),
      withFiles(msg("h3", "user", "", at(2)), "c"),
      msg("h4", "assistant", "Seen one.", at(3)),
      msg("h5", "user", "more chat", at(4)),
      msg("h6", "assistant", "Sure.", at(5)),
    ];

    it("shows the kept ones, each once, at every step of the conversation", () => {
      for (const n of [2, 4, 6]) {
        const page = kept.slice(0, n);
        const held = refresh(page, live.slice(0, n));
        expect(held).toEqual([]);
        expect(shape(withHistory(page, [...held, ...live.slice(n)], before))).toEqual(shape(kept));
      }
    });

    it("knows a file by its id, whatever the words came back as", () => {
      const redacted = [withFiles(msg("h1", "user", "my key is [redacted]", at(0)), "a")];
      expect([...covered(redacted, [withFiles(msg("m-1", "user", "my key is hunter2", at(0)), "a")], before)]).toEqual(["m-1"]);
    });

    it("shows an image the page has before the read that would cover it", () => {
      const held = [withFiles(msg("m-1", "user", "", at(0)), "c")];
      expect(withHistory([withFiles(msg("h1", "user", "", at(0)), "c")], held, at(1)).map((m) => m.id)).toEqual(["h1"]);
    });
  });

  describe("an older hub that never does", () => {
    // It keeps the words of the first without its files, and no message at
    // all for the image alone.
    const kept = [
      msg("h1", "user", "two of these", at(0)),
      msg("h2", "assistant", "Seen two.", at(1)),
      msg("h4", "assistant", "Seen one.", at(3)),
      msg("h5", "user", "more chat", at(4)),
      msg("h6", "assistant", "Sure.", at(5)),
    ];
    const expected = [
      ["two of these", ["a", "b"]],
      ["Seen two.", []],
      ["", ["c"]],
      ["Seen one.", []],
      ["more chat", []],
      ["Sure.", []],
    ];

    it("doesn't drop a person's live message for a copy without its files", () => {
      expect([...covered(kept, live, before)].sort()).toEqual(["m-2", "m-4", "m-5", "m-6"]);
    });

    it("keeps every image visible, in its place, through the reported sequence", () => {
      // Refreshed after each reply, as the store does at each turn's end.
      let held = refresh(kept.slice(0, 2), live.slice(0, 2));
      expect(shape(withHistory(kept.slice(0, 2), held, before))).toEqual(expected.slice(0, 2));

      held = [...held, ...live.slice(2, 4)];
      held = refresh(kept.slice(0, 3), held);
      expect(held.map((m) => m.id)).toEqual(["m-1", "m-3"]);
      expect(held[1]!.placedBefore).toBe("h4");
      expect(shape(withHistory(kept.slice(0, 3), held, before))).toEqual(expected.slice(0, 4));

      held = [...held, ...live.slice(4, 6)];
      held = refresh(kept, held);
      expect(held.map((m) => m.id)).toEqual(["m-1", "m-3"]);
      expect(held[1]!.placedBefore).toBe("h4");
      expect(shape(withHistory(kept, held, before))).toEqual(expected);
    });

    it("places it right when the clocks disagree by more than a reply takes", () => {
      // This computer runs 90 seconds ahead of the hub; its replies took 60.
      const late = (m: ChatMessage): ChatMessage => ({ ...m, at: new Date(Date.parse(m.at) + 90_000).toISOString() });
      const held = refresh(kept, live.map(late));
      expect(shape(withHistory(kept, held, before))).toEqual(expected);
    });

    it("keeps an image the hub hasn't passed yet last", () => {
      const sent = withFiles(msg("m-9", "user", "", at(6)), "z");
      expect(withHistory(kept, [sent], at(6)).at(-1)!.id).toBe("m-9");
      expect(settle(kept, [sent], before).anchors.size).toBe(0);
    });

    it("goes by time when nothing of yours came after it, past what clocks can differ by", () => {
      const lone = withFiles(msg("m-9", "user", "", at(2)), "z");
      const elsewhere = [msg("h1", "user", "a", at(0)), msg("h2", "assistant", "b", at(1)), msg("h3", "user", "from my phone", at(10))];
      expect(withHistory(elsewhere, [lone], before).map((m) => m.id)).toEqual(["h1", "h2", "m-9", "h3"]);
      const close = [msg("h1", "user", "a", at(0)), msg("h3", "assistant", "b", at(3))];
      expect(withHistory(close, [lone], before).map((m) => m.id)).toEqual(["h1", "h3", "m-9"]);
    });

    it("doesn't take an earlier message that said the same for its copy", () => {
      const old = [msg("h1", "user", "look", at(0))];
      const sent = withFiles(msg("m-1", "user", "look", at(20)), "a");
      expect(shape(withHistory(old, [sent], before))).toEqual([["look", []], ["look", ["a"]]]);
    });

    it("doesn't put a new image on a message that said the same just before the read", () => {
      const history = [msg("h1", "user", "look", at(0)), msg("h2", "assistant", "Yes?", at(1))];
      const sent = withFiles(msg("m-1", "user", "look", at(1)), "a");
      expect(shape(withHistory(history, [sent], at(0)))).toEqual([["look", []], ["Yes?", []], ["look", ["a"]]]);
    });

    it("keeps a reply that says what the last kept message said, after a message with files", () => {
      const history = [msg("h1", "user", "hi", at(0)), msg("h2", "assistant", "Got it.", at(1))];
      const reply = msg("m-2", "assistant", "Got it.", at(3));
      for (const words of ["look", ""]) {
        const sent = withFiles(msg("m-1", "user", words, at(2)), "a");
        expect(shape(withHistory(history, [sent, reply], at(1)))).toEqual([
          ["hi", []],
          ["Got it.", []],
          [words, ["a"]],
          ["Got it.", []],
        ]);
      }
    });

    it("still drops an answer the socket repeats after an image that has its place", () => {
      const history = [msg("h1", "user", "hi", at(0)), msg("h2", "assistant", "Got it.", at(2))];
      const placed = { ...withFiles(msg("m-1", "user", "", at(1)), "a"), placedBefore: "h2" };
      const repeat = msg("m-2", "assistant", "Got it.", at(3));
      expect(shape(withHistory(history, [placed, repeat], at(2)))).toEqual([
        ["hi", []],
        ["", ["a"]],
        ["Got it.", []],
      ]);
    });

    it("keeps an image just sent last when this computer's clock is well behind the hub's", () => {
      // This computer is 5 minutes slow: the read, then the image, by its
      // clock, are both before what the hub said just now by its own.
      const recent = [msg("h1", "user", "a", at(4)), msg("h2", "assistant", "b", at(5))];
      const sent = withFiles(msg("m-1", "user", "", at(1)), "z");
      expect(withHistory(recent, [sent], at(0)).map((m) => m.id)).toEqual(["h1", "h2", "m-1"]);
    });

    it("gives a message the hub reworded no place in the history, so it isn't said there twice", () => {
      const history = [msg("h1", "user", "my key is [redacted]", at(0)), msg("h2", "assistant", "Noted.", at(1))];
      const live2 = [msg("m-1", "user", "my key is hunter2", at(0)), msg("m-2", "assistant", "Noted.", at(1))];
      const { anchors } = settle(history, live2, before);
      expect(anchors.size).toBe(0);
      expect(withHistory(history, refresh(history, live2), before).at(-1)!.id).toBe("m-1");
    });

    it("puts files on the copy it found, however much has followed it since", () => {
      const sent = withFiles(msg("m-1", "user", "look", at(0)), "a");
      const page = [msg("h1", "user", "look", at(0)), msg("h2", "assistant", "Seen.", at(1))];
      const held = refresh(page, [sent]);
      expect(held.map((m) => m.id)).toEqual(["m-1"]);
      const chat = Array.from({ length: 60 }, (_, i) => msg(`c${i}`, i % 2 ? "assistant" : "user", `line ${i}`, at(2)));
      const later = [...page, ...chat];
      // Refreshed again, it stays where it was found and takes no other place.
      const again = refresh(later, held);
      expect(again.map((m) => m.id)).toEqual(["m-1"]);
      expect(again[0]!.placedBefore).toBeUndefined();
      const shown = shape(withHistory(later, again, before));
      expect(shown).toHaveLength(later.length);
      expect(shown[0]).toEqual(["look", ["a"]]);
    });

    it("gives two live messages that say the same a copy each, and takes the files back from neither", () => {
      const first = withFiles(msg("m-1", "user", "look", at(0)), "a");
      const second = withFiles(msg("m-2", "user", "look", at(1)), "b");
      const page = [msg("h1", "user", "look", at(0)), msg("h2", "user", "look", at(1)), msg("h3", "assistant", "Seen.", at(2))];
      const held = refresh(page, [first, second]);
      expect(held.map((m) => m.keptAs)).toEqual(["h1", "h2"]);
      expect(shape(withHistory(page, held, before))).toEqual([["look", ["a"]], ["look", ["b"]], ["Seen.", []]]);
    });

    it("doesn't give a later message that said the same an earlier one's copy while the hub hasn't kept it", () => {
      const first = withFiles(msg("m-1", "user", "look", at(0)), "a");
      const second = withFiles(msg("m-2", "user", "look", at(1)), "b");
      const page = [msg("h1", "user", "look", at(0))];
      const held = refresh(page, [first, second]);
      expect(held.map((m) => [m.keptAs, m.placedBefore])).toEqual([
        ["h1", undefined],
        [undefined, undefined],
      ]);
      expect(shape(withHistory(page, held, before))).toEqual([["look", ["a"]], ["look", ["b"]]]);
      // Nor once the first has its copy: that one is taken.
      expect(settle(page, held, before).twins.size).toBe(0);
      // The next read that has it decides.
      const later = [...page, msg("h2", "user", "look", at(1))];
      const again = refresh(later, held);
      expect(again.map((m) => m.keptAs)).toEqual(["h1", "h2"]);
      expect(shape(withHistory(later, again, before))).toEqual([["look", ["a"]], ["look", ["b"]]]);
    });

    it("gives each its own copy when the hub has both, however far apart they were said", () => {
      const first = withFiles(msg("m-1", "user", "look", at(0)), "a");
      const second = withFiles(msg("m-2", "user", "look", at(5)), "b");
      const page = [msg("h1", "user", "look", at(0)), msg("h2", "user", "look", at(5))];
      expect([...settle(page, [first, second], before).twins]).toEqual([
        ["m-2", "h2"],
        ["m-1", "h1"],
      ]);
      expect(shape(withHistory(page, [first, second], before))).toEqual([["look", ["a"]], ["look", ["b"]]]);
    });

    it("doesn't count a message that said the same long before as the later one's copy", () => {
      const first = withFiles(msg("m-1", "user", "look", at(0)), "a");
      const second = withFiles(msg("m-2", "user", "look", at(1)), "b");
      const page = [msg("h0", "user", "look", "2026-10-28T06:00:00.000Z"), msg("h1", "user", "look", at(0))];
      const { twins, anchors } = settle(page, [first, second], before);
      expect([[...twins], anchors.size]).toEqual([[["m-1", "h1"]], 0]);
    });

    it("shows two held messages that said the same in order before either is settled", () => {
      const first = withFiles(msg("m-1", "user", "look", at(0)), "a");
      const second = withFiles(msg("m-2", "user", "look", at(1)), "b");
      expect(shape(withHistory([msg("h1", "user", "look", at(0))], [first, second], before))).toEqual([["look", ["a"]], ["look", ["b"]]]);
    });

    it("keeps its place across later refreshes", () => {
      const anchored = { ...withFiles(msg("m-3", "user", "", at(2)), "c"), placedBefore: "h4" };
      const later = settle(kept, [anchored, msg("m-7", "user", "more chat", at(4))], before);
      expect(later.anchors.has("m-3")).toBe(false);
    });
  });

  it("doesn't take a message with no files for one that has them", () => {
    const kept = [withFiles(msg("h1", "user", "look", at(0)), "a")];
    expect(covered(kept, [msg("m-1", "user", "look", at(0))], before).size).toBe(0);
  });

  it("reads a person's files off the page the hub gives", async () => {
    answer(() =>
      json({
        messages: [
          { id: "h1", from: "user", text: "", at: at(0), attachments: [file("c")] },
          { id: "h2", from: "user", text: "", at: at(1) },
        ],
      }),
    );
    const page = await fetchHistory(hub, "scout");
    expect(shape(page!.messages)).toEqual([["", ["c"]]]);
  });
});

describe("a DM's history in the store", () => {
  const agent = { hubId: "local", id: "scout", name: "Scout", model: null, provider: null, isDefault: false };

  it("sends a DM turn, spoken when said aloud, with its files", async () => {
    answer(() => json({ messages: [], more: false }));
    useChat.getState().openDm("local/scout");
    await vi.waitFor(() => expect(useChat.getState().histories["local/scout"]?.state).toBe("ready"));
    const dm = opened.at(-1)!;
    const file = { artifact_id: "art_1", media_type: "text/plain", filename: "a.txt", size: 1 };
    const aloud = { reply: "spoken", speech: { provider: "fish_audio", model: "s1" } } as const;
    expect(useChat.getState().send("local/scout", "status?", { voice: aloud, attachments: [file] })).toBe(true);
    expect(dm.sent.at(-1)).toEqual([
      "status?",
      {
        turn: { place: { kind: "dm" }, speaker: { kind: "person" }, hop: 0, context: [], spoken: true, voice: aloud },
        attachments: [file],
      },
    ]);
  });

  it("sends a dictated turn as not spoken, and a typed one with no voice", async () => {
    answer(() => json({ messages: [], more: false }));
    useChat.getState().openDm("local/scout");
    await vi.waitFor(() => expect(useChat.getState().histories["local/scout"]?.state).toBe("ready"));
    const dm = opened.at(-1)!;
    useChat.getState().send("local/scout", "note this", { voice: { reply: "written" } });
    expect(dm.sent.at(-1)?.[1]).toEqual({
      turn: { place: { kind: "dm" }, speaker: { kind: "person" }, hop: 0, context: [], spoken: false, voice: { reply: "written" } },
      attachments: undefined,
    });
    useChat.getState().send("local/scout", "typed");
    expect(dm.sent.at(-1)?.[1]).toEqual({
      turn: { place: { kind: "dm" }, speaker: { kind: "person" }, hop: 0, context: [], spoken: false },
      attachments: undefined,
    });
  });

  it("reads it again once a turn ends, then forgets the turn", async () => {
    answer(() => json({ messages: [{ id: "r1", from: "agent", text: "Green." }], more: false }));
    useChat.getState().openDm("local/scout");
    await vi.waitFor(() => expect(useChat.getState().histories["local/scout"]?.state).toBe("ready"));
    const dm = opened.at(-1)!;
    const reads = fetched.length;
    const ended = { ref: "t1", replyId: "r1", text: "Green.", working: null, tools: [], attachments: [], state: "ended" as const, acked: true };
    dm.change({ ...emptyConversation(), connected: true, turns: { t1: ended } });
    dm.change({ ...emptyConversation(), connected: true, turns: { t1: ended } });
    await vi.waitFor(() => expect(dm.forgotten).toEqual(["t1"]));
    expect(fetched.length).toBe(reads + 1);
  });

  it("reads it again for each message the hub pushes outside a turn, whose cards only its copy carries", async () => {
    answer(() => json({ messages: [], more: false }));
    useChat.getState().openDm("local/scout");
    await vi.waitFor(() => expect(useChat.getState().histories["local/scout"]?.state).toBe("ready"));
    const dm = opened.at(-1)!;
    dm.change({ ...emptyConversation(), connected: true });
    const reads = fetched.length;
    dm.change({ ...emptyConversation(), connected: true, pushed: 1 });
    dm.change({ ...emptyConversation(), connected: true, pushed: 1 });
    await vi.waitFor(() => expect(fetched.length).toBe(reads + 1));
  });

  beforeEach(() => {
    useChat.setState({ hubs: [hub], roster: [agent], conversations: {}, histories: {}, activeAgent: null });
  });
  afterEach(() => useChat.getState().forget("local/scout"));

  describe("what a read is known to have seen", () => {
    const start = "2026-10-28T10:00:00.000Z";
    const mid = "2026-10-28T10:00:01.000Z";
    const end = "2026-10-28T10:00:02.000Z";
    const key = "local/scout";

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(start);
    });
    afterEach(() => vi.useRealTimers());

    /** Answers `messages`, as the read takes until `end` to come back. */
    const answerAfterAWhile = (messages: unknown[]) =>
      answer(() => {
        vi.setSystemTime(end);
        return json({ messages, more: false });
      });
    const stored = () => useChat.getState().histories[key]!;

    it("is what was there when it began, on opening a DM and on reading it again", async () => {
      answerAfterAWhile([{ id: "h1", from: "user", text: "look", at: "2026-10-28T09:00:00.000Z" }]);
      useChat.getState().openDm(key);
      await vi.waitFor(() => expect(stored().state).toBe("ready"));
      expect(stored().loadedAt).toBe(start);

      const again = "2026-10-28T10:00:01.500Z";
      vi.setSystemTime(again);
      await useChat.getState().refreshHistory(key);
      expect(stored().loadedAt).toBe(again);
    });

    it("keeps the messages a read again says the same of as they were, so none is drawn again", async () => {
      answerAfterAWhile([
        { id: "h1", from: "user", text: "status?", at: start },
        { id: "h2", from: "agent", text: "Working on it.", at: start },
      ]);
      useChat.getState().openDm(key);
      await vi.waitFor(() => expect(stored().state).toBe("ready"));
      const [asked, answered] = stored().messages;
      answerAfterAWhile([
        { id: "h1", from: "user", text: "status?", at: start },
        { id: "h2", from: "agent", text: "All done.", at: start },
        { id: "h3", from: "user", text: "thanks", at: mid },
      ]);
      await useChat.getState().refreshHistory(key);
      const [h1, h2, h3] = stored().messages;
      expect(h1).toBe(asked);
      expect(h2).not.toBe(answered);
      expect([h2!.content, h3!.content]).toEqual(["All done.", "thanks"]);
    });

    it("doesn't take an image sent while it ran for an earlier message that said the same", async () => {
      answerAfterAWhile([{ id: "h1", from: "user", text: "look", at: start }]);
      useChat.getState().openDm(key);
      await vi.waitFor(() => expect(stored().state).toBe("ready"));
      const sent: ChatMessage = {
        ...msg("m-1", "user", "look", mid),
        attachments: [{ artifact_id: "a", media_type: "image/png", filename: "a.png", size: 1 }],
      };
      expect(withHistory(stored().messages, [sent], stored().loadedAt).map((m) => m.id)).toEqual(["h1", "m-1"]);
    });

    it("still covers a reply begun before it that finished while it ran", async () => {
      answerAfterAWhile([
        { id: "h1", from: "user", text: "go", at: start },
        { id: "h2", from: "assistant", text: "Done.", at: start },
      ]);
      useChat.getState().openDm(key);
      await vi.waitFor(() => expect(stored().state).toBe("ready"));
      const live = [msg("m-1", "user", "go", "2026-10-28T09:59:58.000Z"), msg("m-2", "assistant", "Done.", "2026-10-28T09:59:59.000Z")];
      expect(withHistory(stored().messages, live, stored().loadedAt).map((m) => m.id)).toEqual(["h1", "h2"]);
    });

    it("covers a message sent while it ran that it has, on opening a DM and on reading it again", async () => {
      answer(() => {
        vi.setSystemTime(end);
        opened.at(-1)!.change({ ...emptyConversation(), messages: [msg("m-1", "user", "hi", mid)] });
        return json({ messages: [{ id: "h1", from: "user", text: "hi", at: mid }], more: false });
      });
      useChat.getState().openDm(key);
      await vi.waitFor(() => expect(stored().state).toBe("ready"));
      const dm = opened.at(-1)!;
      expect(dm.dropped).toEqual([new Set(["m-1"])]);

      vi.setSystemTime("2026-10-28T10:00:03.000Z");
      answer(() => {
        vi.setSystemTime("2026-10-28T10:00:05.000Z");
        dm.change({ ...emptyConversation(), messages: [msg("m-2", "user", "and you?", "2026-10-28T10:00:04.000Z")] });
        return json({
          messages: [
            { id: "h1", from: "user", text: "hi", at: mid },
            { id: "h2", from: "user", text: "and you?", at: "2026-10-28T10:00:04.000Z" },
          ],
          more: false,
        });
      });
      await useChat.getState().refreshHistory(key);
      expect(dm.dropped.at(-1)).toEqual(new Set(["m-2"]));
    });

    it("doesn't take a message sent while it ran for one an earlier read had", async () => {
      const page = [
        { id: "h1", from: "user", text: "ok", at: start },
        { id: "h2", from: "agent", text: "Sure.", at: start },
      ];
      answerAfterAWhile(page);
      useChat.getState().openDm(key);
      await vi.waitFor(() => expect(stored().state).toBe("ready"));
      const dm = opened.at(-1)!;
      vi.setSystemTime("2026-10-28T10:00:03.000Z");
      answer(() => {
        vi.setSystemTime("2026-10-28T10:00:05.000Z");
        dm.change({ ...emptyConversation(), messages: [msg("m-1", "user", "ok", "2026-10-28T10:00:04.000Z")] });
        return json({ messages: page, more: false });
      });
      await useChat.getState().refreshHistory(key);
      expect(dm.dropped.flatMap((ids) => [...ids])).toEqual([]);
    });

    it("never goes back to an earlier read's, when that one comes back last", async () => {
      const said = (id: string) => ({ id, from: "user", text: id, at: start });
      answerAfterAWhile([said("h1")]);
      useChat.getState().openDm(key);
      await vi.waitFor(() => expect(stored().state).toBe("ready"));
      const pending: ((r: Response) => void)[] = [];
      vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((r) => pending.push(r))));
      vi.setSystemTime("2026-10-28T10:00:03.000Z");
      const earlier = useChat.getState().refreshHistory(key);
      vi.setSystemTime("2026-10-28T10:00:04.000Z");
      const later = useChat.getState().refreshHistory(key);
      await vi.waitFor(() => expect(pending).toHaveLength(2));
      pending[1]!(json({ messages: [said("h1"), said("h2"), said("h3")], more: false }));
      await later;
      pending[0]!(json({ messages: [said("h1"), said("h2")], more: false }));
      await earlier;
      expect(stored().loadedAt).toBe("2026-10-28T10:00:04.000Z");
      expect(stored().messages.map((m) => m.id)).toEqual(["h1", "h2", "h3"]);
    });
  });

  it("reads it when the DM opens, and pages back with the earliest id", async () => {
    answer((u) =>
      u.searchParams.get("before") === "h3"
        ? json({ messages: [{ id: "h1", from: "user", text: "a" }, { id: "h2", from: "agent", text: "b" }], more: false })
        : json({ messages: [{ id: "h3", from: "user", text: "c" }, { id: "h4", from: "agent", text: "d" }], more: true }),
    );
    useChat.getState().openDm("local/scout");
    await vi.waitFor(() => expect(useChat.getState().histories["local/scout"]?.state).toBe("ready"));
    expect(useChat.getState().histories["local/scout"]!.messages.map((m) => m.id)).toEqual(["h3", "h4"]);
    await useChat.getState().loadEarlier("local/scout");
    const h = useChat.getState().histories["local/scout"]!;
    expect(h.messages.map((m) => m.id)).toEqual(["h1", "h2", "h3", "h4"]);
    expect(h.more).toBe(false);
    await useChat.getState().loadEarlier("local/scout");
    expect(fetched).toHaveLength(2);
  });

  it("starts empty, with no error, on a hub that doesn't keep it", async () => {
    answer(() => json({ error: "not found" }, 404));
    useChat.getState().openDm("local/scout");
    await vi.waitFor(() => expect(useChat.getState().histories["local/scout"]?.state).toBe("absent"));
    expect(useChat.getState().histories["local/scout"]!.messages).toEqual([]);
  });

  it("says it failed, and reads it again when the DM is opened again", async () => {
    answer(() => json({ error: "boom" }, 502));
    useChat.getState().openDm("local/scout");
    await vi.waitFor(() => expect(useChat.getState().histories["local/scout"]?.state).toBe("failed"));
    answer(() => json({ messages: [{ id: "h1", from: "agent", text: "hi" }], more: false }));
    useChat.getState().openDm("local/scout");
    await vi.waitFor(() => expect(useChat.getState().histories["local/scout"]?.state).toBe("ready"));
  });

  it("reads it again after a turn you didn't start, so what the overseer asked shows, and the live copies give way", async () => {
    answer(() => json({ messages: [{ id: "h1", from: "user", text: "hi" }, { id: "h2", from: "agent", text: "Hello." }], more: false }));
    useChat.getState().openDm("local/scout");
    await vi.waitFor(() => expect(useChat.getState().histories["local/scout"]?.state).toBe("ready"));
    const dm = opened.at(-1)!;
    const answerLive = msg("m-1", "assistant", "Staging is green.", "2026-10-28T09:00:00.000Z");
    const live: ConversationState = { ...emptyConversation(), connected: true, messages: [answerLive] };
    answer(() =>
      json({
        messages: [
          { id: "h1", from: "user", text: "hi" },
          { id: "h2", from: "agent", text: "Hello." },
          { id: "h3", from: "user", text: "Atlas asks: how is staging?" },
          { id: "h4", from: "agent", text: "Staging is green." },
        ],
        more: false,
      }),
    );
    dm.change({ ...live, working: { since: 0, at: 0, phase: "writing", step: "Writing" }, unprompted: true });
    expect(fetched).toHaveLength(1);
    dm.change(live);
    await vi.waitFor(() => expect(useChat.getState().histories["local/scout"]!.messages.map((m) => m.id)).toEqual(["h1", "h2", "h3", "h4"]));
    expect(dm.dropped).toEqual([new Set(["m-1"])]);
  });

  it("isn't read again after a turn whose prompt came live", async () => {
    answer(() => json({ messages: [], more: false }));
    useChat.getState().openDm("local/scout");
    await vi.waitFor(() => expect(useChat.getState().histories["local/scout"]?.state).toBe("ready"));
    const dm = opened.at(-1)!;
    const live: ConversationState = { ...emptyConversation(), connected: true };
    dm.change({ ...live, working: { since: 0, at: 0, phase: "thinking", step: "Thinking" }, unprompted: true });
    dm.change({ ...live, working: { since: 0, at: 0, phase: "thinking", step: "Thinking" }, unprompted: false });
    dm.change(live);
    await new Promise((r) => setTimeout(r, 0));
    expect(fetched).toHaveLength(1);
  });

  it("is read again after a turn you didn't start on a paired hub too, which may not send its prompt live", async () => {
    const remote: HubAccount = { ...hub, id: "dw", local: false };
    useChat.setState({ hubs: [remote], roster: [{ ...agent, hubId: "dw" }] });
    answer(() => json({ messages: [], more: false }));
    useChat.getState().openDm("dw/scout");
    await vi.waitFor(() => expect(useChat.getState().histories["dw/scout"]?.state).toBe("ready"));
    const dm = opened.at(-1)!;
    const live: ConversationState = { ...emptyConversation(), connected: true };
    dm.change({ ...live, working: { since: 0, at: 0, phase: "writing", step: "Writing" }, unprompted: true });
    dm.change(live);
    await vi.waitFor(() => expect(fetched).toHaveLength(2));
    useChat.getState().forget("dw/scout");
  });

  it("is read again once after a turn you didn't start that runs on between its answers, and takes it as ended once it goes quiet", async () => {
    const remote: HubAccount = { ...hub, id: "dw", local: false };
    useChat.setState({ hubs: [remote], roster: [{ ...agent, hubId: "dw" }] });
    answer(() => json({ messages: [], more: false }));
    useChat.getState().openDm("dw/scout");
    await vi.waitFor(() => expect(useChat.getState().histories["dw/scout"]?.state).toBe("ready"));
    const dm = opened.at(-1)!;
    const live: ConversationState = { ...emptyConversation(), connected: true, endsOwn: true };
    const writing = { since: 0, at: 0, phase: "writing" as const, step: "Writing" };
    dm.change({ ...live, working: writing, unprompted: true, heardAt: Date.now() });
    dm.change({ ...live, unprompted: true, heardAt: Date.now() });
    dm.change({ ...live, working: writing, unprompted: true, heardAt: Date.now() });
    await new Promise((r) => setTimeout(r, 0));
    expect(fetched).toHaveLength(1);
    expect(dm.lapsedOwn).toBe(0);
    dm.change(live);
    await vi.waitFor(() => expect(fetched).toHaveLength(2));
    dm.change({ ...live, unprompted: true, heardAt: Date.now() - STREAM_END_GRACE_MS });
    await new Promise((r) => setTimeout(r, 0));
    expect(dm.lapsedOwn).toBe(1);
    useChat.getState().forget("dw/scout");
  });

  it("tells a DM its boss's own turns end by saying so, while its boss runs as one conversation", async () => {
    answer(() => json({ messages: [], more: false }));
    useChat.getState().openDm("local/scout");
    const dm = opened.at(-1)!;
    expect(dm.endsOwn).toEqual([false]);
    useBossStates.setState({ "local/scout": { runtime: "conversation", conversations: [] } });
    useBossStates.setState({ "local/scout": { runtime: "classic", conversations: [] } });
    expect(dm.endsOwn).toEqual([false, true, false]);
    useChat.getState().forget("local/scout");
    useBossStates.setState({ "local/scout": { runtime: "conversation", conversations: [] } });
    expect(dm.endsOwn).toEqual([false, true, false]);
    useBossStates.setState({}, true);
  });

  it("knows who you are on each hub that says, with your picture there", async () => {
    answer((u) =>
      u.pathname === "/api/me"
        ? json({ id: u.host === "dw.example" ? "u-dw" : "u-local", display_name: " Sam ", picture: { version: "v1", source: "slack", at: "2026-10-30T09:00:00Z", slack: "Acme" } })
        : json({ agents: [{ id: "scout", name: "Scout" }] }),
    );
    useChat.setState({ me: {} });
    useChat.getState().setHubs([hub, { ...hub, id: "dw", url: "https://dw.example", local: false }]);
    await vi.waitFor(() => expect(Object.keys(useChat.getState().me).sort()).toEqual(["dw", "local"]));
    expect(useChat.getState().me.dw).toEqual({ id: "u-dw", name: "Sam", picture: { version: "v1", source: "slack", at: "2026-10-30T09:00:00Z", slack: "Acme" } });
  });

  it("does without you where the hub won't say who you are", async () => {
    answer((u) => (u.pathname === "/api/me" ? json({ error: "no" }, 404) : json({ agents: [] })));
    useChat.setState({ me: {} });
    useChat.getState().setHubs([hub]);
    await vi.waitFor(() => expect(fetched.some((u) => u.pathname === "/api/me")).toBe(true));
    await new Promise((r) => setTimeout(r, 0));
    expect(useChat.getState().me).toEqual({});
  });

  it("isn't read again after a turn you started", async () => {
    answer(() => json({ messages: [], more: false }));
    useChat.getState().openDm("local/scout");
    await vi.waitFor(() => expect(useChat.getState().histories["local/scout"]?.state).toBe("ready"));
    const dm = opened.at(-1)!;
    const live: ConversationState = { ...emptyConversation(), connected: true };
    dm.change({ ...live, working: { since: 0, at: 0, phase: "sending", step: "Sending" } });
    dm.change(live);
    await new Promise((r) => setTimeout(r, 0));
    expect(fetched).toHaveLength(1);
  });

  it("keeps what an overseer's messages offer to act on, even with no text", async () => {
    const desk = { suggestions: [{ id: "sg-1", text: "Stop the test.", state: "open" }] };
    answer(() =>
      json({
        messages: [
          { id: "h1", from: "agent", text: "It looks stuck.", desk },
          { id: "h2", from: "agent", text: "", desk },
          { id: "h3", from: "agent", text: "" },
          { id: "h4", from: "user", text: "ok", desk },
        ],
        more: false,
      }),
    );
    const page = await fetchHistory(hub, "desk");
    expect(page!.messages.map((m) => [m.id, m.desk])).toEqual([
      ["h1", desk],
      ["h2", desk],
      ["h4", undefined],
    ]);
  });
});
