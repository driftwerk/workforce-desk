import { describe, expect, it } from "vitest";

import { formAnswer, formAnswerParts } from "./forms";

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
