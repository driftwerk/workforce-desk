import { describe, expect, it } from "vitest";

import { exerciseAnswered, formAnswer, formAnswerParts, formsAnswered } from "./forms";

describe("formAnswerParts", () => {
  it("splits a form's answer into its summary and its values", () => {
    const values = { exercise: "cloze", right: 1, total: 3, gaps: ["vou ✓", "comer → de"] };
    const text = formAnswer("Fill the gap: 1 of 3 right.", values);
    expect(formAnswerParts(text)).toEqual({ summary: "Fill the gap: 1 of 3 right.", values: JSON.stringify(values, null, 2) });
  });

  it("leaves a typed message alone, JSON or not", () => {
    expect(formAnswerParts("Olá, Sarah!")).toBeNull();
    expect(formAnswerParts("Here:\n\n```json\nnot json\n```")).toBeNull();
    expect(formAnswerParts("A list:\n\n```json\n[1, 2]\n```")).toBeNull();
    expect(formAnswerParts("```json\n{}\n```")).toBeNull();
  });
});

describe("formsAnswered", () => {
  let next = 0;
  const said = (role: "user" | "assistant", content: string, id = `m${next++}`) => ({ id, role, content });
  const form = (title: string, ...names: string[]) =>
    `\`\`\`wf-form\n${JSON.stringify({ title, fields: names.map((name) => ({ name, label: name, type: "text" })) })}\n\`\`\``;
  const answer = (title: string, values: Record<string, unknown>) => said("user", formAnswer(`Submitted "${title}"\n- a: b`, values));

  it("finds a form answered later, whatever was said between", () => {
    const messages = [said("assistant", `Where to?\n\n${form("Trip", "city", "day")}`, "asked"), said("user", "One moment"), answer("Trip", { city: "Leeds" })];
    expect([...formsAnswered(messages)]).toEqual(["asked"]);
  });

  it("leaves one passed by, answered before it was asked, or answered as another", () => {
    const messages = [answer("Trip", { city: "Leeds" }), said("assistant", form("Trip", "city")), answer("Stay", { city: "Leeds" }), answer("Trip", { hotel: "Park" }), said("user", "Leeds")];
    expect(formsAnswered(messages).size).toBe(0);
  });

  it("gives each answer to one form alone, when the same was asked twice", () => {
    const twice = [said("assistant", form("Trip", "city"), "first"), said("assistant", form("Trip", "city"), "second"), answer("Trip", { city: "Leeds" })];
    expect([...formsAnswered(twice)]).toEqual(["second"]);
    expect([...formsAnswered([...twice, answer("Trip", { city: "York" })])]).toEqual(["first", "second"]);
  });

  it("counts a message with two forms once both are answered", () => {
    const asked = said("assistant", `${form("Trip", "city")}\n\n${form("Stay", "hotel")}`, "asked");
    const trip = answer("Trip", { city: "Leeds" });
    expect(formsAnswered([asked, trip]).size).toBe(0);
    expect([...formsAnswered([asked, trip, answer("Stay", { hotel: "Park" })])]).toEqual(["asked"]);
  });
});

describe("exerciseAnswered", () => {
  const said = (role: "user" | "assistant", content: string) => ({ id: content, role, content });
  const quiz = said("assistant", 'Vamos lá!\n\n```wf-learn\n{"kind":"quiz"}\n```');

  it("locks an exercise once you've written after it, and nothing else", () => {
    expect(exerciseAnswered(quiz, 0, 1)).toBe(true);
    expect(exerciseAnswered(quiz, 1, 0)).toBe(false);
    expect(exerciseAnswered(said("assistant", '```wf-form\n{"fields":[]}\n```'), 0, 1)).toBe(false);
    expect(exerciseAnswered(said("user", "```wf-learn"), 0, 1)).toBe(false);
  });
});
