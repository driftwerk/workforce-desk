import { describe, expect, it } from "vitest";
import type { ChatMessage } from "../chat/types";
import { answersByAnchor, answersTo, byName, isAnswerRow, isNamed, repliesOf, withAnswers } from "./answers";

const msg = (id: string, over: Partial<ChatMessage> = {}): ChatMessage => ({ id, role: "assistant", content: `said ${id}`, at: "2026-12-26T10:00:00Z", status: "complete", tools: [], ...over });
const answer = (id: string, to: string, at = "2026-12-26T10:00:00Z") => msg(id, { told: true, replyTo: to, at });

describe("a helper's answers in main", () => {
  it("are its words to you replying to a message, never an ordinary answer or yours", () => {
    expect(isAnswerRow(answer("a", "row-1"))).toBe(true);
    expect(isAnswerRow(msg("b", { replyTo: "row-1" }))).toBe(false);
    expect(isAnswerRow(msg("c", { told: true }))).toBe(false);
    expect(isAnswerRow(msg("d", { role: "user", told: true, replyTo: "row-1" }))).toBe(false);
  });

  it("are found under the message's id or Desk's own, oldest first", () => {
    const by = answersByAnchor([answer("a", "row-1"), msg("x"), answer("b", "client-1"), answer("c", "row-1"), answer("d", "row-2")]);
    expect(answersTo(by, { id: "row-1", clientId: "client-1" }).map((m) => m.id)).toEqual(["a", "c", "b"]);
    expect(answersTo(by, { id: "row-2" }).map((m) => m.id)).toEqual(["d"]);
    expect(answersTo(by, { id: "row-1", clientId: "row-1" }).map((m) => m.id)).toEqual(["a", "c"]);
  });

  it("go among a thread's replies by time, each once", () => {
    const replies = [msg("r1", { at: "2026-12-26T10:00:00Z" }), msg("r2", { at: "2026-12-26T10:10:00Z" })];
    const answers = [answer("a1", "row-1", "2026-12-26T10:05:00Z"), answer("a2", "row-1", "2026-12-26T10:20:00Z"), msg("r2", { at: "2026-12-26T10:10:00Z" })];
    expect(withAnswers(replies, answers).map((m) => m.id)).toEqual(["r1", "a1", "r2", "a2"]);
    expect(withAnswers(replies, [])).toEqual(replies);
    expect(withAnswers(replies, [...answers, answers[0]!]).map((m) => m.id)).toEqual(["r1", "a1", "r2", "a2"]);
  });

});

describe("a message's names", () => {
  it("are its hub's id and Desk's own", () => {
    const m = msg("h-1", { clientId: "c-1" });
    expect(isNamed(m, "h-1") && isNamed(m, "c-1")).toBe(true);
    expect(isNamed(m, "other")).toBe(false);
    expect(byName([m, msg("h-2")]).get("c-1")).toBe(m);
    expect([...byName([m, msg("h-2")]).keys()]).toEqual(["c-1", "h-1", "h-2"]);
  });
});

describe("a thread's reply count", () => {
  it("is the hub's where its listing counts main's answers, else those answers too", () => {
    expect(repliesOf(3, 1, true)).toBe(3);
    expect(repliesOf(2, 1, false)).toBe(3);
  });
});
