import decodeQR from "qr/decode.js";
import { describe, expect, it } from "vitest";
import { HubError } from "../hub/client";
import { BUILTIN } from "../theme/builtin";
import { contrast, derive } from "../theme/tokens";
import { after, CODE_MS, type Heard, linkTrouble, over, refused, shown, type Step, type Why } from "./pairing";
import { squares } from "./PhoneCode";
import { clock, seenText } from "./words";

const NOW = Date.parse("2026-12-24T12:00:00Z");
const CODE = { relay: "https://relay.example", room: "r".repeat(43), key: "k".repeat(43), offer: "7b0c5d1e-3a52-4c86-9f0e-2d1b6a7c8e90", secret: "s".repeat(43), computer: "Sam’s computer 💻", later: 1 };

/** `text`'s squares drawn as a picture, `scale` pixels each. */
const picture = (text: string, scale: number) => {
  const { path, across } = squares(text);
  const width = across * scale;
  const data = new Uint8Array(width * width * 4).fill(255);
  for (const [, x, y] of path.matchAll(/M(\d+) (\d+)h1v1h-1z/g))
    for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) data.fill(0, ((Number(y) * scale + dy) * width + Number(x) * scale + dx) * 4, ((Number(y) * scale + dy) * width + Number(x) * scale + dx) * 4 + 3);
  return { width, height: width, data };
};

describe("the code", () => {
  it("reads back as the hub's whole answer, with what a newer hub adds", () => {
    const step = shown({ id: "o1", secondsLeft: 100, code: CODE }, NOW);
    if (step.at !== "code") throw new Error("a code is shown");
    expect(step.computer).toBe(CODE.computer);
    expect(JSON.parse(decodeQR(picture(step.code, 4)))).toEqual(CODE);
  });

  it("has a clear edge of four squares, and is dark on light in every theme", () => {
    const { path, across } = squares(JSON.stringify(CODE));
    const at = [...path.matchAll(/M(\d+) (\d+)/g)].flatMap((m) => [Number(m[1]), Number(m[2])]);
    expect([Math.min(...at), Math.max(...at)]).toEqual([4, across - 5]);
    for (const theme of BUILTIN) {
      const { colors } = derive(theme);
      expect(contrast(colors.text, colors.bg), theme.name).toBeGreaterThan(7);
    }
  });

  it("is shown for as long as the hub takes it, and two minutes at most", () => {
    const until = (secondsLeft: number) => (shown({ id: "o1", secondsLeft, code: {} }, NOW) as { until: number }).until;
    expect(until(110)).toBe(NOW + 110_000);
    expect(until(600)).toBe(NOW + CODE_MS);
  });
});

describe("how far a code has come", () => {
  const code: Step = { at: "code", id: "o1", code: "secret", until: NOW, computer: null };
  const spent: Step = { at: "spent", id: "o1" };
  const waiting: Step = { at: "waiting", id: "o1", name: "Pocket", words: ["amber", "kite", "river"] };
  const finishing: Step = { at: "finishing", id: "o1", name: "Pocket" };

  const declining: Step = { at: "declining", id: "o1", name: "Pocket", why: "declined" };
  const asks = (name: string, words: string): Heard => ({ state: "waiting", name, words });

  it.each<[string, Step, Heard, Step]>([
    ["stays while nobody scans it", code, { state: "ready" }, code],
    ["stays while the relay takes it", code, { state: "opening" }, code],
    ["asks once a phone does", code, { state: "waiting", name: "Pocket", words: "amber kite river" }, waiting],
    ["asks for a phone that scanned it at the last moment", spent, { state: "waiting", name: "Pocket", words: "amber kite river" }, waiting],
    ["finishes once allowed", waiting, { state: "allowed", name: "Pocket" }, finishing],
    ["isn't asked again by an answer from before the yes", finishing, { state: "waiting", name: "Pocket", words: "amber kite river" }, finishing],
    ["ends connected", finishing, { state: "paired", phone: "p1" }, { at: "paired", name: "Pocket", phone: "p1", unwanted: false }],
    ["runs out unused", spent, { state: "expired" }, over("expired")],
    ["runs out unanswered", waiting, { state: "expired" }, over("unanswered")],
    ["isn't known to the hub", code, { state: "gone" }, over("unknown")],
    ["isn't known to the hub after the yes", finishing, { state: "gone" }, over("unsure")],
    ["asks once about the same phone", waiting, asks("Pocket", "amber kite  river"), waiting],
    ["turns down a phone whose name changes", waiting, asks("Sam’s iPhone", "amber kite river"), { ...declining, why: "changed" }],
    ["turns down a phone whose words change", waiting, asks("Pocket", "amber kite lake"), { ...declining, why: "changed" }],
    ["turns down a phone with two words", code, asks("Pocket", "amber kite"), { ...declining, why: "wordless" }],
    ["turns down a phone with four words", code, asks("Pocket", "amber kite river lake"), { ...declining, why: "wordless" }],
    ["keeps turning down one that still waits", declining, asks("Pocket", "amber kite river"), declining],
    ["keeps turning down one that is allowed", declining, { state: "allowed", name: "Pocket" }, declining],
    ["is turned down once the hub says so", { ...declining, why: "changed" }, { state: "declined" }, over("changed")],
    ["is turned down when it ended anyway", declining, { state: "expired" }, over("declined")],
    ["was connected before it was turned down", declining, { state: "paired", phone: "p1" }, { at: "paired", name: "Pocket", phone: "p1", unwanted: true }],
    ["isn't said to be turned down when nobody knows", declining, { state: "gone" }, over("unsure")],
    ["ends with its relay though allowed", finishing, { state: "ended", reason: "relayChanged", error: "x" }, over("relay_changed")],
    ["is lost by its phone", finishing, { state: "lost" }, over("lost")],
    ["is turned down", waiting, { state: "declined" }, over("declined")],
    ["ends in the hub's words when it gives any", code, { state: "ended", reason: "later", error: "The phone let go." }, { at: "over", why: null, said: "The phone let go.", again: "New code" }],
    ["never waits on a state it doesn't know", code, { state: "later" } as unknown as Heard, over("unknown")],
    ["is no more once hidden", { at: "idle" }, { state: "waiting", name: "Pocket", words: "a b c" }, { at: "idle" }],
  ])("%s", (_, step, state, next) => expect(after(step, state)).toEqual(next));

  it.each<[Extract<Heard, { reason?: string }>["state"], string, Why, Why]>([
    ["ended", "anotherCode", "replaced", "replaced"],
    ["ended", "startedAgain", "started_again", "started_again"],
    ["ended", "updatePhone", "update_phone", "update_phone"],
    ["ended", "updateComputer", "update_computer", "update_computer"],
    ["ended", "computerBusy", "computer_busy", "computer_busy"],
    ["ended", "computerUnavailable", "computer_unavailable", "computer_unavailable"],
    ["ended", "relayChanged", "relay_changed", "relay_changed"],
    ["ended", "phoneLeft", "cut_off", "left"],
    ["refused", "relayFull", "relay_full", "relay_full"],
    ["refused", "relayRefused", "unknown", "unknown"],
  ])("%s for %s is said in Desk's words", (state, reason, unmet, met) => {
    const heard: Heard = { state, reason, error: "The hub's words." };
    expect(after(code, heard)).toEqual(over(unmet));
    expect(after(waiting, heard)).toEqual(over(met));
    expect(over(unmet).again).toBe(unmet === "relay_full" ? "Try again" : "New code");
  });

  it("keeps what the code says in no step but its own", () => {
    for (const state of [{ state: "waiting", name: "P", words: "a b c" }, { state: "expired" }, { state: "ended" }] as Heard[])
      expect(JSON.stringify(after(code, state))).not.toContain("secret");
  });
});

describe("a refusal", () => {
  it.each([
    "no_relay",
    "bad_relay",
    "too_many_codes",
    "too_many_phones",
    "computer_full",
    "keys_lost",
    "keys_unavailable",
    "relay_unreachable",
    "relay_not_accepted",
    "relay_too_many",
    "relay_too_many_new",
    "relay_full",
    "relay_unread",
    "desk_only",
    "unavailable",
  ] as const)("%s is said in plain words", (why) => {
    const step = refused(new HubError(503, "Set `relay` under `[desk.phones]`", why));
    expect(step).toEqual(over(why));
    expect(step.said).not.toMatch(/[`[\]_]|hub/);
    expect(step.again).toBe("Try again");
  });

  it("Desk has no words for is said in the hub's", () => {
    for (const code of ["later_code", "toString"])
      expect(refused(new HubError(503, "The relay is being moved.", code))).toEqual({ at: "over", why: null, said: "The relay is being moved.", again: "Try again" });
  });

  it("says when to try again, as the hub does when it knows", () => {
    const said = (code: string, wait?: number) => refused(new HubError(503, "x", code, undefined, undefined, wait)).said;
    expect(said("relay_too_many_new")).toMatch(/Try again in an hour\. It may take until tomorrow\.$/);
    expect(said("relay_too_many_new", 1500)).toMatch(/Try again in 25 minutes\.$/);
    expect(said("relay_too_many_new", 7200)).toMatch(/Try again in about 2 hours\.$/);
    expect(said("relay_too_many", 40)).toMatch(/Try again in a minute\.$/);
    expect(said("computer_full", 40)).not.toContain("Try again");
  });

  it("without the hub's name for it is said as any error is", () => {
    const step = refused(new HubError(500, "boom"));
    expect(step.why).toBeNull();
    expect(step.said).toMatch(/^Something broke/);
  });
});

it("says when a phone was last here", () => {
  const pairedAt = "2026-12-12T09:00:00Z";
  const seen = (lastSeenAt: string | null) => seenText({ pairedAt, lastSeenAt }, NOW);
  expect(seen(null)).toBe("Not used yet · connected 12 Dec");
  expect(seen("2026-12-24T11:56:00Z")).toBe("Last seen just now · connected 12 Dec");
  expect(seen("2026-12-23T11:56:00Z")).toMatch(/^Last seen yesterday at \d\d:\d\d · connected 12 Dec$/);
});

it("counts down as a clock does", () => expect([120, 65, 9, 0].map(clock)).toEqual(["2:00", "1:05", "0:09", "0:00"]));

it("has its own words for each trouble with the relay the hub names, and none for one it doesn't know", () => {
  const said = ["badAddress", "keysLost", "keysUnavailable", "notAccepted", "tooMany", "tooManyNew"].map(linkTrouble);
  expect(said).not.toContain(null);
  expect(new Set(said).size).toBe(said.length);
  expect(["unreachable", "toString", null].map(linkTrouble)).toEqual([null, null, null]);
});
