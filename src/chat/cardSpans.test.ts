import { afterEach, describe, expect, it, vi } from "vitest";
import type { Proposal } from "../theme/proposal";
import { proposalsFrom } from "../theme/proposals";
import { cardSpans } from "./cards";
import { dropped, emptyConversation, reduce, toShow, type ConversationState } from "./conversation";
import { fromHub, type HubMessage } from "./history";
import { keptOf, shownWith } from "./reconcile";
import { FEATURES, type ChatMessage, type ServerMessage } from "./types";

vi.mock("@tauri-apps/plugin-notification", () => ({}));

afterEach(() => vi.useRealTimers());

const T0 = Date.parse("2026-12-17T09:50:00Z");
const iso = (s: number) => new Date(T0 + s * 1000).toISOString();
const row = (m: Partial<HubMessage> & Pick<HubMessage, "id" | "from">): ChatMessage => fromHub({ at: iso(0), ...m });
const asked = row({ id: "U1", from: "user", text: "make me a desk theme", seq: 1 });
const proposed = (s: number) => ({ hub: "h", agent: "a", at: iso(s) }) as unknown as Proposal;

const boss = (): ConversationState => ({ ...emptyConversation(), connected: true, endsOwn: true, features: new Set([FEATURES.stream, FEATURES.clientIds]) });
const heard = (s: ConversationState, sec: number, frames: ServerMessage[]): ConversationState => {
  vi.setSystemTime(T0 + sec * 1000);
  return frames.reduce(reduce, s);
};
const proposing: ServerMessage[] = [{ type: "tool_start", content: "theme.propose: Moss" }, { type: "tool_end" }];

/** The closing row a boss's turn was kept under, carrying its steps. */
const closing = (sec: number, text: string, tools = ["theme.propose"]) =>
  row({ id: "R", from: "agent", text, at: iso(sec), seq: 9, mark: { note: true, turn: "c:1", weight: "important", steps: tools.map((tool) => ({ tool, ok: true, ms: 3 })) } });

/** The rows of `shown` the proposal made at `made` shows on. */
const cardsOn = (shown: readonly ChatMessage[], made: number): string[] => {
  const spans = cardSpans(shown);
  return shown.filter((m) => {
    const span = spans.get(m.id);
    return !!span && proposalsFrom([proposed(made)], "h", "a", span.cardsSince, span.cardsUntil).length > 0;
  }).map((m) => m.id);
};

/** The rows `live` and `page` show the proposal made at 20s on, as the turn
 *  runs and once the hub's page has it. */
const liveThenKept = (live: ConversationState, before: readonly ChatMessage[], page: readonly ChatMessage[]) => {
  const now = shownWith(before, toShow(live.messages));
  const kept = shownWith(page, toShow(dropped(live, keptOf(page, live.messages)).messages));
  return { live: cardsOn(now, 20), kept: cardsOn(kept, 20) };
};

describe("where a boss's card shows, as its turn runs and once kept", () => {
  it("is on the note that made it, then on the closing row, when the turn said nothing", () => {
    vi.useFakeTimers();
    let s = heard(boss(), 1, [{ type: "turn_alive" }]);
    s = heard(s, 20, proposing);
    s = heard(s, 40, [{ type: "turn_end", id: "R" }]);
    const { live, kept } = liveThenKept(s, [asked], [asked, closing(41, "")]);
    expect(live).toHaveLength(1);
    expect(kept).toEqual(["R"]);
  });

  it("stays once where the turn spoke before the proposal and after it", () => {
    vi.useFakeTimers();
    let s = heard(boss(), 1, [{ type: "turn_alive" }, { type: "stream_start" }, { type: "stream_delta", content: "I'll make one." }]);
    s = heard(s, 20, proposing);
    s = heard(s, 30, [{ type: "stream_start" }, { type: "stream_delta", content: "Here is Moss." }, { type: "stream_end" }, { type: "turn_end", id: "R" }]);
    const { live, kept } = liveThenKept(s, [asked], [asked, closing(31, "Here is Moss.")]);
    expect(live).toHaveLength(1);
    expect(kept).toHaveLength(1);
  });

  it("stays where you wrote again while the turn ran", () => {
    vi.useFakeTimers();
    let s = heard(boss(), 1, [{ type: "turn_alive" }]);
    s = heard(s, 20, proposing);
    s = heard(s, 40, [{ type: "turn_end", id: "R" }]);
    const again = row({ id: "U2", from: "user", text: "and darker", at: iso(30), seq: 2 });
    const { live, kept } = liveThenKept(s, [asked, again], [asked, again, closing(41, "")]);
    expect(live).toHaveLength(1);
    expect(kept).toEqual(["R"]);
  });

  it("stays where nothing you said is on the page: a turn a notice started, or a thread", () => {
    vi.useFakeTimers();
    let s = heard(boss(), 1, [{ type: "turn_alive" }]);
    s = heard(s, 20, proposing);
    s = heard(s, 40, [{ type: "turn_end", id: "R" }]);
    const { live, kept } = liveThenKept(s, [], [closing(41, "")]);
    expect(live).toHaveLength(1);
    expect(kept).toEqual(["R"]);
  });

  it("moves from what the turn told you to its closing row", () => {
    vi.useFakeTimers();
    let s = heard(boss(), 1, [{ type: "turn_alive" }, { type: "tool_start", content: "crew.tell_person" }, { type: "tool_end" }, { type: "message", id: "B", content: "On it." }]);
    s = heard(s, 20, proposing);
    s = heard(s, 40, [{ type: "turn_end", id: "R" }]);
    const told = row({ id: "B", from: "agent", text: "On it.", at: iso(2), seq: 2, mark: { told: true, turn: "c:1" } });
    const { live, kept } = liveThenKept(s, [asked], [asked, told, closing(41, "", ["crew.tell_person", "theme.propose"])]);
    expect(live).toEqual(["B"]);
    expect(kept).toEqual(["R"]);
  });

  it("shows each of two turns' proposals on its own turn's row", () => {
    const first = closing(30, "");
    const second = { ...closing(90, ""), id: "R2" };
    expect(cardsOn([asked, first, second], 20)).toEqual(["R"]);
    expect(cardsOn([asked, first, second], 80)).toEqual(["R2"]);
  });
});

describe("the span of an agent's answer that left cards", () => {
  const at = (hm: string) => `2026-11-11T${hm}:00.000Z`;
  const question = row({ id: "u1", from: "user", text: "connect me", at: at("11:04"), client_id: "c1" });
  const answer = (id: string, hm: string) =>
    row({ id, from: "agent", text: "Done.", at: at(hm), mark: { in_reply_to: "c1", steps: [{ tool: "connections.setup", ok: true, ms: 900 }] } });

  it("runs from the message it answers to when it was said, past a delivery that came mid-turn", () => {
    const update = row({ id: "d1", from: "agent", text: "Working on it.", at: at("11:10"), mark: { delivery: "update" } });
    const spans = cardSpans([question, update, answer("a1", "11:30")]);
    expect(spans.get("a1")).toEqual({ cardsSince: at("11:04"), cardsUntil: at("11:30") });
    expect(spans.has("d1")).toBe(false);
  });

  it("starts a second answer's where the first's ended, in a turn that set up two", () => {
    const spans = cardSpans([question, answer("a0", "11:20"), answer("a1", "11:40")]);
    expect(spans.get("a0")).toEqual({ cardsSince: at("11:04"), cardsUntil: at("11:20") });
    expect(spans.get("a1")).toEqual({ cardsSince: at("11:20"), cardsUntil: at("11:40") });
  });
});
