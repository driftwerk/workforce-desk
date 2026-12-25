import { describe, expect, it } from "vitest";
import type { ChatMessage, ServerMessage } from "../../src/chat/types";
import { confirms, hasGoneOn, heardOn, isToRead, linePath, liveIn, lostLine, mayBeCommand, overIn, settledLine, SILENT, unansweredIn, wordOf, type Line } from "./line";

const FEATURES = ["desk.place", "desk.stream", "desk.queue", "desk.client_ids"];
const hears = (line: Line, ...said: Partial<ServerMessage>[]): Line => said.reduce<Line>((l, m) => heardOn(l, { session_id: "s", ...m } as ServerMessage, 0), line);
const CONNECTED = hears(SILENT, { type: "connected", features: FEATURES });
const ID = "3f0c1e2a-0000-4000-8000-000000000001";
const row = (over: Partial<ChatMessage>): ChatMessage => ({ id: "r", role: "user", content: "Hi", at: "", status: "complete", tools: [], clientId: ID, ...over });

describe("a line to a workspace", () => {
  it("asks for no card, no channels and no charts, and names no token", () => {
    const query = new URL(linePath("a/b"), "https://hub.example.com").searchParams;
    expect([...query.keys()].sort()).toEqual(["accept", "agent_id", "channel", "desk", "resync", "rich"]);
    expect(query.get("agent_id")).toBe("a/b");
  });

  it.each(FEATURES)("can’t say what became of a message without %s", (missing) => {
    expect(confirms(CONNECTED)).toBe(true);
    expect(confirms(hears(SILENT, { type: "connected", features: FEATURES.filter((f) => f !== missing) }))).toBe(false);
  });

  it.each([
    [{ type: "typing" }, null],
    [{ type: "stream_start" }, "begun"],
    [{ type: "error", content: "busy" }, "busy"],
    [{ type: "error", content: "a turn for this conversation is still running — cancel it or wait for it to finish" }, "busy"],
    [{ type: "error", content: "Server is shutting down — please reconnect" }, "lost"],
    [{ type: "error", content: "Failed to process message: a turn for this conversation is still running — cancel it or wait for it to finish (frees within ~840s)" }, "busy"],
    [{ type: "error", content: "Failed to process message: hub is shutting down — turn not started" }, "lost"],
    [{ type: "error", content: "hub is shutting down — turn not started" }, "lost"],
    [{ type: "error", content: "Failed to process message: the model said no" }, "refused"],
    [{ type: "error", content: "no" }, "refused"],
    [{ type: "turn_end" }, "ended"],
    [{ type: "turn_end", command: true }, "command"],
  ])("takes %o for what it means for a message", (said, word) => expect(wordOf(said, "")?.type ?? null).toBe(word));

  it("doesn’t know whether a turn runs once its connection is lost, until it says so or would have", () => {
    const at = hears(CONNECTED, { type: "stream_start", turn_ref: "a" }, { type: "stream_delta", content: "Half", turn_ref: "a" });
    expect(liveIn(at).map((t) => t.text)).toEqual(["Half"]);
    const lost = lostLine(at);
    expect(liveIn(lost)).toEqual([]);
    expect(overIn(lost)).toEqual([]);
    expect(overIn(settledLine(lost))).toEqual(["a"]);
    expect(liveIn(hears(lost, { type: "turn_snapshot", text: "Half of it", turn_ref: "a" })).map((t) => t.text)).toEqual(["Half of it"]);
    expect(liveIn(hears(at, { type: "resync" }))).toEqual([]);
  });

  it.each([
    ["another", ["typing", "turn_alive", "tool_start", "tool_end", "stream_start", "stream_delta", "stream_end", "message", "turn_snapshot", "compact_start", "rate_limited", "permission_prompt"]],
    [undefined, ["typing", "turn_alive", "tool_start", "tool_end", "stream_start", "stream_delta", "permission_prompt"]],
  ])("is another with each frame that shows a turn alive, so its silence begins anew: %s", (turn_ref, types) => {
    const at = hears(CONNECTED, { type: "turn_alive", turn_ref }, { type: "tool_start", content: "exec", turn_ref });
    for (const type of types) {
      const said = hears(at, { type, turn_ref });
      expect(said, type).not.toBe(at);
      expect(liveIn(said), type).toHaveLength(1);
    }
    expect(heardOn(at, { type: "pong" }, 0)).toBe(at);
  });

  it("takes nothing for its own that names neither a turn nor a conversation", () =>
    expect(heardOn(CONNECTED, { type: "stream_start" }, 0)).toBe(CONNECTED));

  it("follows what an agent does by itself, turn after turn", () => {
    const said = hears(CONNECTED, { type: "turn_alive" }, { type: "stream_start" }, { type: "stream_delta", content: "One" });
    expect(liveIn(said).map((t) => t.text)).toEqual(["One"]);
    const over = hears(said, { type: "stream_end" });
    expect(liveIn(over)).toEqual([]);
    expect(liveIn(hears(over, { type: "stream_start" }, { type: "stream_delta", content: "Two" })).map((t) => t.text)).toEqual(["Two"]);
  });

  it("has the conversation read when a turn gets to work and when it’s over, not for each word", () => {
    const reads = (was: Line, said: Partial<ServerMessage>): boolean => isToRead(was, hears(was, said), { session_id: "s", ...said } as ServerMessage);
    const asked = hears(CONNECTED, { type: "typing", turn_ref: "a" });
    expect(reads(CONNECTED, { type: "typing", turn_ref: "a" })).toBe(false);
    expect(reads(asked, { type: "tool_start", turn_ref: "a" })).toBe(true);
    const at = hears(asked, { type: "tool_start", turn_ref: "a" });
    expect(reads(at, { type: "stream_delta", content: "x", turn_ref: "a" })).toBe(false);
    expect(reads(at, { type: "turn_end", turn_ref: "a" })).toBe(true);
    expect(reads(at, { type: "message", content: "x" })).toBe(true);
    expect(reads(at, { type: "turn_end", turn_ref: "b" })).toBe(true);
    expect(reads(at, { type: "turn_end", turn_ref: "b", session_id: undefined })).toBe(false);
    expect(reads(at, { type: "error", content: "busy", turn_ref: "b" })).toBe(false);
    expect(isToRead(at, at, { type: "error", content: "of nobody" })).toBe(false);
  });
});

describe("what may be a command", () => {
  it.each(["/new", " /status", "cmd: status", "CMD:help"])("is: %s", (text) => expect(mayBeCommand(text)).toBe(true));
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
