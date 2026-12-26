import { describe, expect, it } from "vitest";
import type { FloorNeed } from "../floor/merge";
import type { Need } from "./api";
import { canSetAside, canSnooze, DAY_MS, entriesOf, groupsOf, titleOf } from "./page";
import type { Shown } from "./list";

const NOW = Date.parse("2026-12-22T09:00:00Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();

const item = (id: string, over: Partial<Need> = {}): Need =>
  ({ id, kind: "decision", state: "open", blocking: false, title: id, choices: [], forYou: false, undo: false, since: ago(60_000), ...over }) as Need;

const listed = (id: string, over: Partial<Need> = {}, shown: Partial<Shown> = {}): Shown => {
  const i = item(id, over);
  return { key: `list:dw/${id}`, hubId: "dw", need: null, item: i, blocking: i.blocking, snoozed: i.state === "snoozed", since: i.since, ...shown };
};

const floor = (id: string, over: Partial<FloorNeed> = {}): Shown => {
  const need = { id, key: `dw/${id}`, hubId: "dw", kind: "question", ask: id, since: ago(60_000), answer: { kind: "reply" }, ...over } as FloorNeed;
  return { key: need.key, hubId: "dw", need, item: null, blocking: true, snoozed: false, since: need.since };
};

const ids = (rows: readonly Shown[]) => rows.map((s) => s.key);

describe("the page's groups", () => {
  it("groups the last day's by kind, the group with what is most urgent first, held-up work then newest first in each", () => {
    const rows = [
      listed("old-email", { kind: "email", since: ago(3 * 60_000) }),
      listed("new-email", { kind: "message", since: ago(60_000) }),
      listed("decision", { since: ago(5 * 60_000) }),
      floor("asked", { since: ago(10 * 60_000) }),
      floor("allow", { kind: "approval", since: ago(20 * 60_000) }),
    ];
    const groups = groupsOf(rows, NOW);
    expect(groups.map((g) => [g.label, ids(g.rows)])).toEqual([
      ["Questions and decisions", ["dw/asked", "list:dw/decision"]],
      ["Approvals", ["dw/allow"]],
      ["Messages and invitations", ["list:dw/new-email", "list:dw/old-email"]],
    ]);
  });

  it("folds what is older than a day, held-up work too, and what is snoozed, newest first; empty groups are left out", () => {
    const rows = [
      floor("week", { since: ago(7 * DAY_MS) }),
      floor("two", { since: ago(2 * DAY_MS) }),
      listed("snoozed", { state: "snoozed" }),
      listed("fresh"),
    ];
    const groups = groupsOf(rows, NOW);
    expect(groups.map((g) => [g.id, g.folded, ids(g.rows)])).toEqual([
      ["kind:questions", false, ["list:dw/fresh"]],
      ["older", true, ["dw/two", "dw/week"]],
      ["snoozed", true, ["list:dw/snoozed"]],
    ]);
    expect(groupsOf([], NOW)).toEqual([]);
  });

  it("lists each group's head, and its rows while it is open, as opened or folded here", () => {
    const groups = groupsOf([listed("fresh"), floor("old", { since: ago(2 * DAY_MS) })], NOW);
    const shape = (open: Parameters<typeof entriesOf>[1]) => entriesOf(groups, open).map((e) => (e.kind === "head" ? `${e.group.id}:${e.open}` : e.shown.key));
    expect(shape({})).toEqual(["kind:questions:true", "list:dw/fresh", "older:false"]);
    expect(shape({ "kind:questions": false, older: true })).toEqual(["kind:questions:false", "older:true", "dw/old"]);
  });

  it("titles a row in one plain line, an approval to run a command by what it does", () => {
    expect(titleOf(listed("a", { title: "**Merge** `#341`?" }))).toBe("Merge #341?");
    expect(titleOf(floor("p", { kind: "approval", ask: "Run gh pr merge 362 --squash", answer: { kind: "decide", at: { kind: "session", sessionId: "s", approvalId: "p" } } }))).toBe(
      "Approve merging #362",
    );
    expect(titleOf(floor("r", { kind: "approval", ask: "Run npm test", answer: { kind: "decide", at: { kind: "routed", requestId: "r" } } }))).toBe("Approve running npm test");
  });
});

describe("what many rows take at once", () => {
  it("sets aside only what needn't be decided", () => {
    expect(canSetAside(listed("a"))).toBe(true);
    expect(canSetAside(floor("q"))).toBe(true);
    expect(canSetAside(floor("p", { kind: "approval", answer: { kind: "decide", at: { kind: "session", sessionId: "s", approvalId: "p" } } }))).toBe(false);
    expect(canSetAside(floor("t", { kind: "approval", answer: { kind: "terminal" } }))).toBe(false);
    expect(canSetAside(floor("o", { answer: { kind: "terminal" }, options: ["Yes", "No"] }))).toBe(true);
    expect(canSetAside({ ...listed("w"), standsFor: floor("w", { answer: { kind: "terminal" } }).need! })).toBe(true);
    expect(canSetAside({ ...listed("w"), standsFor: floor("w", { kind: "approval", answer: { kind: "terminal" } }).need! })).toBe(false);
    expect(canSetAside(listed("c", { approval: { batch: "b", card: "c", since: "" } }))).toBe(false);
    expect(canSetAside(listed("d", { plan: { id: "p", revision: 1 } }))).toBe(false);
    expect(canSetAside(listed("e", { talk: { id: "t" } }))).toBe(false);
    expect(canSetAside(listed("f", { draft: { id: "d" } }))).toBe(false);
  });

  it("snoozes only the list's open items", () => {
    expect(canSnooze(listed("a"))).toBe(true);
    expect(canSnooze(listed("b", { state: "snoozed" }))).toBe(false);
    expect(canSnooze(floor("q"))).toBe(false);
  });
});
