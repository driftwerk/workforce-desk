import { describe, expect, it } from "vitest";
import { dayClock } from "../floor/time";
import { whyWaiting } from "./Waiting";
import { DESK, lined, msg, S1 } from "./testing";

describe("why a message waits", () => {
  it("tells a dialog on its screen from a question its turn ended on", () => {
    const session = lined({ name: "acme-web" });
    const at = new Date().toISOString();
    const waiting = (waiting: "dialog" | "asking") =>
      whyWaiting(msg({ from: DESK, to: S1, kind: "tell", asked: null, delivery: "queued", deliveredAt: null, at, waiting }), session, Date.parse(at));
    expect(waiting("dialog")).toBe("acme-web waits on a dialog in its terminal: this goes in after it is answered and its turn ends.");
    expect(waiting("asking")).toBe("acme-web's turn ended asking you something: this goes in once you've answered it.");
  });

  it("says a message waits behind one on its way in, or as the answer its call waits on", () => {
    const session = lined({ name: "acme-web" });
    const at = new Date().toISOString();
    const waiting = (waiting: "behind" | "awaited") =>
      whyWaiting(msg({ from: DESK, to: S1, kind: "tell", asked: null, delivery: "queued", deliveredAt: null, at, waiting }), session, Date.parse(at));
    expect(waiting("behind")).toBe(
      "An earlier message is on its way into acme-web and hasn't been said to be there yet: this goes in after it, in the order they were sent.",
    );
    expect(waiting("awaited")).toBe("acme-web's call waits on this answer: it takes it as the call's result.");
  });

  it("tells the person's typing, which holds briefly, from their draft, which holds until they send or clear it", () => {
    const session = lined({ name: "acme-web" });
    const at = new Date().toISOString();
    const waiting = (waiting: "typing" | "draft") =>
      whyWaiting(msg({ from: DESK, to: S1, kind: "tell", asked: null, delivery: "queued", deliveredAt: null, at, waiting }), session, Date.parse(at));
    expect(waiting("typing")).toBe("You're typing in its terminal: this goes in a minute or two after you stop typing.");
    expect(waiting("draft")).toBe("Your draft is waiting in its prompt: this goes in once you send or clear it.");
  });

  it("says its login has run out for its model, what still goes in, and until when it is held", () => {
    const at = "2026-11-05T10:00:00Z";
    const now = Date.parse("2026-11-05T12:00:00Z");
    const until = "2026-11-06T16:00:00Z";
    const why = (modelHeld?: { model: string; until: string | null }) =>
      whyWaiting(msg({ from: DESK, to: S1, kind: "tell", asked: null, delivery: "queued", deliveredAt: null, at, waiting: "held_model" }), lined({ name: "acme-web", modelHeld }), now);
    const reason =
      "acme-web's login has run out for the model it uses, or may be using. A turn there may be charged. This goes in when that ends. Your own messages still go in now, and may be charged.";
    expect(why().startsWith(`${reason} It has waited `)).toBe(true);
    expect(why()).not.toContain("It is held");
    expect(why({ model: "fable", until }).endsWith(` It is held for Fable until ${dayClock(until, now)}.`)).toBe(true);
    expect(why({ model: "opus", until: null }).endsWith(" It is held for Opus. No end was given.")).toBe(true);
  });
});
