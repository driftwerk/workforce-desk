import { describe, expect, it } from "vitest";
import { fromHub, type HubMessage } from "../../src/chat/history";
import type { ChatMessage, ServerMessage } from "../../src/chat/types";
import cases from "./line.cases.json";
import { begunOn, confirms, hasGoneOn, heardOn, isIdle, isToRead, lastUnanswered, linePath, liveIn, lostLine, mayBeCommand, overIn, readsAsCommand, sentAs, settledLine, SILENT, unansweredIn, withoutTurns, wordOf, type Asked, type Heard, type Line, type Word } from "./line";

const FEATURES = ["desk.place", "desk.stream", "desk.queue", "desk.client_ids"];
const hears = (line: Line, ...said: Partial<ServerMessage>[]): Line => said.reduce<Line>((l, m) => heardOn(l, { session_id: "s", ...m } as ServerMessage, 0), line);
const CONNECTED = hears(SILENT, { type: "connected", features: FEATURES });
const ID = "3f0c1e2a-0000-4000-8000-000000000001";
const row = (over: Partial<ChatMessage>): ChatMessage => ({ id: "r", role: "user", content: "Hi", at: "", status: "complete", tools: [], clientId: ID, ...over });

type State = Heard["state"];
/** What a case has happen to a line, and what is then to be so of it. */
interface Step {
  said?: ServerMessage;
  does?: string;
  line?: { session?: string; confirms?: boolean; isSettled?: boolean; isIdle?: boolean; turns?: Record<string, [State, boolean]>; asked?: Asked | null };
  counts?: boolean;
  reads?: boolean;
}
const LINES = cases.lines as unknown as { name: string; steps: Step[] }[];
const UNANSWERED = cases.unanswered as unknown as { name: string; is: string | null; rows: HubMessage[] }[];
const WORDS = cases.words as unknown as [ServerMessage, Word["type"] | null, string | null][];

const done = (line: Line, does: string): Line => {
  if (does === "lost") return lostLine(line);
  if (does === "settled") return settledLine(line);
  const [what, ref] = does.split(" ") as [string, string];
  return what === "begun" ? begunOn(line, ref, 0) : withoutTurns(line, [ref]);
};

const shown = (line: Line): Required<NonNullable<Step["line"]>> => ({
  session: line.session!,
  confirms: confirms(line),
  isSettled: line.isSettled,
  isIdle: isIdle(line),
  turns: Object.fromEntries(Object.entries(line.turns).map(([ref, t]) => [ref, [t.state, t.isBegun]])),
  asked: line.asked,
});

// The phone's spoken conversation has these rules in Rust too (`mobile/talk`),
// held to the same cases.
describe("the cases shared with the spoken conversation", () => {
  it.each(LINES.map((c) => [c.name, c.steps] as const))("%s", (_, steps) => {
    steps.reduce((was, { said, does, line: expected, counts, reads }, at) => {
      const line = said ? heardOn(was, said, 0) : done(was, does!);
      const which = `step ${at + 1}`;
      if (counts !== undefined) expect(line !== was, `counts, ${which}`).toBe(counts);
      if (reads !== undefined) expect(isToRead(was, line, said!), `reads, ${which}`).toBe(reads);
      if (expected) expect(shown(line), which).toMatchObject(expected);
      if (expected?.turns) expect(shown(line).turns, which).toEqual(expected.turns);
      return line;
    }, SILENT);
  });

  it.each(WORDS)("takes %o for what it means for a message: %s", (said, type, why) => {
    const word = wordOf(said, "");
    expect([word?.type ?? null, word?.type === "refused" ? word.why : null]).toEqual([type, why]);
  });

  it.each(UNANSWERED.map((c) => [c.name, c] as const))("knows what nobody answered: %s", (_, { is, rows }) =>
    expect(lastUnanswered(rows.map(fromHub))?.message.id ?? null).toBe(is),
  );

  it("opens a line and sends a message", () => {
    expect(linePath(cases.path.agent)).toBe(cases.path.path);
    const { agent, session, frame, ...message } = cases.sent;
    expect(sentAs({ ...SILENT, session }, agent, message)).toEqual(frame);
  });
});

describe("a line to a workspace", () => {
  it("asks for no card, no channels and no charts, and names no token", () => {
    const query = new URL(linePath("a/b"), "https://hub.example.com").searchParams;
    expect([...query.keys()].sort()).toEqual(["accept", "agent_id", "channel", "desk", "resync", "rich"]);
  });

  it("connects to a thread on its own channel, and sends to it as the thread's", () => {
    expect(new URL(linePath("scout", "m1"), "https://hub.example.com").searchParams.get("channel")).toBe("desk:thread:m1");
    const context = [{ from: "You", text: "Look into it" }];
    expect(sentAs(CONNECTED, "scout", { id: ID, text: "Ship it", thread: "m1", context, ref: "r" })).toMatchObject({
      channel: "desk:thread:m1",
      desk: { place: { kind: "dm", thread: "m1" }, context },
    });
    expect(sentAs(CONNECTED, "scout", { id: ID, text: "Hi", ref: "r" })).toMatchObject({ channel: "desk", desk: { place: { kind: "dm" }, context: [] } });
  });

  it("has what a turn wrote for as long as it can be told", () => {
    const at = hears(CONNECTED, { type: "stream_start", turn_ref: "a" }, { type: "stream_delta", content: "Half", turn_ref: "a" });
    expect(liveIn(at).map((t) => t.text)).toEqual(["Half"]);
    const lost = lostLine(at);
    expect(liveIn(lost)).toEqual([]);
    expect(overIn(lost)).toEqual([]);
    expect(overIn(settledLine(lost))).toEqual(["a"]);
    expect(liveIn(hears(lost, { type: "turn_snapshot", text: "Half of it", turn_ref: "a" })).map((t) => t.text)).toEqual(["Half of it"]);
  });

  it("follows what an agent does by itself, turn after turn", () => {
    const said = hears(CONNECTED, { type: "turn_alive" }, { type: "stream_start" }, { type: "stream_delta", content: "One" });
    expect(liveIn(said).map((t) => t.text)).toEqual(["One"]);
    const over = hears(said, { type: "stream_end" });
    expect(liveIn(over)).toEqual([]);
    expect(liveIn(hears(over, { type: "stream_start" }, { type: "stream_delta", content: "Two" })).map((t) => t.text)).toEqual(["Two"]);
  });
});

describe("what may be a command", () => {
  it.each(["/new", " /status", "cmd: status", "CMD:help"])("is: %s", (text) => expect(mayBeCommand(text)).toBe(true));
  it.each(["/new", " /model gpt/5", "/config/a save", "cmd: status"])("reads as one: %s", (text) => expect(readsAsCommand(text)).toBe(true));
  it.each(["/etc/hosts looks wrong", "/config/app.toml looks wrong", "/ is full", "/tmp/", "and/or"])("doesn’t read as one: %s", (text) => expect(readsAsCommand(text)).toBe(false));
  it.each(["and/or", "What does cmd: do?", "1/2"])("isn’t: %s", (text) => expect(mayBeCommand(text)).toBe(false));
});

describe("a message nobody answered", () => {
  it("has the conversation gone on once the person said something else before its answer", () => {
    const answer = row({ id: "a", role: "assistant" });
    const next = row({ id: "n" });
    expect([[row({})], [row({}), answer], [row({}), answer, next]].map((all) => hasGoneOn(all, "r"))).toEqual([false, false, false]);
    expect([[row({}), next], [row({}), next, answer], [next]].map((all) => hasGoneOn(all, "r"))).toEqual([true, true, true]);
  });

  const settled = settledLine(CONNECTED);

  it("is the last one, once no turn can be running", () => {
    expect(unansweredIn([row({})], settled)).toMatchObject({ failed: false });
    expect(unansweredIn([row({})], CONNECTED)).toBeNull();
    expect(unansweredIn([row({})], hears(settled, { type: "typing", turn_ref: "a" }))).toBeNull();
    expect(unansweredIn([row({})], lostLine(settled))).toBeNull();
  });

  it("isn’t one with an answer, nor one that isn’t the person’s", () => {
    expect(unansweredIn([row({}), row({ id: "a", role: "assistant" })], settled)).toBeNull();
    expect(unansweredIn([row({ clientId: undefined })], settled)).toBeNull();
    expect(unansweredIn([row({ clientId: `dm:${ID}` })], settled)).toBeNull();
    expect(unansweredIn([row({ author: { kind: "overseer", id: "o", name: "O" } })], settled)).toBeNull();
  });

  it("isn’t one that is answered elsewhere", () => {
    expect(unansweredIn([row({ startsThread: true })], settled)).toBeNull();
    expect(unansweredIn([row({ moved: "work:x" })], settled)).toBeNull();
  });

  it.each([
    ["Use [REDACTED GITHUB_PAT] here", false],
    ["Pay •••• 5432", false],
    ["Pay the •invoice•", true],
  ])("can go again only as it was written: %s", (content, isWhole) => expect(unansweredIn([row({ content })], settled)).toMatchObject({ isWhole }));

  it("is known to have failed only where its workspace keeps that", () => {
    expect(unansweredIn([row({}), row({ id: "f", role: "system", status: "error" })], settled)).toMatchObject({ failed: true });
    expect(unansweredIn([row({}), row({ id: "n", role: "assistant", note: true })], settled)).toMatchObject({ failed: false });
  });
});

it("says what a message carries, as the spoken conversation does", () => {
  const { files, attachments } = cases.carried;
  expect(sentAs(CONNECTED, "scout", { id: ID, text: "", files, ref: "r" })).toMatchObject({ content: "", attachments });
  expect(sentAs(CONNECTED, "scout", { id: ID, text: "Hi", ref: "r" })).not.toHaveProperty("attachments");
});
