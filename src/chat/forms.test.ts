import { describe, expect, it } from "vitest";

import { exerciseAnswered, formAnswer, formAnswerParts, formsAnswered, formsIn } from "./forms";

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

  const all = (messages: Parameters<typeof formsAnswered>[0]) => Object.fromEntries(formsAnswered(messages));

  it("finds a form answered later, whatever was said between", () => {
    const messages = [said("assistant", `Where to?\n\n${form("Trip", "city", "day")}`, "asked"), said("user", "One moment"), answer("Trip", { city: "Leeds" })];
    expect(all(messages)).toEqual({ asked: [true] });
  });

  it("leaves one passed by, answered before it was asked, or answered as another", () => {
    const messages = [answer("Trip", { city: "Leeds" }), said("assistant", form("Trip", "city"), "asked"), answer("Stay", { city: "Leeds" }), answer("Trip", { hotel: "Park" }), said("user", "Leeds")];
    expect(all(messages)).toEqual({ asked: [false] });
  });

  it("gives each answer to one form alone, when the same was asked twice", () => {
    const twice = [said("assistant", form("Trip", "city"), "first"), said("assistant", form("Trip", "city"), "second"), answer("Trip", { city: "Leeds" })];
    expect(all(twice)).toEqual({ first: [false], second: [true] });
    expect(all([...twice, answer("Trip", { city: "York" })])).toEqual({ first: [true], second: [true] });
  });

  it("tells the forms of one message apart", () => {
    const asked = said("assistant", `${form("Trip", "city")}\n\n${form("Stay", "hotel")}`, "asked");
    expect(all([asked, answer("Trip", { city: "Leeds" })])).toEqual({ asked: [true, false] });
  });

  it("takes two that are the same in one message in their order", () => {
    const asked = said("assistant", `${form("Trip", "city")}\n\n${form("Trip", "city")}`, "asked");
    expect(all([asked, answer("Trip", { city: "Leeds" })])).toEqual({ asked: [true, false] });
  });

  it("knows a form by its whole name, over more than one line too", () => {
    const asked = said("assistant", form("Trip\nnorth", "city"), "asked");
    expect(all([asked, answer("Trip", { city: "Leeds" })])).toEqual({ asked: [false] });
    expect(all([asked, answer("Trip\nnorth", { city: "Leeds" })])).toEqual({ asked: [true] });
  });
});

describe("formsIn", () => {
  const body = '{"title":"T","fields":[{"name":"a","type":"text"}]}';
  const found = (text: string) => formsIn(text).map(({ from, to, indent }) => ({ from, to, indent }));

  it("finds them however they are fenced, the last left open too", () => {
    expect(found(`Hi\n~~~wf-form\n${body}\n~~~\nBye\n\`\`\`\` wf-form\n${body}\n\`\`\`\`\n\`\`\`wf-form\n${body}`)).toEqual([
      { from: 1, to: 4, indent: 0 },
      { from: 5, to: 8, indent: 0 },
      { from: 8, to: 10, indent: 0 },
    ]);
  });

  it("finds them in a list or a quote", () => {
    expect(found(`- One\n  \`\`\`wf-form\n  ${body}\n  \`\`\`\n> \`\`\`wf-form\n> ${body}\n> \`\`\`\n1. \`\`\`wf-form\n   ${body}\nBye`).map((f) => [f.from, f.to])).toEqual([
      [1, 4],
      [4, 7],
      [7, 9],
    ]);
  });

  it("passes by one in indented code or a block of HTML, and finds the ones after", () => {
    const real = `\`\`\`wf-form\n${body}\n\`\`\``;
    const deep = `    \`\`\`wf-form\n    ${body}\n    \`\`\``;
    expect(found(`Like this:\n\n${deep}\n\n${real}`).map((f) => f.from)).toEqual([6]);
    expect(found(`<details>\n${real}\n</details>\n\n${real}`).map((f) => f.from)).toEqual([6]);
    expect(found(`1. One\n\n${deep}`).map((f) => f.indent)).toEqual([4]);
  });

  it("passes by a sample in a longer block of code, another block, and one that isn’t a form", () => {
    expect(found(`\`\`\`\`md\n\`\`\`wf-form\n${body}\n\`\`\`\n\`\`\`\`\n\`\`\`json\n${body}\n\`\`\`\n\`\`\`wf-form\n{"fields":[]}\n\`\`\``)).toEqual([]);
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
