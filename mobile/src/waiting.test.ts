import { describe, expect, it } from "vitest";
import { item, need, request } from "../dev/data";
import type { DecideRef, FloorView, Need } from "../../src/hub/types";
import { answerTo, fieldsOf, nowAt, offersOf, phoneMayAllow, sameAsk, waitingOn, wordsOf } from "./waiting";

const floor = (...needs: FloorView["needs"]): FloorView => ({ needs }) as unknown as FloorView;

describe("its own words", () => {
  const said = (ask: string, values: string[]) => wordsOf(waitingOn("mac", { floor: floor(need("n", { ask, answer: { kind: "decide", at: { kind: "session", sessionId: "s", approvalId: "p" } } })) })[0]!, values);

  it("are left out only where a value on the screen has them", () => {
    expect(said("Run git push origin main?", ["git push origin main"])).toBeNull();
    expect(said("Run `git push origin main`?", ["git  push\norigin main"])).toBeNull();
    expect(said("Run gh pr merge 12 --match-head-commit 4fbe…?", ["gh pr merge 12 --match-head-commit 4fbea12c"])).toBeNull();
    expect(said("Run git push origin main?", [])).toBe("Run git push origin main?");
    expect(said("Run git push origin main?", ["https://example.com"])).toBe("Run git push origin main?");
    expect(said("Read [the plan](https://example.com/plan)", ["ls"])).toBe("Read [the plan](https://example.com/plan)");
  });
});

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
      item("i3", { session: "s1", kind: "approval" }),
      item("i5", { session: "s1" }),
      item("i4", { approval: { batch: "b2", card: "c", since: "" } }),
    ];
    expect(waitingOn("mac", { floor: needs, items }).map((w) => w.key).sort()).toEqual(["floor/batch", "floor/plan", "floor/session", "list/i4", "list/i5"]);
  });

  it("shows a session's question by the list's item that answers it, with its choices, once", () => {
    const asks = floor(need("ask", { who: { kind: "session", id: "s1", name: "s1", engine: "claude" }, answer: { kind: "reply" } as Need["answer"] }));
    const given = item("i", { session: "s1", choices: [{ label: "Ship it", suggested: true }] });
    expect(waitingOn("mac", { floor: asks, items: [given] }).map((w) => w.key)).toEqual(["list/i"]);
    expect(waitingOn("mac", { floor: asks, items: [{ ...given, choices: [] }] }).map((w) => w.key)).toEqual(["floor/ask"]);
  });

  it("puts off a card's requests with the item that decides them, and lists them again once that is settled", () => {
    const needs = floor(need("batch", { answer: { kind: "decide", at: { kind: "batch", batch: "b1", requestIds: ["r"] } } }));
    const card = { approval: { batch: "b1", card: "c", since: "" } };
    expect(waitingOn("mac", { floor: needs, items: [item("i", { ...card, state: "snoozed" })] })).toEqual([]);
    expect(waitingOn("mac", { floor: needs, items: [item("i", { ...card, state: "dismissed" })] }).map((w) => w.key)).toEqual(["floor/batch"]);
  });

  it("never puts off what a session asks to allow for an item only about that session", () => {
    const needs = floor(need("session", { who: { kind: "session", id: "s1", name: "s1", engine: "claude" } }));
    expect(waitingOn("mac", { floor: needs, items: [item("i", { session: "s1", state: "snoozed" })] }).map((w) => w.key)).toEqual(["floor/session"]);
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
    expect(kinds.filter((kind) => phoneMayAllow(need("n", { request: request("ls") }), { kind } as DecideRef))).toEqual(["session", "routed", "batch", "codex"]);
  });

  it("offers of Codex’s answers only those for this once", () =>
    expect(labels(asks({ kind: "codex", sessionId: "s", approvalId: "a", choices: ["allow", "allow_for_session", "cancel"] }, { request: request("ls") }))).toEqual([
      "Deny and stop",
      "Allow once",
    ]));

  it("never offers to allow a question, which that wouldn’t answer", () =>
    expect(labels(asks({ kind: "session", sessionId: "s", approvalId: "a" }, { kind: "question", options: ["Yes", "No"] }))).toEqual(["Don’t answer"]));

  it("turns down an approval that offers options as one, and leaves allowing it to them", () =>
    expect(labels(asks({ kind: "session", sessionId: "s", approvalId: "a" }, { options: ["Allow", "Cancel"], request: request("ls") }))).toEqual(["Don’t allow"]));

  it("never offers to allow what the computer says takes Face ID", () =>
    expect(labels(asks({ kind: "session", sessionId: "s", approvalId: "a" }, { request: request("ls"), needsFaceId: true }))).toEqual(["Don’t allow"]));

  const run: DecideRef = { kind: "session", sessionId: "s", approvalId: "a" };

  it("never offers to allow a session’s request that isn’t known to be shown whole", () => {
    expect(labels(asks(run))).toEqual(["Don’t allow"]);
    expect(labels(asks(run, { request: request("ls", { whole: false }) }))).toEqual(["Don’t allow"]);
    expect(labels(asks(run, { request: request("ls") }))).toEqual(["Don’t allow", "Allow once"]);
  });

  it("says which request it allows, and turns down whatever is asked", () => {
    const shown = asks(run, { request: request("ls", { revision: "r1" }) });
    expect(answerTo(shown, run, "allow")).toEqual({ ...run, revision: "r1" });
    expect(answerTo(shown, run, "deny")).toEqual(run);
  });

  it("shows what a request is about first, and all of it", () => {
    const fields = ["old_string", "file_path", "new_string"].map((name) => ({ name, value: "" }));
    expect(fieldsOf(request("", { fields })).map((f) => f.name)).toEqual(["file_path", "old_string", "new_string"]);
  });

  it("goes on about what is left once part of a batch was answered elsewhere", () => {
    const batch = asks({ kind: "batch", batch: "b", requestIds: ["1", "2"] });
    const [left, other] = ["2", "3"].map((requestId) => need(requestId, { answer: { kind: "decide", at: { kind: "routed", requestId } } }));
    const [was] = waitingOn("mac", { floor: floor(batch) });
    const now = waitingOn("mac", { floor: floor(other!, left!) });
    expect(nowAt(was!.key, was, now)?.key).toBe("floor/2");
    expect(nowAt(was!.key, undefined, now)).toBeUndefined();
    expect(nowAt(was!.key, was, waitingOn("mac", { floor: floor(other!) }))).toBeUndefined();
  });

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
