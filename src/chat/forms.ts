import { parsePayload, validateForm, type FormSpec } from "@workforce/rich";
import type { ChatMessage } from "./types";

/** What a form you filled in says back to the agent that asked: its own
 *  summary of your answer, then the values as JSON. */
export const formAnswer = (summary: string, values: Record<string, unknown>): string =>
  `${summary}\n\n\`\`\`json\n${JSON.stringify(values, null, 2)}\n\`\`\``;

/** A message `formAnswer` wrote, split back into its summary and its values
 *  as written, so you read the summary and the values stay out of the way.
 *  Anything else (a message you typed with JSON in it) is `null`. */
export function formAnswerParts(text: string): { summary: string; values: string } | null {
  const m = /^([\s\S]*?\S)\n\n```json\n(\{[\s\S]*\})\n```\s*$/.exec(text);
  if (!m) return null;
  try {
    const values: unknown = JSON.parse(m[2]!);
    if (!values || typeof values !== "object" || Array.isArray(values)) return null;
  } catch {
    return null;
  }
  return { summary: m[1]!, values: m[2]! };
}

type Said = Pick<ChatMessage, "id" | "role" | "content">;

const FORM = /^ {0,3}(`{3,})wf-form[^\n]*\n([\s\S]*?)\n {0,3}\1`*[ \t]*$/gm;

const formsIn = (text: string): FormSpec[] =>
  [...text.matchAll(FORM)].flatMap(([, , payload]) => {
    const form = validateForm(parsePayload(payload!));
    return form.ok ? [form.spec] : [];
  });

/** Whether `answer` is what filling in `form` says: the form's name, and
 *  values for its fields alone. */
const answers = (form: FormSpec, answer: { summary: string; values: string }): boolean =>
  answer.summary.split("\n", 1)[0] === `Submitted "${form.title ?? "form"}"` &&
  Object.keys(JSON.parse(answer.values) as object).every((name) => form.fields.some((field) => field.name === name));

/** The messages of a conversation, oldest first, whose forms have all been
 *  answered in it, on whichever device: each answer is to the last form
 *  before it that it fits and that had none. */
export const formsAnswered = (messages: readonly Said[]): ReadonlySet<string> => {
  const open: { id: string; form: FormSpec }[] = [];
  const asked = new Set<string>();
  for (const { id, role, content } of messages) {
    if (role === "assistant")
      formsIn(content).forEach((form) => {
        open.push({ id, form });
        asked.add(id);
      });
    const answer = role === "user" ? formAnswerParts(content) : null;
    const to = answer ? open.findLastIndex(({ form }) => answers(form, answer)) : -1;
    if (to >= 0) open.splice(to, 1);
  }
  return new Set([...asked].filter((id) => !open.some((left) => left.id === id)));
};

/** Whether `m`, at `i`, sets an exercise you've answered: one you wrote after
 *  (at `lastYours`). Only exercises: a form you passed by stays fillable. */
export const exerciseAnswered = (m: Said, i: number, lastYours: number): boolean =>
  m.role === "assistant" && i < lastYours && m.content.includes("```wf-learn");
