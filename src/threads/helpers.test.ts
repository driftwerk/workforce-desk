import { describe, expect, it } from "vitest";
import type { WorkChannel } from "../chat/channels";
import { helperChild as helper } from "./testing";
import type { ChatMessage } from "../chat/types";
import {
  helped,
  helperChip,
  helpersByAnchor,
  helperName,
  helperOn,
  helperReplies,
  helpersLine,
  helperState,
  isReply,
  prLabel,
  SAID_MAX,
  withHelper,
} from "./helpers";
import { parseThread } from "./list";

const msg = (id: string, over: Partial<ChatMessage> = {}): ChatMessage => ({ id, role: "assistant", content: `said ${id}`, at: "2026-12-26T10:00:00Z", status: "complete", tools: [], ...over });
const answer = (id: string, to: string, at = "2026-12-26T10:00:00Z") => msg(id, { told: true, replyTo: to, at });

describe("where a helper stands", () => {
  it.each<[string, Partial<WorkChannel>, boolean, boolean, ReturnType<typeof helperState>]>([
    ["needs you before anything else", { needs: 1, running: true, paused: "stop" }, false, false, "needs"],
    ["failed while its turns fail", { paused: "failing" }, false, false, "failed"],
    ["stopped while paused for anything else", { paused: "limit", running: true }, false, false, "stopped"],
    ["running while its turn runs on the hub", { running: true, queued: true }, false, false, "running"],
    ["running while its turn runs here", {}, true, false, "running"],
    ["waiting for a slot", { queued: true }, false, false, "waiting"],
    ["idle with nothing going on", {}, false, false, "idle"],
    ["done once ended with an answer", { state: "archived" }, false, true, "done"],
    ["ended once ended without one", { state: "archived" }, false, false, "ended"],
    ["failed once ended failing", { state: "archived", paused: "failing" }, false, true, "failed"],
    ["done, not needing you, once its work is done", { state: "done", needs: 2 }, false, true, "done"],
  ])("is %s", (_, over, live, answered, state) => expect(helperState(helper(over), live, answered)).toBe(state));
});

describe("a helper's name", () => {
  it("is the one its hub gives", () => expect(helperName(helper(), "check the PRs")).toBe("Larkspur PRs"));

  it("is else its title's first 48 characters", () => {
    const named = helperName(helper({ name: null, title: "a".repeat(80) }), "check the PRs");
    expect(named).toHaveLength(48);
    expect(named.endsWith("…")).toBe(true);
  });

  it("is else the start of the message it is on", () => expect(helperName(helper({ name: null }), "check the PRs\nand more")).toBe("Check the PRs"));

  it("is a helper where nothing names it", () => expect(helperName(helper({ name: null, title: undefined }), undefined)).toBe("Helper"));
});

describe("a helper's answers in main", () => {
  it("count as replies, and notes, notices and reactions never do", () => {
    expect([answer("a", "row-1"), msg("n", { note: true }), msg("x", { notice: "turn_end" }), msg("r", { reactsTo: "row-1" }), msg("u", { role: "user" })].filter(isReply).map((m) => m.id)).toEqual([
      "a",
      "u",
    ]);
  });
});

describe("a helper's chip", () => {
  const thread = parseThread({ parent: "row-1", replies: 9, last_at: "2026-12-26T10:00:00Z", snippet: { who: "agent", text: "Snippet line", at: "2026-12-26T10:00:00Z" } })!;

  it("says its newest answer, clipped to a line", () => {
    const chip = helperChip({ helper: helper({ running: true, replies: 3 }), thread, anchor: "check", answers: [answer("a", "row-1"), answer("b", "row-1", "2026-12-26T11:00:00Z")].map((m, i) => ({ ...m, content: i ? `${"x".repeat(200)}\nmore` : "old" })), live: false, repliesOnly: false });
    expect(chip).toMatchObject({ name: "Larkspur PRs", state: "running", replies: 5 });
    expect(chip.said).toHaveLength(SAID_MAX);
  });

  it("says the newest reply its hub lists where it told you nothing yet, never yours", () => {
    expect(helperChip({ helper: helper(), thread, anchor: undefined, answers: [], live: false, repliesOnly: true }).said).toBe("Snippet line");
    const yours = { ...thread, snippet: { who: "user", text: "mine", at: thread.lastAt } };
    expect(helperChip({ helper: helper(), thread: yours, anchor: undefined, answers: [], live: false, repliesOnly: true }).said).toBeNull();
  });

  it("says why it is paused while stopped or failing", () => {
    const stopped = helper({ paused: "stop", pausedSaid: "You stopped it at 14:20." });
    expect(helperChip({ helper: stopped, thread: undefined, anchor: undefined, answers: [answer("a", "row-1")], live: false, repliesOnly: false }).said).toBe("You stopped it at 14:20.");
  });

  it("names its sessions and pull request where it has them", () => {
    const busy = helper({ sessions: [{ id: "s", name: "s", state: "working" }, { id: "t", name: "t", state: "working" }], pr: "https://git.example.com/acme/app/pull/482" });
    expect(helperChip({ helper: busy, thread: undefined, anchor: undefined, answers: [], live: false, repliesOnly: false }).facts).toEqual(["2 sessions", "PR #482"]);
    expect(helperChip({ helper: helper(), thread: undefined, anchor: undefined, answers: [], live: false, repliesOnly: false }).facts).toEqual([]);
  });

  it("counts the hub's replies alone where it counts them so, else the helper's with its answers in main", () => {
    expect(helperReplies(helper({ replies: 2 }), thread, 1, true)).toBe(9);
    expect(helperReplies(helper({ replies: 2 }), thread, 1, false)).toBe(3);
    expect(helperReplies(helper({ replies: 2 }), undefined, 1, true)).toBe(3);
  });
});

describe("a boss's helpers", () => {
  it("are found by the row they are on, never a channel there", () => {
    const work = helper({ helps: null, item: "i-1", conversation: "c-0" });
    expect(helperOn([work, helper()], "row-1")?.conversation).toBe("c-1");
    expect(helperOn([work], "row-1")).toBeUndefined();
  });

  it("are the open one where a row has more, else the first", () => {
    const ended = helper({ conversation: "c-0", state: "archived" });
    const later = helper({ conversation: "c-2", state: "archived" });
    expect(helpersByAnchor([ended, helper(), later]).get("row-1")?.conversation).toBe("c-1");
    expect(helpersByAnchor([ended, later]).get("row-1")?.conversation).toBe("c-0");
    expect([...helpersByAnchor([helper(), helper({ conversation: "c-3", anchor: "row-3" })]).keys()]).toEqual(["row-1", "row-3"]);
  });

  it("say how many work and how many need you", () => {
    expect(helpersLine([helper({ running: true }), helper({ queued: true }), helper({ needs: 1 }), helper({ running: true, paused: "stop" }), helper({ state: "archived", running: true })])).toBe(
      "2 helpers working · 1 needs you",
    );
    expect(helpersLine([helper({ needs: 1 }), helper({ needs: 2 })])).toBe("2 need you");
    expect(helpersLine([helper(), helper({ helps: null, item: "i", running: true })])).toBeNull();
  });

  it("give a listed thread their name, mark and themselves where its hub doesn't", () => {
    const listed = parseThread({ parent: "row-1", replies: 2, last_at: "2026-12-26T10:00:00Z" })!;
    expect(withHelper(listed, helper({ paused: "failing", pausedSaid: "Its turns failed." }))).toMatchObject({
      name: "Larkspur PRs",
      mark: "stopped",
      helper: { conversation: "c-1", said: "Its turns failed.", sessions: 0 },
    });
    expect(withHelper(listed, helper({ queued: true })).mark).toBe("running");
    expect(withHelper(listed, helper()).mark).toBeNull();
    const h2 = parseThread({ parent: "row-1", replies: 2, last_at: "2026-12-26T10:00:00Z", name: "Hub's name", mark: "needs" })!;
    expect(withHelper(h2, helper({ running: true }))).toMatchObject({ name: "Hub's name", mark: "needs" });
  });

  it("take an old channel's thread over, by their name, else the channel's, keeping what's unread", () => {
    const unread = { count: 2, for_you: 1, first: null, last: null, capped: false };
    const old = { ...parseThread({ parent: "row-1", replies: 2, last_at: "2026-12-26T10:00:00Z" })!, name: "Billing export", origin: "retired" as const, unread };
    expect(helped(old, helper({ name: "Export helper" }))).toMatchObject({ name: "Export helper", mark: null, origin: null, unread });
    expect(helped(old, helper({ name: null }))).toMatchObject({ name: "Billing export", origin: null });
    const plain = parseThread({ parent: "row-1", replies: 2, last_at: "2026-12-26T10:00:00Z", name: "Hub's name" })!;
    expect(helped(plain, helper({ name: "Export helper" }))).toBe(plain);
  });
});

describe("a helper's PR", () => {
  it("is said by its number where it has one", () => {
    expect(prLabel("driftwerk/workforce#612")).toBe("PR #612");
    expect(prLabel("https://github.com/driftwerk/workforce/pull/612/")).toBe("PR #612");
    expect(prLabel(" the billing PR ")).toBe("the billing PR");
  });
});
