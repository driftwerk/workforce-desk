import { describe, expect, it } from "vitest";
import { askedText, deliveryText, editable, headOf, lineOf, merged, onThread, steerOf, turnText, waitsOnYou, withWheel } from "./rows";
import { DESK, lined, msg, S1, S2, YOU } from "./testing";

const NOW = new Date("2026-11-03T12:00:00Z").getTime();

describe("a line's rows", () => {
  it("say who wrote to whom, from the session's side", () => {
    expect(headOf(msg(), "s1")).toBe("It asks Sarah");
    expect(headOf(msg({ from: DESK, to: S1, kind: "answer" }), "s1")).toBe("Sarah answers");
    expect(headOf(msg({ from: YOU, to: S1, kind: "tell" }), "s1")).toBe("You say");
    expect(headOf(msg({ from: S2, to: S1, kind: "tell" }), "s1")).toBe("acme-api says");
    expect(headOf(msg({ to: YOU }), "s1")).toBe("It asks you");
  });

  it("say which of its boss's turns wrote a boss's message, and what a call of its own spent", () => {
    const from = (turn: NonNullable<typeof DESK.turn> | null) => turnText(msg({ from: { ...DESK, turn }, to: S1, kind: "answer" }));
    expect(from({ kind: "main" })).toBe("in your conversation with it");
    expect(from({ kind: "channel", title: "Release 4.2" })).toBe("in its channel “Release 4.2”");
    expect(from({ kind: "thread" })).toBe("in a thread of your conversation with it");
    expect(from({ kind: "classic" })).toBe("in one of its own turns");
    expect(from({ kind: "call", spent: { model: "fable", tokens_in: 1200, tokens_out: 40 } })).toBe(
      "in a call of its own (fable: 1200 tokens in, 40 out)",
    );
    expect(from({ kind: "call" })).toBe("in a call of its own");
    expect(from({ kind: "elsewhere" })).toBe("on the hub it runs on");
    expect(from(null)).toBe("by Desk's own rules");
    expect(from({ kind: "dream" } as unknown as NonNullable<typeof DESK.turn>)).toBe("in a turn this Desk can't name");
    expect(turnText(msg({ from: S2, to: S1, kind: "tell" }))).toBeNull();
    expect(turnText(msg({ from: YOU, to: S1, kind: "tell" }))).toBeNull();
  });

  it("say why a message hasn't gone in, and when it did", () => {
    const to = (m: Parameters<typeof msg>[0]) => deliveryText(msg({ from: YOU, to: S1, kind: "tell", ...m }), NOW);
    expect(to({ delivery: "queued", waiting: "working" })).toBe("Waiting for it to finish its turn");
    expect(to({ delivery: "queued", waiting: "typing" })).toBe("Waiting: you're typing in its terminal");
    expect(to({ delivery: "queued", waiting: "draft" })).toBe("Waiting: your draft is in its prompt");
    expect(to({ delivery: "queued", waiting: "paused" })).toBe("Waiting: Desk's breaker paused it");
    expect(to({ delivery: "queued", waiting: "asking" })).toBe("Waiting: its turn ended asking you something");
    expect(to({ delivery: "queued", waiting: "dialog" })).toBe("Waiting: a dialog in its terminal");
    expect(to({ delivery: "held" })).toBe("Held: it gets this when it runs again");
    expect(to({ delivery: "handed" })).toBe("On its way");
    expect(to({ delivery: "delivered" })).toMatch(/^Delivered /);
    expect(deliveryText(msg(), NOW)).toBeNull();
    expect(to({ asked: null, delivery: "queued", waiting: "held_model", deliveredAt: null })).toBe("Waiting: its login has run out for its model");
  });

  it("hold only the boss's tells for the wheel, over a running turn too, and never over a reason the hub ranks first", () => {
    const tell = (id: string, more: Parameters<typeof msg>[0] = {}) =>
      msg({ id, from: DESK, to: S1, kind: "tell", asked: null, delivery: "queued", deliveredAt: null, ...more });
    const list = [
      tell("plain"),
      tell("asking", { waiting: "asking" }),
      tell("paused", { waiting: "paused" }),
      tell("typing", { waiting: "typing" }),
      tell("stopped", { waiting: "stopped" }),
      tell("working", { waiting: "working" }),
      msg({ id: "ask", from: DESK, to: S1, kind: "ask", delivery: "queued", deliveredAt: null }),
      msg({ id: "answer", from: DESK, to: S1, kind: "answer", asked: null, inReplyTo: "q1", delivery: "queued", deliveredAt: null }),
      msg({ id: "turnAnswer", from: DESK, to: S1, kind: "answer", asked: null, inReplyTo: null, delivery: "queued", deliveredAt: null }),
      tell("dialog", { waiting: "dialog" }),
      tell("yours", { from: YOU }),
      tell("sent", { delivery: "delivered" }),
      tell("other", { to: S2 }),
    ];
    const waits = (l: typeof list) => Object.fromEntries(l.map((m) => [m.id, m.waiting]));
    const driven = withWheel(list, "s1", true);
    expect(waits(driven)).toEqual({
      plain: "person_driving",
      asking: "person_driving",
      paused: "paused",
      typing: "typing",
      stopped: "stopped",
      working: "person_driving",
      ask: undefined,
      answer: undefined,
      turnAnswer: "person_driving",
      dialog: "dialog",
      yours: undefined,
      sent: undefined,
      other: undefined,
    });
    const back = withWheel(driven, "s1", false);
    expect(waits(back)).toEqual({ ...waits(list), plain: undefined, asking: undefined, working: undefined, turnAnswer: undefined });
    expect(withWheel(list, "s1", false)).toBe(list);
  });

  it("say what became of the boss's messages while it runs the session: held while you drive, withdrawn once it lets go, and its notes", () => {
    const boss = (m: Parameters<typeof msg>[0]) => deliveryText(msg({ from: DESK, to: S1, kind: "tell", asked: null, ...m }), NOW);
    expect(boss({ delivery: "queued", waiting: "person_driving" })).toBe("Waiting: you're driving");
    expect(boss({ delivery: "queued", waiting: "mode_ending" })).toBe("Waiting: Desk is putting it back in its own mode");
    expect(boss({ delivery: "queued", waiting: "restarting" })).toBe("Waiting: Desk is starting it again with its new permissions");
    expect(boss({ delivery: "withdrawn" })).toBe("Not delivered: withdrawn before it went in");
    expect(boss({ delivery: "unreceived" })).toBe("Not received: Desk couldn't show it reached the session");
    expect(boss({ delivery: "queued", waiting: "next_call" })).toBe("Sent now: it reads this with its next tool call");
    expect(boss({ delivery: "queued", waiting: "awaited" })).toBe("Waiting: its call takes this as its answer");
    expect(boss({ delivery: "queued", waiting: "behind" })).toBe("Waiting behind one on its way in");
    expect(boss({ delivery: "noted" })).toBe("A note here only: not typed in");
    // One a newer hub sends that this Desk doesn't know says nothing.
    expect(boss({ delivery: "later" as never })).toBeNull();
    expect(editable(msg({ from: YOU, to: S1, delivery: "withdrawn" }))).toBe(false);
  });

  it("say where a question stands and whether it waits on you", () => {
    expect(askedText(msg())).toBe("Waiting on Sarah");
    expect(waitsOnYou(msg())).toBe(false);
    expect(askedText(msg({ to: YOU }))).toBe("Waiting on you");
    expect(waitsOnYou(msg({ to: YOU }))).toBe(true);
    expect(waitsOnYou(msg({ asked: "escalated" }))).toBe(true);
    expect(askedText(msg({ asked: "answered" }))).toBe("Answered");
    expect(waitsOnYou(msg({ asked: "answered", to: YOU }))).toBe(false);
    expect(askedText(msg({ kind: "tell", asked: null }))).toBeNull();
  });

  it("let you change only your own messages, until they go", () => {
    expect(editable(msg({ from: YOU, to: S1, delivery: "queued" }))).toBe(true);
    expect(editable(msg({ from: YOU, to: S1, delivery: "held" }))).toBe(true);
    expect(editable(msg({ from: YOU, to: S1, delivery: "handed" }))).toBe(false);
    expect(editable(msg({ from: DESK, to: S1, delivery: "queued" }))).toBe(false);
  });

  it("say when a session has no line, and when Send now goes into its turn", () => {
    expect(lineOf(lined())).toEqual({ on: true });
    expect(lineOf(lined({ origin: "external" }))).toEqual({ on: false, why: "Not on Desk's line: it runs in another terminal." });
    const old = lined({ caps: { ...lined().caps!, line: "none", notes: ["Update Claude Code to 2.1.287 or later to message this session."] } });
    expect(lineOf(old)).toEqual({ on: false, why: "Update Claude Code to 2.1.287 or later to message this session." });
    expect(steerOf(lined())).toBeNull();
    expect(steerOf(lined({ state: "working" }))).toEqual({ label: "Send now" });
    expect(steerOf(lined({ state: "blocked" }))).toBeNull();
    expect(steerOf(lined({ state: "working", caps: { ...lined().caps!, steer: "none" } }))).toBeNull();
  });

  it("keep a thread in time order, a change in place, a removal gone", () => {
    const a = msg({ id: "a", at: "2026-11-03T10:00:00Z" });
    const b = msg({ id: "b", at: "2026-11-03T10:01:00Z" });
    expect(merged([b], a).map((m) => m.id)).toEqual(["a", "b"]);
    expect(merged([a, b], { ...a, asked: "answered" })[0]!.asked).toBe("answered");
    expect(merged([a, b], a, true).map((m) => m.id)).toEqual(["b"]);
    expect(onThread(msg({ from: S2, to: S1 }), "s1")).toBe(true);
    expect(onThread(msg({ from: S2, to: DESK }), "s1")).toBe(false);
  });
});
