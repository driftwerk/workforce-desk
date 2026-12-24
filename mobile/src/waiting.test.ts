import { describe, expect, it } from "vitest";
import { item, need } from "../dev/data";
import type { DecideRef, FloorView, Need } from "../../src/hub/types";
import { offersOf, phoneMayAllow, sameAsk, waitingOn } from "./waiting";

const floor = (...needs: FloorView["needs"]): FloorView => ({ needs }) as unknown as FloorView;

describe("what waits on the person", () => {
  it("is shown once, where it can be answered", () => {
    const needs = floor(
      need("batch", { answer: { kind: "decide", at: { kind: "batch", batch: "b1", requestIds: ["r"] } } }),
      need("plan", { answer: { kind: "decide", at: { kind: "plan", plan: "p1", revision: 2 } } }),
      need("session", { who: { kind: "session", id: "s1", name: "s1", engine: "claude" } }),
    );
    const items = [
      item("i1", { approval: { batch: "b1", card: "c", since: "" } }),
      item("i2", { plan: { id: "p1", revision: 2 } }),
      item("i3", { session: "s1" }),
      item("i4", { approval: { batch: "b2", card: "c", since: "" } }),
    ];
    expect(waitingOn("mac", { floor: needs, items }).map((w) => w.key).sort()).toEqual(["floor/batch", "floor/plan", "floor/session", "list/i4"]);
  });

  it("leaves out what was put off or settled", () =>
    expect(waitingOn("mac", { items: [item("a", { state: "snoozed" }), item("b", { state: "answered" })] })).toEqual([]));

  it("comes newest first, whatever zone each is written in", () => {
    const at = (since: string) => ({ since });
    const waiting = waitingOn("mac", { floor: floor(need("new", at("2026-12-24T10:00:00Z"))), items: [item("old", at("2026-12-24T10:30:00+01:00"))] });
    expect(waiting.map((w) => w.key)).toEqual(["floor/new", "list/old"]);
  });
});

describe("answering", () => {
  const asks = (at: DecideRef, over: Partial<Need> = {}): Need => need("n", { answer: { kind: "decide", at }, ...over });
  const labels = (n: Need) => offersOf(n).map((o) => o.label);
  const plan: DecideRef = { kind: "plan", plan: "p", revision: 2 };

  it("may allow from a phone only what a computer can let it", () => {
    const kinds: DecideRef["kind"][] = ["session", "routed", "batch", "codex", "prompt", "config", "breaker", "plan", "hand", "other"];
    expect(kinds.filter((kind) => phoneMayAllow(need("n"), { kind } as DecideRef))).toEqual(["session", "routed", "batch", "codex"]);
  });

  it("offers of Codex’s answers only those for this once", () =>
    expect(labels(asks({ kind: "codex", sessionId: "s", approvalId: "a", choices: ["allow", "allow_for_session", "cancel"] }))).toEqual([
      "Deny and stop",
      "Allow once",
    ]));

  it("never offers to allow a question, which that wouldn’t answer", () =>
    expect(labels(asks({ kind: "session", sessionId: "s", approvalId: "a" }, { kind: "question", options: ["Yes", "No"] }))).toEqual(["Don’t answer"]));

  it("never offers to allow what the computer says takes Face ID", () =>
    expect(labels(asks({ kind: "session", sessionId: "s", approvalId: "a" }, { needsFaceId: true }))).toEqual(["Don’t allow"]));

  it("says how many a batch is", () => {
    expect(labels(asks({ kind: "batch", batch: "b", requestIds: ["1", "2", "3"] }))).toEqual(["Deny all", "Approve all 3"]);
    expect(labels(asks({ kind: "batch", batch: "b", requestIds: ["1"] }))).toEqual(["Don’t allow", "Allow once"]);
  });

  it("turns down a change to a plan, and never a new one, which that would leave waiting", () => {
    expect(labels(asks(plan, { ask: "Plan change: two more tickets" }))).toEqual(["Turn down the change"]);
    expect(labels(asks(plan, { ask: "Two more tickets", plan: "change" }))).toEqual(["Turn down the change"]);
    for (const kind of ["new", "paused"] as const) expect(labels(asks(plan, { ask: "Plan change: its own name", plan: kind }))).toEqual([]);
    expect(labels(asks(plan, { ask: "Approve Desk's plan: Faster search" }))).toEqual([]);
    expect(labels(asks(plan, { ask: "Desk's plan is paused: a ticket keeps failing to start" }))).toEqual([]);
  });

  it("offers nothing for what this app doesn’t know", () => expect(labels(asks({ kind: "other" }))).toEqual([]));

  it("tells an ask from the one that took its place", () => {
    const [was, more] = [["1"], ["1", "2"]].map((requestIds) => waitingOn("mac", { floor: floor(asks({ kind: "batch", batch: "b", requestIds })) })[0]!);
    expect(sameAsk(was!, structuredClone(was!))).toBe(true);
    expect(sameAsk(was!, more!)).toBe(false);
  });
});
