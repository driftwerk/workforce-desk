import { describe, expect, it } from "vitest";
import type { WorkChannel } from "../chat/channels";
import { groupsOf, hasWork, jumpsOf, listedIn, rowOf, stepped, stepsOf, thinkingLine, workingIn } from "./workList";

const channel = (anchor: string, over: Partial<WorkChannel> = {}): WorkChannel => ({
  conversation: `c-${anchor}`,
  item: `i-${anchor}`,
  handle: anchor,
  anchor,
  title: `Work ${anchor}`,
  ticket: null,
  pr: null,
  state: "open",
  paused: null,
  running: false,
  queued: false,
  sessions: [],
  replies: 0,
  lastAt: null,
  needs: 0,
  doneEvidence: null,
  ...over,
});

const idle = { step: undefined, read: undefined, working: 0 };

describe("a boss's Work list", () => {
  const list = [
    channel("a"),
    channel("b", { needs: 2 }),
    channel("c", { state: "done" }),
    channel("d", { state: "archived" }),
    channel("e", { item: null }),
    channel("f", { running: true }),
  ];
  const groups = groupsOf(list);

  it("groups its channels by what they need, leaving archived ones and threads with no work out", () => {
    expect(groups.needs.map((c) => c.anchor)).toEqual(["b"]);
    expect(groups.working.map((c) => c.anchor)).toEqual(["a", "f"]);
    expect(groups.done.map((c) => c.anchor)).toEqual(["c"]);
    expect(hasWork(groups)).toBe(true);
    expect(hasWork(groupsOf([channel("x", { item: null }), channel("y", { state: "archived" })]))).toBe(false);
  });

  it("finds a channel by its anchor, archived too, but never a thread with no work", () => {
    expect(listedIn(list, "d")?.anchor).toBe("d");
    expect(listedIn(list, "e")).toBeUndefined();
    expect(listedIn(list, "zz")).toBeUndefined();
  });

  it("counts the channels whose turns run", () => {
    expect(workingIn(list)).toBe(1);
  });

  it("steps from main through what it shows, done only while open, and stays at either end", () => {
    expect(stepsOf(groups, false)).toEqual([null, "b", "a", "f"]);
    expect(stepsOf(groups, true)).toEqual([null, "b", "a", "f", "c"]);
    const steps = stepsOf(groups, false);
    expect(stepped(steps, null, 1)).toBe("b");
    expect(stepped(steps, "f", 1)).toBe("f");
    expect(stepped(steps, "b", -1)).toBeNull();
    expect(stepped(steps, null, -1)).toBeNull();
    expect(stepped(steps, "c", 1)).toBe("b");
  });

  it("lists what ⌘K can go to, by title in any case, main first", () => {
    expect(jumpsOf(groups, "").map((j) => [j.anchor, j.group])).toEqual([
      [null, "Main"],
      ["b", "Needs you"],
      ["a", "Working"],
      ["f", "Working"],
      ["c", "Done"],
    ]);
    expect(jumpsOf(groups, " WORK F ").map((j) => j.anchor)).toEqual(["f"]);
    expect(jumpsOf(groups, "main").map((j) => j.anchor)).toEqual([null]);
    expect(jumpsOf(groupsOf([channel("u", { title: "" })]), "untitled").map((j) => j.title)).toEqual(["Untitled work"]);
  });
});

describe("a channel's row", () => {
  it("thinks while its own turn runs here, saying what it does", () => {
    expect(rowOf(channel("a"), { ...idle, step: "Reading the release notes" })).toMatchObject({
      line: "thinking · reading the release notes",
      tone: "working",
      live: "thinking",
    });
    expect(thinkingLine("Thinking")).toBe("thinking");
    expect(thinkingLine(undefined)).toBe("thinking");
  });

  it("thinks while the hub says its turn runs, though it isn't open here", () => {
    expect(rowOf(channel("a", { running: true }), idle)).toMatchObject({ line: "thinking", tone: "working", live: "thinking" });
  });

  it("waits for a slot, saying how many are working", () => {
    expect(rowOf(channel("a", { queued: true }), { ...idle, working: 3 })).toMatchObject({
      line: "queued · 3 channels are working",
      tone: "idle",
      live: "queued",
    });
    expect(rowOf(channel("a", { queued: true }), { ...idle, working: 1 }).line).toBe("queued · 1 channel is working");
  });

  it("asks you, in the attention colour, with how many questions", () => {
    expect(rowOf(channel("a", { needs: 1 }), idle)).toMatchObject({ line: "1 question for you", tone: "blocked", needs: 1, live: null });
    expect(rowOf(channel("a", { needs: 2, running: true }), idle)).toMatchObject({ line: "thinking", tone: "blocked" });
  });

  it("says why it is paused, what finished it, and what runs for it", () => {
    expect(rowOf(channel("a", { paused: "stop" }), idle).line).toBe("stopped");
    expect(rowOf(channel("a", { paused: "global_stop" }), idle).line).toBe("stopped");
    expect(rowOf(channel("a", { paused: "channels" }), idle).line).toBe("paused while channels are off");
    expect(rowOf(channel("a", { paused: "plan" }), idle).line).toBe("paused at your plan's limit");
    expect(rowOf(channel("a", { paused: "budget" }), idle).line).toBe("paused");
    expect(rowOf(channel("a", { state: "done", doneEvidence: "PR #676 merged" }), idle)).toMatchObject({ line: "PR #676 merged", tone: "done" });
    expect(rowOf(channel("a", { state: "done" }), idle).line).toBe("done");
    expect(rowOf(channel("a", { sessions: [{ id: "s", name: "x", state: "working" }] }), idle)).toMatchObject({ line: "1 session at work", tone: "working" });
    expect(rowOf(channel("a", { sessions: [{ id: "s", name: "x", state: "idle" }, { id: "t", name: "y", state: "done" }] }), idle)).toMatchObject({
      line: "nothing running",
      tone: "idle",
    });
    expect(rowOf(channel("a"), idle)).toMatchObject({ line: "nothing running", tone: "idle", title: "Work a" });
  });

  it("is unread while it said something after how far you read", () => {
    const said = channel("a", { lastAt: "2026-12-18T10:00:00Z" });
    expect(rowOf(said, idle).unread).toBe(true);
    expect(rowOf(said, { ...idle, read: { at: "2026-12-18T09:00:00Z", message: null } }).unread).toBe(true);
    expect(rowOf(said, { ...idle, read: { at: "2026-12-18T10:00:00Z", message: null } }).unread).toBe(false);
    expect(rowOf(channel("a"), idle).unread).toBe(false);
  });
});
