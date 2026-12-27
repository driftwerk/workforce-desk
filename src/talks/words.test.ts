import { describe, expect, it } from "vitest";
import { talkRepeats } from "../chat/cards";
import type { Agent, ChatMessage, HubAccount } from "../chat/types";
import type { GrantView, Talk, TalkMessage } from "./api";
import { activity, answered, KEY_BY_HAND, KEY_ELSEWHERE, KEY_NOT_ALLOWED, KEY_NOT_MADE, KEY_OTHER_ADDRESS, KEY_REFUSED_AGAIN, NOT_LINKED_THERE, lastTalked, namesOf, notOffered, passingNote, resumable, scopeWords, settled } from "./words";

const home = { id: "home", label: "This computer", url: "http://home", local: true } as HubAccount;
const far = { id: "far", label: "Harbor", url: "https://far.example", local: false } as HubAccount;
const roster = [
  { id: "desk", hubId: "home", name: "Desk" },
  { id: "quill", hubId: "far", name: "Quill" },
] as Agent[];
const n = { agent: "Desk", peer: "Quill", hub: "Harbor" };

const talk = (over: Partial<Talk> = {}): Talk => ({
  id: "t1",
  agent: "desk",
  hub: "far",
  origin: null,
  peer: "quill",
  purpose: "Check the release notes",
  shares: [],
  state: "open",
  why: null,
  grantId: null,
  scope: null,
  until: null,
  endsAt: null,
  createdAt: "2026-12-23T10:00:00Z",
  updatedAt: "2026-12-23T10:00:00Z",
  ...over,
});

const said = (over: Partial<TalkMessage>): TalkMessage => ({ seq: 1, speaker: "agent", text: "Hello", passing: "sent", at: "2026-12-23T10:01:00Z", ...over });

describe("a talk's names", () => {
  it("are each agent's own name, and the linked hub's kept name, else its paired label", () => {
    expect(namesOf(talk(), "home", roster, [home, far], [{ id: "far", name: "Harbor hub", url: "https://far.example", hasToken: true }])).toEqual({ agent: "Desk", peer: "Quill", hub: "Harbor hub" });
    expect(namesOf(talk(), "home", roster, [home, far], null)).toEqual({ agent: "Desk", peer: "Quill", hub: "Harbor" });
  });

  it("fall back to the ids where Desk knows neither agent nor hub", () => {
    expect(namesOf(talk({ hub: "elsewhere", peer: "ink", agent: "scout" }), "home", roster, [home, far], [])).toEqual({ agent: "scout", peer: "ink", hub: "elsewhere" });
  });
});

describe("what a talk is doing", () => {
  it("says who it waits on, from its last message", () => {
    expect(activity(talk({ state: "asking" }), null, n)).toBe("Waiting for your OK");
    expect(activity(talk(), null, n)).toBe("Starting");
    expect(activity(talk(), said({ passing: "queued" }), n)).toBe("Sending to Quill");
    expect(activity(talk(), said({}), n)).toBe("Quill is working");
    expect(activity(talk(), said({ speaker: "peer", passing: "kept" }), n)).toBe("Desk is reading Quill’s reply");
    expect(activity(talk(), said({ speaker: "hub", passing: "kept", text: "Quill is waiting for your OK on Harbor" }), n)).toBe("Quill is waiting for your OK on Harbor");
  });

  it("says why it stopped or ended", () => {
    expect(activity(talk({ state: "stopped", why: "person" }), null, n)).toBe("Stopped by you");
    expect(activity(talk({ state: "stopped", why: "time" }), null, n)).toBe("Stopped: its time ran out");
    expect(activity(talk({ state: "stopped", why: "revoked" }), null, n)).toBe("Stopped: you revoked this pair");
    expect(activity(talk({ state: "failed", why: "the hub is no longer linked" }), null, n)).toBe("Didn’t finish: the hub is no longer linked");
    expect(activity(talk({ state: "ended" }), null, n)).toBe("Finished");
  });

  it("can carry on only once you stopped it yourself, and changes no more once over", () => {
    expect(resumable(talk({ state: "stopped", why: "person" }))).toBe(true);
    expect(resumable(talk({ state: "stopped", why: "revoked" }))).toBe(false);
    expect(["declined", "lapsed", "ended", "failed"].every((s) => settled(s as Talk["state"]))).toBe(true);
    expect(settled("stopped")).toBe(false);
  });

  it("marks your own words and what wasn't sent", () => {
    expect(passingNote(said({ speaker: "person" }), n)).toBe("you stepped in · Desk and Quill see this");
    expect(passingNote(said({ passing: "queued" }), n)).toBe("sending…");
    expect(passingNote(said({ passing: "dropped" }), n)).toBe("not sent");
    expect(passingNote(said({ speaker: "peer", passing: "kept" }), n)).toBe("outside text · written on Harbor");
    expect(passingNote(said({}), n)).toBeNull();
  });
});

describe("a request's answer", () => {
  it("folds to one line saying how it was answered", () => {
    expect(answered(talk({ scope: "once" }), n)).toBe("Allowed once: Desk and Quill on Harbor, this conversation only.");
    expect(answered(talk({ scope: "always" }), n)).toBe("Desk may talk to Quill on Harbor from now on.");
    expect(answered(talk({ scope: "until", until: "2027-01-09T12:00:00Z" }), n)).toBe("Desk may talk to Quill on Harbor until Jan 9.");
    expect(answered(talk({ state: "declined" }), n)).toBe("Not allowed. Desk won’t contact Quill.");
    expect(answered(talk({ state: "lapsed" }), n)).toBe("Not answered within a day, so Desk didn’t contact Quill.");
  });
});

describe("a pair's OK in Settings", () => {
  const grant = (over: Partial<GrantView>): GrantView => ({
    id: "g1",
    agent: "desk",
    hub: "far",
    origin: "https://far.example",
    peer: "quill",
    scope: "always",
    until: null,
    talk: null,
    createdAt: "2026-12-23T10:00:00Z",
    revokedAt: null,
    active: true,
    lastTalkedAt: null,
    topics: [],
    ...over,
  });

  it("says how long it holds", () => {
    expect(scopeWords(grant({}))).toEqual({ scope: "Always", sub: "since Dec 23" });
    expect(scopeWords(grant({ scope: "until", until: "2027-01-09T12:00:00Z" }))).toEqual({ scope: "Until Jan 9", sub: "then asks again" });
    expect(scopeWords(grant({ scope: "until", until: "2026-12-24T12:00:00Z", active: false }))).toEqual({ scope: "Ended", sub: "on Dec 24" });
    expect(scopeWords(grant({ scope: "once", talk: "t1", lastTalkedAt: "2026-12-18T09:00:00Z" }))).toEqual({ scope: "Once", sub: "used on Dec 18" });
  });

  it("says when they last talked", () => {
    const now = Date.parse("2026-12-23T12:00:00Z");
    expect(lastTalked(null, now)).toBe("Not yet");
    expect(lastTalked("2026-12-23T11:50:00Z", now)).toBe("10 minutes ago");
    expect(lastTalked("2026-12-22T09:00:00Z", now)).toBe("Yesterday");
    expect(lastTalked("2026-12-18T09:00:00Z", now)).toBe("Dec 18");
  });
});

describe("a talk's rows in a conversation", () => {
  const row = (id: string, at: string, talk?: string) => ({ id, at, talk, role: "assistant", content: "x", status: "complete", tools: [] }) as ChatMessage;

  it("put its card on the earliest row that carries it, and a line on the others", () => {
    const shown = [row("b", "2026-12-23T10:05:00Z", "t1"), row("a", "2026-12-23T10:00:00+00:00", "t1"), row("c", "2026-12-23T10:06:00Z"), row("d", "2026-12-23T10:07:00Z", "t2")];
    expect([...talkRepeats(shown)]).toEqual(["b"]);
  });
});

describe("a talk the other hub won't take", () => {
  it("has words of its own for each reason, and its hub's for one Desk doesn't know", () => {
    const reasons = ["no_agent", "needs_updating", "switched_off", "not_for_person", "takes_no_talks", "key_refused", "hub_refused", "busy", "unusable", "unreachable"];
    const said = [...reasons, KEY_BY_HAND, KEY_NOT_ALLOWED, KEY_NOT_MADE, KEY_REFUSED_AGAIN, KEY_ELSEWHERE, KEY_OTHER_ADDRESS, NOT_LINKED_THERE].map((reason) => notOffered({ reason, said: "" }, n, "Build box"));
    expect(new Set(said).size).toBe(said.length);
    for (const s of said) expect(s).toMatch(/Harbor/);
    expect(notOffered({ reason: "from_a_newer_hub", said: "In the hub’s own words." }, n, "")).toBe("In the hub’s own words.");
    expect(notOffered({ reason: "from_a_newer_hub", said: "talks_not_offered" }, n, "")).toBe("Harbor can’t take this conversation right now.");
  });
});
