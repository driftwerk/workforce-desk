import { describe, expect, it } from "vitest";
import { item, need } from "../dev/data";
import type { DecideRef, FloorView } from "../../src/hub/types";
import { choicesOf, phoneMayAllow, waitingOn } from "./waiting";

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
    expect(waitingOn("mac", needs, items).map((w) => w.key).sort()).toEqual(["floor/batch", "floor/plan", "floor/session", "list/i4"]);
  });

  it("leaves out what was put off or settled", () =>
    expect(waitingOn("mac", undefined, [item("a", { state: "snoozed" }), item("b", { state: "answered" })])).toEqual([]));

  it("comes oldest first", () => {
    const at = (since: string) => ({ since });
    const waiting = waitingOn("mac", floor(need("new", at("2026-12-24T10:00:00Z"))), [item("old", at("2026-12-24T09:00:00Z"))]);
    expect(waiting.map((w) => w.key)).toEqual(["list/old", "floor/new"]);
  });
});

describe("answering", () => {
  const kinds: DecideRef["kind"][] = ["session", "routed", "batch", "codex", "prompt", "config", "breaker", "plan", "hand", "other"];

  it("may allow from a phone only what a computer can let it", () =>
    expect(kinds.filter((kind) => phoneMayAllow({ kind } as DecideRef))).toEqual(["session", "routed", "batch", "codex"]));

  it("offers what Codex does, and nothing for what this app doesn’t know", () => {
    expect(choicesOf({ kind: "codex", sessionId: "s", approvalId: "a", choices: ["allow", "allow_for_session", "cancel"] }).map((c) => c.choice)).toEqual([
      "allow",
      "allow_for_session",
      "cancel",
    ]);
    expect(choicesOf({ kind: "other" })).toEqual([]);
    expect(choicesOf({ kind: "breaker", subject: "x" }).map((c) => c.label)).toEqual(["Allow", "Keep paused"]);
  });
});
