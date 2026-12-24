import decodeQR from "qr/decode.js";
import { describe, expect, it } from "vitest";
import { HubError } from "../hub/client";
import type { OfferState } from "../hub/phones";
import { BUILTIN } from "../theme/builtin";
import { contrast, derive } from "../theme/tokens";
import { after, CODE_MS, over, refused, shown, type Step } from "./pairing";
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
    const step = shown({ id: "o1", expiresAt: new Date(NOW + 100_000).toISOString(), code: CODE }, NOW);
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

  it("is shown for as long as the hub takes it, and two minutes when the clocks disagree", () => {
    const until = (expiresAt: number) => (shown({ id: "o1", expiresAt: new Date(expiresAt).toISOString(), code: {} }, NOW) as { until: number }).until;
    expect(until(NOW + 110_000)).toBe(NOW + 110_000);
    expect(until(NOW - 5_000)).toBe(NOW + CODE_MS);
    expect(until(NOW + 600_000)).toBe(NOW + CODE_MS);
  });
});

describe("how far a code has come", () => {
  const code: Step = { at: "code", id: "o1", code: "secret", until: NOW, computer: null };
  const spent: Step = { at: "spent", id: "o1" };
  const waiting: Step = { at: "waiting", id: "o1", name: "Pocket", words: ["amber", "kite", "river"] };
  const finishing: Step = { at: "finishing", id: "o1", name: "Pocket" };

  it.each<[string, Step, OfferState, Step]>([
    ["stays while nobody scans it", code, { state: "ready" }, code],
    ["stays while the relay takes it", code, { state: "opening" }, code],
    ["asks once a phone does", code, { state: "waiting", name: "Pocket", words: "amber kite river" }, waiting],
    ["asks for a phone that scanned it at the last moment", spent, { state: "waiting", name: "Pocket", words: "amber kite river" }, waiting],
    ["finishes once allowed", waiting, { state: "allowed", name: "Pocket" }, finishing],
    ["isn't asked again by an answer from before the yes", finishing, { state: "waiting", name: "Pocket", words: "amber kite river" }, finishing],
    ["ends connected", finishing, { state: "paired", phone: "p1" }, { at: "paired", name: "Pocket" }],
    ["runs out unused", spent, { state: "expired" }, over("expired")],
    ["runs out unanswered", waiting, { state: "expired" }, over("unanswered")],
    ["is replaced", code, { state: "ended" }, over("replaced")],
    ["is left by its phone", waiting, { state: "ended" }, over("left")],
    ["is lost by its phone", finishing, { state: "lost" }, over("lost")],
    ["is turned down", waiting, { state: "declined" }, over("declined")],
    ["is refused by the relay", code, { state: "refused", reason: "full" }, over("relay_refused")],
    ["is cut off part way through its scan", code, { state: "refused", reason: "quiet" }, over("cut_off")],
    ["ends early with a reason", code, { state: "ended", reason: "lost" }, over("cut_off")],
    ["ends in the hub's words when it gives any", code, { state: "ended", reason: "later", error: "The phone let go." }, { at: "over", why: null, said: "The phone let go.", again: "New code" }],
    ["never waits on a state it doesn't know", code, { state: "later" } as unknown as OfferState, over("unknown")],
    ["is no more once hidden", { at: "idle" }, { state: "waiting", name: "Pocket", words: "a b c" }, { at: "idle" }],
  ])("%s", (_, step, state, next) => expect(after(step, state)).toEqual(next));

  it("keeps what the code says in no step but its own", () => {
    for (const state of [{ state: "waiting", name: "P", words: "a b c" }, { state: "expired" }, { state: "ended" }] as OfferState[])
      expect(JSON.stringify(after(code, state))).not.toContain("secret");
  });
});

describe("a refusal", () => {
  it.each(["no_relay", "too_many_phones", "full", "keys_lost", "relay_unreachable", "relay_refused", "unavailable"] as const)("%s is said in plain words", (why) => {
    const step = refused(new HubError(503, "Set `relay` under `[desk.phones]`", why));
    expect(step).toEqual(over(why));
    expect(step.said).not.toMatch(/[`[\]_]|hub/);
    expect(step.again).toBe("Try again");
  });

  it("Desk has no words for is said in the hub's", () => {
    for (const code of ["too_many_codes", "toString"])
      expect(refused(new HubError(503, "Too many codes in the last hour.", code))).toEqual({ at: "over", why: null, said: "Too many codes in the last hour.", again: "Try again" });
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
