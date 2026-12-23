import { describe, expect, it } from "vitest";
import type { BossPlanTicket, PlannedTicket } from "../hub/types";
import { PlanHub, ticket } from "./planTesting";
import progressCases from "./fixtures/plan/progress.json";
import wavesCases from "./fixtures/plan/waves.json";
import {
  awaiting,
  changesBetween,
  draftOf,
  folderShown,
  needChoices,
  ownWorktrees,
  progress,
  progressLine,
  full,
  ruled,
  standing,
  waveTitle,
  waves,
  withoutTicket,
  liveCard,
  isCardText,
  pausedLabel,
  runsOtherwise,
  planGroups,
  planNote,
  standOf,
  type PlanTicket,
} from "./plan";

// The hub's `plan::waves` and `plan::progress` are tested on these same
// cases (crates/desk/fixtures/plan in the hub): Desk must say the same.
describe("the plan's rules agree with the hub's", () => {
  for (const c of wavesCases.cases)
    it(`waves: ${c.name}`, () => {
      expect(waves(c.tickets as PlanTicket[])).toEqual(c.waves);
    });
  for (const c of progressCases.cases)
    it(`progress: ${c.name}`, () => {
      expect(progress(c.tickets as PlanTicket[])).toEqual(c.progress);
    });

  // Desk keeps its own copy while hub.ref is a hub without plans; once it
  // is one with them (CI checks the hub out beside Desk), a change on
  // either side shows here.
  const theirs = import.meta.glob<unknown>("../../../workforce-public-desk/crates/desk/fixtures/plan/*.json", { eager: true, import: "default" });
  const ours: Record<string, unknown> = { "waves.json": wavesCases, "progress.json": progressCases };
  it.skipIf(Object.keys(theirs).length === 0)("the copies are the hub's at hub.ref (skipped while hub.ref has no plans)", () => {
    const named = Object.fromEntries(Object.entries(theirs).map(([path, v]) => [path.split("/").pop()!, v]));
    expect(named).toEqual(ours);
  });
});

const t = (id: string, needs: string[] = [], over: Partial<PlanTicket> = {}): PlanTicket => ({ id, key: id.toUpperCase(), state: "todo", rank: 0, needs, ...over });

describe("a ticket held back", () => {
  it("is held only while it still waits in To do with no one on it", () => {
    const why = "its session ended as it started (exit 1)";
    expect(ruled(ticket(1, "Fix it", { state: "todo", heldBack: why })).heldBack).toBe(why);
    expect(ruled(ticket(1, "Fix it", { state: "backlog", heldBack: why })).heldBack).toBeNull();
    expect(ruled(ticket(1, "Fix it", { state: "todo", heldBack: why, assignee: { kind: "manager", id: "sarah", name: "Sarah" } })).heldBack).toBeNull();
    expect(ruled(ticket(1, "Fix it", { state: "todo" })).heldBack).toBeNull();
  });
});

describe("the plan card's words", () => {
  const tickets = new Map(
    [t("a"), t("b"), t("c", ["a"]), t("d", ["b", "c"])].map((x) => [x.id, x] as const),
  );
  it("heads each wave: at once, then after what it waits on, last", () => {
    const all = [["a", "b"], ["c"], ["d"]];
    expect(waveTitle(0, all, tickets)).toEqual({ label: "Starts at once", note: "2 side by side" });
    expect(waveTitle(1, all, tickets)).toEqual({ label: "Then", note: "after A" });
    expect(waveTitle(2, all, tickets)).toEqual({ label: "Last", note: null });
    // Two waves: the second comes then, after what it needs.
    expect(waveTitle(1, [["a"], ["c"]], tickets)).toEqual({ label: "Then", note: "after A" });
    expect(waveTitle(0, [["a"]], tickets)).toEqual({ label: "Starts at once", note: null });
  });

  it("gives a worktree to a ticket beside an earlier one in the same folder", () => {
    const folders = new Map([
      ["a", { folder: "/w/web" }],
      ["b", { folder: "/w/web" }],
      ["c", { folder: "/w/api" }],
      ["d", { folder: "/w/web" }],
    ]);
    expect([...ownWorktrees([["a", "b", "c"], ["d"]], folders)]).toEqual(["b"]);
  });

  it("says where it stands", () => {
    expect(progressLine({ done: 3, doing: 3, review: 0, ready: 1, blocked: 1, waiting: 0, total: 8, next: ["ACM-16"] })).toBe("3 of 8 done · 3 running · next ACM-16 when a slot frees");
    expect(progressLine({ done: 0, doing: 0, review: 0, ready: 0, blocked: 0, waiting: 2, total: 2, next: [] })).toBe("0 of 2 done");
  });

  it("says a full plan holds all it may run, and by which tickets, so it never looks stuck", () => {
    const p = { done: 0, doing: 2, review: 0, ready: 1, blocked: 0, waiting: 0, total: 3, next: ["ACM-3"], holding: ["ACM-1", "ACM-2"] };
    expect(full(p, 2)).toBe("holds 2 of 2 sessions: ACM-1, ACM-2");
    expect(progressLine(p, 2)).toBe("0 of 3 done · 2 running · holds 2 of 2 sessions: ACM-1, ACM-2: the next starts when one is closed or its ticket moves on");
    expect(full(p, 3)).toBeNull();
    expect(progressLine(p, 3)).toBe("0 of 3 done · 2 running · next ACM-3 when a slot frees");
    expect(full(p, null)).toBeNull();
    expect(full({ ...p, holding: undefined }, 2)).toBeNull();
  });

  it("reads a ticket's session as holding its slot until that session is closed", () => {
    const t = { id: "t1", key: "ACM-1", state: "doing", assignee: { kind: "session", id: "devbox/s1", name: "s1" }, starting: false } as unknown as BossPlanTicket;
    expect(ruled(t).session).toBe("devbox/s1");
    expect(ruled({ ...t, sessionClosed: true }).session).toBeNull();
    expect(ruled({ ...t, assignee: { kind: "agent", id: "scout", name: "Scout" } }).session).toBeNull();
  });

  it("waits on the person for the first revision and for each change of scope", () => {
    const p = { state: "proposed" as const, paused: null, revision: 1, approvedRevision: null };
    expect(awaiting(p)).toBe(true);
    expect(standing(p)).toEqual({ text: "Draft — review", look: "blocked" });
    const running = { ...p, state: "running" as const, approvedRevision: 1 };
    expect(awaiting(running)).toBe(false);
    expect(standing(running).text).toBe("Running");
    expect(standing({ ...running, revision: 2 })).toEqual({ text: "A change waits for you", look: "blocked" });
    expect(awaiting({ ...running, state: "dropped", revision: 2 })).toBe(false);
  });

  it("reads what a plan runs as changed when it starts, stops or a revision of it applies, and not otherwise", () => {
    const running = { state: "running" as const, approvedRevision: 2, paused: null };
    expect(runsOtherwise(undefined, running)).toBe(true);
    expect(runsOtherwise(running, { ...running })).toBe(false);
    expect(runsOtherwise(running, { ...running, approvedRevision: 3 })).toBe(true);
    expect(runsOtherwise(running, { ...running, state: "paused", paused: "person" })).toBe(true);
    expect(runsOtherwise({ ...running, state: "paused", paused: "person" }, running)).toBe(true);
  });

  it("says a plan-limit pause as a sentence until when, and every other with its reason after a colon", () => {
    const limit = { paused: "plan_limit", pausedWhy: "by plan limit until 09:00: your weekly ChatGPT plan is at 88%, over your 80% limit" } as const;
    expect(pausedLabel(limit)).toBe("Paused by plan limit until 09:00");
    expect(pausedLabel(limit, "paused")).toBe("paused by plan limit until 09:00");
    expect(pausedLabel(limit, "Paused", true)).toBe("Paused by plan limit until 09:00: your weekly ChatGPT plan is at 88%, over your 80% limit");
    expect(pausedLabel({ paused: "plan_limit", pausedWhy: null })).toBe("Paused by plan limit");
    expect(pausedLabel({ paused: "person", pausedWhy: null })).toBe("Paused: you paused it");
    const failing = { paused: "start_failing", pausedWhy: "DES-1 couldn't start 5 times: /gone is not a folder" } as const;
    expect(pausedLabel(failing)).toBe("Paused: DES-1 couldn't start 5 times: /gone is not a folder");
    expect(pausedLabel({ pausedWhy: "budget" }, "paused")).toBe("paused: budget");
  });

  it("shows the newest card posted for a plan whole", () => {
    expect(liveCard([1, 3], 3)).toBe(true);
    expect(liveCard([1, 3], 1)).toBe(false);
    expect(liveCard([], 1)).toBe(true);
  });
});

describe("an edit", () => {
  const planned = (id: string, needs: string[] = []): PlannedTicket => ({ id, title: id, body: "", engine: "claude", folder: "/w", view: null, needs });
  it("writes a revision's tickets with their needs by place", () => {
    expect(draftOf([planned("a"), planned("b", ["a"]), planned("c", ["a", "b", "gone"])]).map((d) => d.needs)).toEqual([[], [0], [0, 1]]);
  });
  it("takes a ticket out, and what needed it no longer does", () => {
    const d = draftOf([planned("a"), planned("b", ["a"]), planned("c", ["b"])]);
    expect(withoutTicket(d, 0).map((x) => [x.id, x.needs])).toEqual([
      ["b", []],
      ["c", [0]],
    ]);
  });
  it("offers as needs only the tickets that don't need it", () => {
    const d = draftOf([planned("a"), planned("b", ["a"]), planned("c", ["b"]), planned("d")]);
    expect(needChoices(d, 0)).toEqual([3]);
    expect(needChoices(d, 2)).toEqual([0, 1, 3]);
  });
});

describe("what a change of scope changes", () => {
  const planned = (id: string, needs: string[] = [], over: Partial<PlannedTicket> = {}): PlannedTicket => ({ id, title: id, body: "", engine: "claude", folder: "/w", view: null, needs, ...over });
  const snap = (tickets: PlannedTicket[], parallel?: number) => ({ goal: "Refunds", tickets, ...(parallel ? { parallel } : {}) });
  it("says a need gained or dropped, the order, the view and the limit", () => {
    const before = snap([planned("a"), planned("b", ["a"]), planned("c")]);
    const after = snap([planned("c"), planned("a", [], { view: "terminal" }), planned("b", ["c"]), planned("d", ["a"])], 6);
    const c = changesBetween(before, after);
    expect(c.order).toEqual({ from: ["a", "b", "c"], to: ["c", "a", "b"] });
    expect(c.parallel).toEqual({ from: null, to: 6 });
    expect(c.added.map((t) => [t.id, t.needs])).toEqual([["d", ["a"]]]);
    expect(c.changed.map((x) => [x.ticket.id, x.needs, x.view])).toEqual([
      ["a", undefined, { from: null, to: "terminal" }],
      ["b", { added: ["c"], dropped: ["a"] }, undefined],
    ]);
  });
  it("says a folder left for Desk to find as none, and a folder changed only in its spaces as no change", () => {
    expect(folderShown("  ")).toBeNull();
    expect(folderShown(" /x ")).toBe("/x");
    expect(folderShown("/Users/sam/code/acme")).toBe("~/code/acme");
    const c = changesBetween(snap([planned("a")]), snap([planned("a", [], { folder: " /w " })]));
    expect(c.changed.find((x) => x.ticket.id === "a")?.folder).toBeUndefined();
  });
  it("says a budget raised or taken off", () => {
    const cap = (amount: number) => ({ amount, unit: "usd" as const, period: "total" as const, warnAt: 0.8, onExceed: "pause" as const });
    const s = snap([planned("a")]);
    expect(changesBetween({ ...s, budget: cap(25) }, { ...s, budget: cap(40) }).budget).toEqual({ from: cap(25), to: cap(40) });
    expect(changesBetween({ ...s, budget: cap(25) }, s).budget).toEqual({ from: cap(25), to: null });
    expect(changesBetween({ ...s, budget: null }, s).budget).toBeUndefined();
  });

  it("is nothing for the same revision", () => {
    const s = snap([planned("a"), planned("b", ["a"])]);
    expect(changesBetween(s, s)).toEqual({ added: [], removed: [], changed: [] });
  });
});

// The hub writes a plan card's own header in these words (crates/hub/src/
// desk_crew/plan.rs, as of hub.ref): Desk leaves that text out beside the
// card, and keeps anything else. A change of wording there fails here.
describe("the plan card's header, as the hub writes it", async () => {
  // Read as a file: Vite serves nothing as text from outside Desk's folder.
  // (The module is named at run time: Desk's types leave out Node's.)
  const fs = (await import(["node", "fs"].join(":"))) as { existsSync(p: string): boolean; readFileSync(p: string, e: string): string };
  const desk = decodeURIComponent(import.meta.url.replace(/^file:\/\//, "")).replace(/\/src\/crew\/[^/]*$/, "");
  const at = `${desk}/../workforce-public-desk/crates/hub/src/desk_crew/plan.rs`;
  const source = fs.existsSync(at) ? fs.readFileSync(at, "utf8") : undefined;
  it.skipIf(source === undefined)("is the wording Desk reads as the card's own (skipped without the hub checked out)", () => {
    for (const said of ['"{} drafted a plan for you to review: {}\\n\\n{}"', '"{name} changed the plan: {}"', '"{name} proposes a change to the plan: {}"', '"{name} moved the plan to {board}:\\n\\n{}"']) expect(source).toContain(said);
    expect(isCardText("Sarah drafted a plan for you to review: Refunds\n\n1. ACM-20 Refunds endpoint")).toBe(true);
    expect(isCardText("Sarah moved the plan to Vellev:\n\n1. VEL-1 Profile recall")).toBe(true);
    // An older hub's words, in messages it posted.
    expect(isCardText("Sarah proposes a plan: Refunds\n\n1. ACM-20 Refunds endpoint")).toBe(true);
    expect(isCardText("Sarah moved the plan forward a day, as you asked.")).toBe(false);
    expect(isCardText("Sarah changed the plan: Moved “A” after “B”")).toBe(true);
    expect(isCardText("Sarah proposes a change to the plan: Added “C”")).toBe(true);
  });
});

describe("where a plan's tickets stand, in its board's Plans panel", () => {
  const states = (tickets: readonly PlanTicket[]) => new Map(tickets.map((t) => [t.id, t.state]));
  const rule = (id: string, over: Partial<PlanTicket> = {}): PlanTicket => ({ id, key: id.toUpperCase(), state: "todo", rank: 0, needs: [], ...over });

  it("stands each ticket as its progress counts it", () => {
    const all = [
      rule("a", { state: "done" }),
      rule("b", { state: "review" }),
      rule("c", { state: "doing" }),
      rule("d", { assigned: true }),
      rule("e", { starting: true }),
      rule("f", { heldBack: "its session ended as it started" }),
      rule("g", { state: "dropped" }),
      rule("h", { needs: ["g"] }),
      rule("i", { needs: ["a"] }),
      rule("j", { needs: ["c"] }),
      rule("k", { state: "backlog" }),
    ];
    expect(all.map((t) => standOf(t, states(all)))).toEqual(["done", "review", "doing", "doing", "doing", "blocked", null, "blocked", "ready", "waiting", "waiting"]);
  });

  const plan = (n: number, title: string, over: Partial<BossPlanTicket> = {}) => ticket(n, title, { state: "todo", ...over });

  it("groups them into Doing, Ready, Waiting and Done in the order the plan runs them, saying what each waits on, a dropped one in Done", () => {
    const groups = planGroups([
      plan(5, "Test", { needs: ["t3", "t4"] }),
      plan(1, "Store", { state: "done" }),
      plan(2, "Endpoint", { state: "review", assignee: { kind: "session", id: "s2", name: "ACM-2" } }),
      plan(3, "Page", { needs: ["t1"] }),
      plan(4, "Admin", { starting: true }),
      plan(6, "Docs", { heldBack: "its session ended as it started" }),
      plan(7, "Old", { state: "dropped" }),
      plan(8, "After old", { needs: ["t7"] }),
      plan(9, "Later", { state: "backlog" }),
      plan(10, "Switch on", { held: "Desk's breaker is open" }),
      plan(11, "Outside", { needs: ["elsewhere"] }),
    ]);
    const shown = groups.map((g) => [g.id, g.rows.map((r) => [r.ticket.key, r.why])]);
    expect(shown).toEqual([
      [
        "doing",
        [
          ["ACM-2", "in review"],
          ["ACM-4", "starting"],
        ],
      ],
      [
        "ready",
        [
          ["ACM-10", "held: Desk's breaker is open"],
          ["ACM-3", null],
        ],
      ],
      [
        "waiting",
        [
          ["ACM-6", "needs you: its session ended as it started"],
          ["ACM-9", "in Backlog"],
          ["ACM-11", "after a ticket outside the plan"],
          ["ACM-8", "after ACM-7 (dropped)"],
          ["ACM-5", "after ACM-3, ACM-4"],
        ],
      ],
      [
        "done",
        [
          ["ACM-1", null],
          ["ACM-7", "dropped"],
        ],
      ],
    ]);
  });

  it("counts in its groups what its progress counts, and a dropped ticket in Done", () => {
    const hub = new PlanHub();
    hub.approve(1);
    hub.plan.tickets[3]!.state = "dropped";
    const groups = planGroups(hub.plan.tickets);
    const now = progress(hub.plan.tickets.map(ruled));
    expect(groups.map((g) => g.rows.length)).toEqual([now.doing + now.review, now.ready, now.waiting + now.blocked, now.done + 1]);
    expect(groups.find((g) => g.id === "done")!.rows.map((r) => [r.ticket.key, r.why])).toEqual([["ACM-23", "dropped"]]);
    expect(groups.find((g) => g.id === "waiting")!.rows.map((r) => r.why)).toEqual(["after ACM-20"]);
  });

  it("notes, after a plan's counts, what it needs or why it is stopped", () => {
    const hub = new PlanHub();
    const p = () => hub.summary();
    const idle = progress([]);
    expect(planNote(p(), idle)).toBe("Draft: waits for you to review it");
    hub.approve(1);
    expect(planNote(p(), idle)).toBeNull();
    expect(planNote(p(), { ...idle, next: ["ACM-1", "ACM-2", "ACM-3", "ACM-4"] })).toBe("Next ACM-1, ACM-2, ACM-3 when a slot frees");
    expect(planNote({ ...p(), limit: 2 }, { ...idle, holding: ["ACM-1", "ACM-2"], next: ["ACM-3"] })).toBe("Holds 2 of 2 sessions: ACM-1, ACM-2");
    expect(planNote({ ...p(), held: "Desk's breaker is open" }, idle)).toBe("New starts held: Desk's breaker is open");
    expect(planNote({ ...p(), state: "paused", paused: "person" }, idle)).toBe("Paused: you paused it");
    expect(planNote({ ...p(), revision: 2 }, idle)).toBe("A change waits for you");
    expect(planNote({ ...p(), state: "done" }, idle)).toBeNull();
  });
});
