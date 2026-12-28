import { describe, expect, it } from "vitest";
import type { FormQuestion } from "../hub/types";
import { answeredCount, answersOf, givenOf, picked, picking, saidOf, writing, type FormDraft } from "./form";

const REGION: FormQuestion = { key: "region", question: "Which region?", options: ["EU", "US"] };
const EXTRAS: FormQuestion = { key: "extras", question: "Which extras?", options: ["Alerts", "Backups", "Logs"], multi: true };
const NAME: FormQuestion = { key: "name", question: "What is it called?" };
const FORM = [REGION, EXTRAS, NAME];

describe("a form's answers", () => {
  it("take one option where a question takes one, the newest picked", () => {
    const d = picking(picking({}, REGION, "EU"), REGION, "US");
    expect(picked(d, REGION)).toEqual(["US"]);
  });

  it("take several where it takes them, in the order offered, and let one go when picked again", () => {
    const d = picking(picking(picking({}, EXTRAS, "Logs"), EXTRAS, "Alerts"), EXTRAS, "Backups");
    expect(picked(d, EXTRAS)).toEqual(["Alerts", "Backups", "Logs"]);
    expect(picked(picking(d, EXTRAS, "Backups"), EXTRAS)).toEqual(["Alerts", "Logs"]);
  });

  it("go to the hub by key in the form's order: a list for several, a blank for none, words trimmed", () => {
    const d: FormDraft = writing(picking(picking({}, EXTRAS, "Logs"), REGION, "EU"), NAME, "  Nightly export ");
    expect(givenOf(FORM, d)).toEqual([
      { key: "region", answer: "EU" },
      { key: "extras", answer: ["Logs"] },
      { key: "name", answer: "Nightly export" },
    ]);
    expect(givenOf(FORM, {})).toEqual([
      { key: "region", answer: "" },
      { key: "extras", answer: [] },
      { key: "name", answer: "" },
    ]);
  });

  it("count only the questions answered", () => {
    expect(answeredCount(givenOf(FORM, writing({}, NAME, "   ")))).toBe(0);
    expect(answeredCount(givenOf(FORM, picking(writing({}, NAME, "x"), EXTRAS, "Alerts")))).toBe(2);
  });

  it("say what each answer was, several as one line", () => {
    const said = saidOf(givenOf(FORM, picking(picking({}, EXTRAS, "Alerts"), EXTRAS, "Logs")));
    expect([...said]).toEqual([
      ["region", null],
      ["extras", "Alerts, Logs"],
      ["name", null],
    ]);
  });

  it("are read from the hub once it says the form was answered, and not before", () => {
    expect(answersOf(FORM)).toBeNull();
    expect([...answersOf([{ ...REGION, answer: "EU" }, EXTRAS, { ...NAME, answer: "" }])!]).toEqual([
      ["region", "EU"],
      ["extras", null],
      ["name", null],
    ]);
  });
});
