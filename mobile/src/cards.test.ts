import { describe, expect, it } from "vitest";
import type { ChatMessage } from "../../src/chat/types";
import type { DeskExtras } from "../../src/hub/types";
import { cardsIn } from "./cards";

const NOW = Date.parse("2026-12-25T12:00:00Z");
const TODAY = "2026-12-25T09:00:00Z";
const says = (id: string, desk?: object, over: Partial<ChatMessage> = {}): ChatMessage => ({ id, role: "assistant", content: id, at: TODAY, status: "complete", tools: [], desk: desk as DeskExtras, ...over });
const wrote = (id: string): ChatMessage => says(id, undefined, { role: "user" });
const PLAN = { plan: { id: "p", revision: 1 } };
const UNDO = { decisions: [{ id: "d", text: "Told it to wait", undo: "undo" }] };
const ROUNDUP = { needsList: ["i"] };
const under = (...messages: ChatMessage[]) => [...cardsIn(messages, NOW)].map(([id, card]) => `${id}: ${typeof card === "string" ? card : card.item}`);

describe("where a card is dealt with", () => {
  it("stands under each plan since the person wrote, and once for what repeats", () => {
    expect(under(says("a", PLAN), says("b", UNDO), says("c", UNDO), says("d", ROUNDUP), says("e", ROUNDUP), says("f", PLAN))).toEqual(["a: computer", "e: needs", "f: computer"]);
    expect(under(says("b", UNDO), says("c", UNDO), says("d"))).toEqual(["c: computer"]);
  });

  it("stands under the last before the person wrote only while it’s recent", () => {
    expect(under(says("a", PLAN), says("b", PLAN), wrote("ok"))).toEqual(["b: computer"]);
    expect(under(says("a", PLAN, { at: "2026-10-01T09:00:00Z" }), wrote("ok"))).toEqual([]);
    expect(under(says("a", PLAN, { at: "2026-10-01T09:00:00Z" }))).toEqual(["a: computer"]);
  });

  it("always stands under what has no words", () => {
    expect(under(says("a", PLAN, { at: "2026-10-01T09:00:00Z", content: "" }), wrote("ok"))).toEqual(["a: computer"]);
  });

  it("is here for an item, under the last that asks it", () => {
    const asks = { item: { itemId: "i" } };
    expect(under(says("a", asks), says("b", asks), wrote("ok"))).toEqual(["b: i"]);
  });
});
