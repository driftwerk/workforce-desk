import { describe, expect, it } from "vitest";
import { backgroundLine, bossHandles, failedLine, heldFor, lookOf, restartedLine, sessionLine, shownState, STATE_WORDS, statusOf, waitsLine, waitsOnYou } from "./background";
import { clock } from "./time";
import { NOW, at } from "./testing";

describe("work left running in the background", () => {
  it("is said with how many and for how long", () => {
    expect(backgroundLine({ count: 2, since: at(6) }, NOW)).toBe("Waiting on 2 background tasks · 6m");
    expect(backgroundLine({ count: 1, since: at(65) }, NOW)).toBe("Waiting on 1 background task · 1h 05m");
  });

  it("says what a held-up session waits on and for how long", () => {
    expect(waitsLine({ words: "waiting for a build slot", since: at(3) }, NOW)).toBe("waiting for a build slot, 3m");
  });

  it("keeps a session that's done but still running work working", () => {
    expect(shownState({ state: "done", background: { count: 1, since: at(1) } })).toBe("working");
    expect(shownState({ state: "done", background: null })).toBe("done");
    expect(shownState({ state: "done" })).toBe("done");
    expect(shownState({ state: "blocked", background: { count: 1, since: at(1) } })).toBe("blocked");
  });

  it("says a restarted session is re-checking its work, never waiting on what stopped", () => {
    const restarted = { at: at(3), stopped: 6 };
    const labels = { starting: "Starting", working: "Working", blocked: "Blocked", asking: "Asking", done: "Done", idle: "Idle", interrupted: "Interrupted", stopped: "Stopped", closed: "Closed" } as const;
    const line = `Restarted ${clock(at(3))}, re-checking its work`;
    expect(restartedLine({ state: "working", restarted })).toBe(line);
    expect(statusOf({ state: "working", restarted, background: null }, labels, NOW)).toBe(line);
    expect(restartedLine({ state: "done", restarted })).toBeNull();
    expect(statusOf({ state: "done", restarted: null, background: null }, labels, NOW)).toBe("Done");
  });
});

// 19 Nov: "if Desk is driving it and dealing with it then it doesn't need me".
describe("a session its boss has", () => {
  const labels = { starting: "starting", working: "working", blocked: "needs you", asking: "asked", done: "done", idle: "idle", interrupted: "interrupted", stopped: "stopped", closed: "closed" } as const;

  it("waits on nobody but its boss: calm, said as the boss having it", () => {
    for (const state of ["blocked", "asking"] as const) {
      const s = { state, bossHas: "Desk" };
      expect(waitsOnYou(s)).toBe(false);
      expect(bossHandles(s)).toBe(true);
      expect(lookOf(s)).toBe("handled");
      expect(statusOf(s, labels)).toBe("Desk has it");
    }
  });

  it("is the person's as ever with no boss on it", () => {
    expect(waitsOnYou({ state: "blocked" })).toBe(true);
    expect(waitsOnYou({ state: "asking", bossHas: undefined })).toBe(true);
    expect(lookOf({ state: "asking" })).toBe("blocked");
    expect(statusOf({ state: "blocked" }, labels)).toBe("needs you");
  });

  it("held on the person's word, it says what it asks them", () => {
    const asks = "Desk asks you: Ship the small scope or the whole ticket?";
    expect(heldFor({ state: "idle", waitsOnYou: asks })).toBe(asks);
    expect(heldFor({ state: "idle", waitsOnYou: asks, bossHas: "Desk" })).toBeNull();
    expect(heldFor({ state: "asking", waitsOnYou: "You're driving it." })).toBeNull();
    expect(heldFor({ state: "idle" })).toBeNull();
  });

  it("only changes what it waits on: working is working", () => {
    expect(bossHandles({ state: "working", bossHas: "Desk" })).toBe(false);
    expect(lookOf({ state: "working", bossHas: "Desk" })).toBe("working");
  });
});

describe("a session's line where a ticket names it", () => {
  const pending = { id: "p1", tool: "Bash", detail: "npm test", since: at(1), answerable: true };
  const limit = "It stopped on its plan's usage limit";

  it("says how its turn failed once it is over, and not while the next one runs", () => {
    expect(sessionLine({ state: "done", background: null, pending: null, failed: limit }, NOW)).toBe(limit);
    expect(failedLine({ state: "idle", failed: "Desk lost sight of this Codex session" })).toBe("Desk lost sight of this Codex session");
    expect(failedLine({ state: "working", failed: limit })).toBeNull();
    expect(sessionLine({ state: "working", background: null, pending: null, failed: limit }, NOW)).toBe("working");
  });

  it("says what it waits on the person for, and only that it waits while its boss has it", () => {
    expect(sessionLine({ state: "blocked", background: null, pending }, NOW)).toBe("needs you · Bash · npm test");
    expect(sessionLine({ state: "blocked", background: null, pending, bossHas: "Desk" }, NOW)).toBe("Desk has it");
    expect(sessionLine({ state: "blocked", background: null, pending: null }, NOW)).toBe("needs you");
  });

  it("says it waits for the person to trust its folder while its CLI's own dialog holds it", () => {
    const trust = { id: "p2", tool: "Trust", detail: "/home/person/dev/infra", since: at(1), answerable: false, why: "Waiting for you to trust this folder" };
    expect(sessionLine({ state: "blocked", background: null, pending: trust }, NOW)).toBe("Waiting for you to trust this folder");
    expect(statusOf({ state: "blocked", background: null, pending: trust }, STATE_WORDS)).toBe("Waiting for you to trust this folder");
    expect(statusOf({ state: "blocked", background: null, pending: { ...trust, why: undefined } }, STATE_WORDS)).toBe("Waiting for you to trust this folder");
    expect(statusOf({ state: "blocked", background: null, pending: { ...trust, tool: "Dialog", why: undefined } }, STATE_WORDS)).toBe(
      "Waiting for you to answer in its terminal",
    );
    expect(statusOf({ state: "blocked", background: null, pending: { ...trust, answerable: true } }, STATE_WORDS)).toBe("needs you");
  });

  it("is otherwise its status", () => {
    expect(sessionLine({ state: "working", background: null, pending: null }, NOW)).toBe("working");
    expect(sessionLine({ state: "idle", background: null, pending: null, failed: null }, NOW)).toBe("idle");
    expect(sessionLine({ state: "done", background: { count: 2, since: at(6) }, pending: null }, NOW)).toBe("Waiting on 2 background tasks · 6m");
  });
});
