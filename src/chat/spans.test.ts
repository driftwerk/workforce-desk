import { afterEach, describe, expect, it, vi } from "vitest";
import type { Proposal } from "../theme/proposal";
import { proposalsFrom } from "../theme/proposals";
import { cardsAt, lonelySpan } from "./cards";
import { disconnected, dropped, emptyConversation, ownOver, reduce, resynced, toShow, type ConversationState } from "./conversation";
import { fromHub, type HubMessage } from "./history";
import { keptOf, shownWith } from "./reconcile";
import { answeringOf, workingRowOf } from "./store";
import { FEATURES, type ChatMessage, type ServerMessage } from "./types";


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
  const cards = cardsAt(shown);
  return shown
    .filter((m) => {
      const at = cards.get(m.id);
      return at?.proposalsAfter !== undefined && proposalsFrom([proposed(made)], "h", "a", at.proposalsAfter, at.proposalsBy).length > 0;
    })
    .map((m) => m.id);
};

/** The live row that ran `tool`. */
const ranIt = (s: ConversationState, tool: string): string | undefined => s.messages.find((m) => m.tools.some((t) => t.name.startsWith(tool)))?.id;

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
    expect(live).toEqual([ranIt(s, "theme.propose")]);
    expect(kept).toEqual(["R"]);
  });

  it("stays once where the turn spoke before the proposal and after it", () => {
    vi.useFakeTimers();
    let s = heard(boss(), 1, [{ type: "turn_alive" }, { type: "stream_start" }, { type: "stream_delta", content: "I'll make one." }]);
    s = heard(s, 20, proposing);
    s = heard(s, 30, [{ type: "stream_start" }, { type: "stream_delta", content: "Here is Moss." }, { type: "stream_end" }, { type: "turn_end", id: "R" }]);
    const { live, kept } = liveThenKept(s, [asked], [asked, closing(31, "Here is Moss.")]);
    // Its first words stay live: the hub keeps only its closing ones.
    expect(live).toEqual([ranIt(s, "theme.propose")]);
    expect(kept).toEqual([ranIt(s, "theme.propose")]);
  });

  it("stays where you wrote again while the turn ran", () => {
    vi.useFakeTimers();
    let s = heard(boss(), 1, [{ type: "turn_alive" }]);
    s = heard(s, 20, proposing);
    s = heard(s, 40, [{ type: "turn_end", id: "R" }]);
    const again = row({ id: "U2", from: "user", text: "and darker", at: iso(30), seq: 2 });
    const { live, kept } = liveThenKept(s, [asked, again], [asked, again, closing(41, "")]);
    expect(live).toEqual([ranIt(s, "theme.propose")]);
    expect(kept).toEqual(["R"]);
  });

  it("stays where nothing you said is on the page: a turn a notice started, or a thread", () => {
    vi.useFakeTimers();
    let s = heard(boss(), 1, [{ type: "turn_alive" }]);
    s = heard(s, 20, proposing);
    s = heard(s, 40, [{ type: "turn_end", id: "R" }]);
    const { live, kept } = liveThenKept(s, [], [closing(41, "")]);
    expect(live).toEqual([ranIt(s, "theme.propose")]);
    expect(kept).toEqual(["R"]);
  });

  it("stays on the turn's own note past what it told you, read mid-turn, then on its closing row", () => {
    vi.useFakeTimers();
    let s = heard(boss(), 1, [{ type: "turn_alive" }, { type: "tool_start", content: "crew.tell_person" }, { type: "tool_end" }, { type: "message", id: "B", content: "On it." }]);
    s = heard(s, 20, proposing);
    const note = ranIt(s, "crew.tell_person")!;
    expect(ranIt(s, "theme.propose")).toBe(note);
    const told = row({ id: "B", from: "agent", text: "On it.", at: iso(2), seq: 2, mark: { told: true, turn: "c:1" } });
    // A page read while the turn runs takes the place of what it told you.
    const midway = [asked, told];
    s = dropped(s, keptOf(midway, s.messages));
    expect(cardsOn(shownWith(midway, toShow(s.messages)), 20)).toEqual([note]);
    s = heard(s, 40, [{ type: "turn_end", id: "R" }]);
    const page = [asked, told, closing(41, "", ["crew.tell_person", "theme.propose"])];
    const kept = shownWith(page, toShow(dropped(s, keptOf(page, s.messages)).messages));
    expect(kept.map((m) => m.id)).toEqual(["U1", "B", "R"]);
    expect(cardsOn(kept, 20)).toEqual(["R"]);
  });

  it("shows a turn's proposal once, on its own row, after one whose end was lost with the socket", () => {
    const lapsed = (s: ConversationState) => ownOver(s, Date.now());
    for (const lost of [resynced, (s: ConversationState) => ({ ...disconnected(s), connected: true }), lapsed]) {
      vi.useFakeTimers();
      let s = heard(boss(), 1, [{ type: "turn_alive" }, { type: "stream_start" }, { type: "stream_delta", content: "Making one." }]);
      s = heard(s, 10, [{ type: "tool_start", content: "theme.propose: Moss" }]);
      vi.setSystemTime(T0 + 30_000);
      s = lost(s);
      const again = row({ id: "U2", from: "user", text: "try again", at: iso(60), seq: 2 });
      s = heard(s, 300, [{ type: "turn_alive" }, { type: "tool_start", content: "theme.propose: Fern" }, { type: "tool_end" }]);
      const stale = ranIt(s, "theme.propose: Moss")!;
      const fresh = ranIt(s, "theme.propose: Fern")!;
      expect(fresh).not.toBe(stale);
      const [cut] = s.messages.find((m) => m.id === stale)!.tools;
      expect(cut).toMatchObject({ done: true, endedAt: cut!.startedAt });
      expect(cardsOn(shownWith([asked, again], toShow(s.messages)), 300)).toEqual([fresh]);
      s = heard(s, 320, [{ type: "turn_end", id: "R2" }]);
      const page = [asked, again, { ...closing(321, ""), id: "R2" }];
      expect(cardsOn(shownWith(page, toShow(dropped(s, keptOf(page, s.messages)).messages)), 300)).toEqual(["R2"]);
    }
  });

  it("keeps a turn's call with its own words when it answers what you sent, however the hub hands your message over", () => {
    const words: ServerMessage[] = [{ type: "stream_delta", content: "Sure, making one." }, { type: "stream_end" }];
    const handed: ServerMessage[] = [{ type: "turn_end", turn_ref: "t1" }];
    for (const order of ["first", "after its first words", "after its call", "never"] as const) {
      vi.useFakeTimers();
      vi.setSystemTime(T0 + 1000);
      const sending = { since: T0 + 1000, at: T0 + 1000, phase: "sending" as const, step: "Sending" };
      const yours = { ...row({ id: "m-you", from: "user", text: "make me a desk theme", at: iso(1) }), clientId: "c1" };
      const turn = { ref: "t1", replyId: null, text: "", working: sending, tools: [], attachments: [], state: "live", acked: false, heardAt: T0 + 1000, since: T0 + 1000, clientId: "c1" };
      let s: ConversationState = { ...boss(), messages: [yours], working: sending, turns: { t1: turn as ConversationState["turns"][string] } };
      if (order === "first") s = heard(s, 2, handed);
      if (order === "never") s = heard(s, 2, [{ type: "turn_alive" }]);
      s = heard(s, 3, [{ type: "stream_start" }]);
      if (order === "after its first words") s = heard(s, 3, handed);
      s = heard(s, 4, words);
      s = heard(s, 5, [{ type: "turn_alive" }, { type: "tool_start", content: "theme.propose: Moss" }, { type: "tool_end" }]);
      if (order === "after its call") s = heard(s, 6, handed);
      s = heard(s, 8, [{ type: "turn_end", id: "R" }]);
      const page = [{ ...row({ id: "Y", from: "user", text: "make me a desk theme", at: iso(1), seq: 1 }), clientId: "c1" }, closing(9, "Sure, making one.")];
      const kept = shownWith(page, toShow(dropped(s, keptOf(page, s.messages)).messages));
      expect([order, kept.map((m) => m.id), cardsOn(kept, 5)]).toEqual([order, ["Y", "R"], ["R"]]);
    }
  });

  it("holds a note that has said nothing back as the working row only while its turn runs, so a lost or lapsed turn's card shows", () => {
    vi.useFakeTimers();
    const s = heard(boss(), 1, [{ type: "turn_alive" }, { type: "tool_start", content: "theme.propose: Moss" }]);
    expect(workingRowOf(s)?.id).toBe(ranIt(s, "theme.propose"));
    expect(workingRowOf(disconnected(s))).toBeUndefined();
    expect(workingRowOf(ownOver(s, Date.now()))).toBeUndefined();
    // Nor once the next turn, or the same one back, beats again.
    for (const lost of [ownOver(s, Date.now()), { ...disconnected(s), connected: true }])
      expect(workingRowOf(heard(lost, 60, [{ type: "turn_alive" }, { type: "typing" }]))).toBeUndefined();
    // Named by the hub as its words begin, it still is, until they come.
    expect(workingRowOf(heard(s, 2, [{ type: "stream_start", id: "X" }]))?.id).toBe("X");
    // Elsewhere, as it always was.
    const classic = heard({ ...boss(), endsOwn: false }, 1, [{ type: "tool_start", content: "theme.propose: Moss" }]);
    expect(workingRowOf(disconnected(classic))?.id).toBe(ranIt(classic, "theme.propose"));
  });

  it("holds a boss's working note back as the working row, words and all, while its turn runs: its calls show, never its words", () => {
    vi.useFakeTimers();
    const s = heard(boss(), 1, [{ type: "turn_alive" }, { type: "stream_start" }, { type: "stream_delta", content: "Reading the log." }, { type: "tool_start", content: "crew.work" }]);
    const working = workingRowOf(s);
    expect([working?.content, working?.tools.map((t) => t.name)]).toEqual(["Reading the log.", ["crew.work"]]);
    expect(answeringOf(s)).toBe(false);
    expect(workingRowOf(ownOver(s, Date.now()))).toBeUndefined();
    // A note that carries a card shows as said, its card with it.
    const carded = heard(boss(), 1, [{ type: "turn_alive" }, { type: "stream_start" }, { type: "stream_delta", content: "Here is Moss." }, ...proposing]);
    expect(workingRowOf(carded)).toBeUndefined();
    // Elsewhere, words being said are the answer.
    const classic = heard({ ...boss(), endsOwn: false }, 1, [{ type: "stream_start" }, { type: "stream_delta", content: "Reading the log." }]);
    expect(workingRowOf(classic)).toBeUndefined();
    expect(answeringOf(classic)).toBe(true);
  });

  it("streams a boss's next turn's words into a note of their own, never into the one a lost turn left", () => {
    vi.useFakeTimers();
    let s = heard(boss(), 1, [{ type: "turn_alive" }, { type: "tool_start", content: "theme.propose: Moss" }]);
    vi.setSystemTime(T0 + 30_000);
    s = { ...disconnected(s), connected: true };
    s = heard(s, 60, [{ type: "turn_alive" }, { type: "stream_start" }, { type: "stream_delta", content: "Here is Fern." }]);
    expect(toShow(s.messages).map((m) => [m.content, m.tools.map((t) => t.name)])).toEqual([
      ["", ["theme.propose: Moss"]],
      ["Here is Fern.", []],
    ]);
  });

  it("puts a stopped turn's next one's call on a note of its own", () => {
    vi.useFakeTimers();
    let s = heard(boss(), 1, [{ type: "turn_alive" }, { type: "stream_start" }, { type: "stream_delta", content: "Working." }, ...proposing]);
    vi.setSystemTime(T0 + 20_000);
    s = ownOver(s, Date.now());
    s = heard(s, 60, [{ type: "turn_alive" }, { type: "tool_start", content: "theme.propose: Fern" }, { type: "tool_end" }]);
    expect(ranIt(s, "theme.propose: Fern")).not.toBe(ranIt(s, "theme.propose: Moss"));
  });

  it("puts a boss's next own turn's call on a note of its own, never on the row its last turn ended on", () => {
    vi.useFakeTimers();
    let s = heard(boss(), 1, [{ type: "turn_alive" }, ...proposing]);
    s = heard(s, 10, [{ type: "turn_end", id: "R" }]);
    s = heard(s, 60, [{ type: "turn_alive" }, { type: "tool_start", content: "theme.propose: Fern" }, { type: "tool_end" }]);
    expect(toShow(s.messages).map((m) => m.tools.map((t) => t.name))).toEqual([["theme.propose: Moss"], ["theme.propose: Fern"]]);
  });

  it("shows each of two turns' proposals on its own turn's row", () => {
    const first = closing(30, "");
    const second = { ...closing(90, ""), id: "R2" };
    expect(cardsOn([asked, first, second], 20)).toEqual(["R"]);
    expect(cardsOn([asked, first, second], 80)).toEqual(["R2"]);
  });

  it("shows a proposal made the moment its turn began, or by a hub whose clock is a little behind", () => {
    const answer = row({ id: "A", from: "agent", text: "Here.", at: iso(30), mark: { in_reply_to: "c1", steps: [{ tool: "theme.revise", ok: true, ms: 3 }] } });
    const shown = [{ ...asked, clientId: "c1" }, answer];
    expect(cardsOn(shown, 3)).toEqual(["A"]);
    expect(cardsOn(shown, -2)).toEqual(["A"]);
  });

  it("never gives a proposal to a row that only set connections up", () => {
    const setUp = { ...closing(30, "", ["connections.setup"]), id: "S" };
    expect(cardsOn([asked, setUp, closing(60, "")], 28)).toEqual(["R"]);
  });

  it("leaves a live row's setups open while its call waits on you, then a turn's length while it is the newest", () => {
    vi.useFakeTimers();
    let s = heard(boss(), 1, [{ type: "turn_alive" }, { type: "stream_start" }, { type: "stream_delta", content: "Let's connect it." }]);
    s = heard(s, 10, [{ type: "tool_start", content: "connections.setup: GitHub" }]);
    const note = ranIt(s, "connections.setup")!;
    expect(cardsAt(toShow(s.messages)).get(note)?.setupsBy).toBeUndefined();
    s = heard(s, 45, [{ type: "tool_end" }]);
    expect(cardsAt(toShow(s.messages)).get(note)?.setupsBy).toBe(iso(45 + 15 * 60));
    s = heard(s, 60, [{ type: "stream_start" }, { type: "stream_delta", content: "And Linear." }, { type: "tool_start", content: "connections.setup: Linear" }, { type: "tool_end" }]);
    expect(cardsAt(toShow(s.messages)).get(note)?.setupsBy).toBe(iso(50));
  });

  it("closes the span of a call its turn never finished, stopped or failed, so a later proposal shows once", () => {
    vi.useFakeTimers();
    let s = heard(boss(), 1, [{ type: "turn_alive" }, { type: "stream_start" }, { type: "stream_delta", content: "Making one." }]);
    s = heard(s, 10, [{ type: "tool_start", content: "theme.propose: Moss" }]);
    s = heard(s, 12, [{ type: "error", error: "The model stopped." }]);
    s = heard(s, 300, [{ type: "turn_alive" }, ...proposing]);
    const shown = toShow(s.messages);
    expect(cardsOn(shown, 300)).toEqual([shown.findLast((m) => m.tools.length > 0)!.id]);
  });
});

it("gives a room's message, which has no span, the proposals of a turn's length from its own time", () => {
  expect(lonelySpan({ at: iso(0) })).toEqual({ since: iso(-5), until: iso(15 * 60) });
});

describe("the span of an agent's answer that left cards", () => {
  const at = (hm: string) => new Date(`2026-11-11T${hm.length === 5 ? `${hm}:00` : hm}Z`).toISOString();
  const question = row({ id: "u1", from: "user", text: "connect me", at: at("11:04"), client_id: "c1" });
  const answer = (id: string, hm: string) =>
    row({ id, from: "agent", text: "Done.", at: at(hm), mark: { in_reply_to: "c1", steps: [{ tool: "connections.setup", ok: true, ms: 900 }] } });

  it("runs from the message it answers to when it was said, past a delivery that came mid-turn", () => {
    const update = row({ id: "d1", from: "agent", text: "Working on it.", at: at("11:10"), mark: { delivery: "update" } });
    const cards = cardsAt([question, update, answer("a1", "11:30")]);
    expect(cards.get("a1")).toMatchObject({ setupsAfter: at("11:03:55"), setupsBy: at("11:30:05"), proposalsAfter: undefined });
    expect(cards.has("d1")).toBe(false);
  });

  it("starts a second answer's where the first's ended, in a turn that set up two", () => {
    const cards = cardsAt([question, answer("a0", "11:20"), answer("a1", "11:40")]);
    expect(cards.get("a0")).toMatchObject({ setupsAfter: at("11:03:55"), setupsBy: at("11:20:05") });
    expect(cards.get("a1")).toMatchObject({ setupsAfter: at("11:20:05"), setupsBy: at("11:40:05") });
  });
});
