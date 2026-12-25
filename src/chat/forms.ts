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

/** A form in a message, at the lines from `from` up to `to` of it. */
export interface FormBlock {
  form: FormSpec;
  /** As the agent wrote it. */
  payload: Record<string, unknown>;
  from: number;
  to: number;
  /** How far in it stands, in a list. */
  indent: number;
}

const OPENS = /^((?:[ \t]*(?:>|[-*+](?=[ \t])|\d{1,9}[.)](?=[ \t])))*[ \t]*)(`{3,}|~{3,})[ \t]*([^\s`]*)([^`]*)$/;
const LISTED = /^[ \t>]*(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/;
/** What begins a block of HTML, which only a blank line ends. */
const HTML = /^ {0,3}<\/?(?:address|article|aside|blockquote|center|dd|details|dialog|div|dl|dt|fieldset|figcaption|figure|footer|form|h[1-6]|header|hr|iframe|legend|li|main|menu|nav|ol|p|section|summary|table|tbody|td|tfoot|th|thead|tr|ul)(?=[\s/>]|$)/i;

const blockOf = (payload: string, at: Pick<FormBlock, "from" | "to" | "indent">): FormBlock[] => {
  const written = parsePayload(payload);
  const form = validateForm(written);
  return form.ok ? [{ form: form.spec, payload: written as Record<string, unknown>, ...at }] : [];
};

/** The forms in a message, in order: a sample of one in code, or one in a
 *  block of HTML, isn't one. The last may be left open, as it is while it's
 *  said. */
export const formsIn = (text: string): FormBlock[] => {
  const lines = text.split(/\r?\n/);
  const found: FormBlock[] = [];
  let listed = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (HTML.test(line)) {
      while (i + 1 < lines.length && lines[i]!.trim() !== "") i++;
      continue;
    }
    if (LISTED.test(line)) listed = true;
    else if (/^\S/.test(line)) listed = false;
    const [, before = "", fence = "", word] = OPENS.exec(line) ?? [];
    const spaces = /^[ \t]*$/.test(before);
    if (!fence || (spaces && !listed && !/^ {0,3}$/.test(before))) continue;
    const nested = !spaces || (listed && before !== "");
    const inside = nested ? /^[ \t>]*/ : /^ {0,3}(?=[`~])/;
    const from = i;
    const body: string[] = [];
    let closed = false;
    while (!closed && ++i < lines.length) {
      const inner = lines[i]!.replace(inside, "");
      if (nested && /^[^ \t>]/.test(lines[i]!)) break;
      closed = inner.startsWith(fence) && inner.replaceAll(fence[0]!, "").trim() === "";
      if (!closed) body.push(inner);
    }
    const to = closed ? i + 1 : i;
    if (!closed) i--;
    if (word === "wf-form") found.push(...blockOf(body.join("\n"), { from, to, indent: listed ? before.length : 0 }));
  }
  return found;
};

/** Whether `answer` is what filling in `form` says: the form's name, and
 *  values for its fields alone. */
const answers = (form: FormSpec, { summary, values }: { summary: string; values: string }): boolean =>
  `${summary}\n`.startsWith(`Submitted "${form.title ?? "form"}"\n`) &&
  Object.keys(JSON.parse(values) as object).every((name) => form.fields.some((field) => field.name === name));

/** Which forms of each message that has any were answered, by the message's
 *  id and in their order, on whichever device: each answer in `messages`,
 *  oldest first, is to the last message before it with a form it fits that
 *  had none, and to the first such form there. */
export const formsAnswered = (messages: readonly Said[]): ReadonlyMap<string, readonly boolean[]> => {
  const asked: { form: FormSpec; done: boolean[]; n: number }[] = [];
  const all = new Map<string, boolean[]>();
  for (const { id, role, content } of messages) {
    const blocks = role === "assistant" && content.includes("wf-form") ? formsIn(content) : [];
    if (blocks.length) {
      const done = blocks.map(() => false);
      all.set(id, done);
      asked.push(...blocks.map(({ form }, n) => ({ form, done, n })));
    }
    const answer = role === "user" ? formAnswerParts(content) : null;
    const fits = answer ? asked.filter(({ form, done, n }) => !done[n] && answers(form, answer)) : [];
    const to = fits.find(({ done }) => done === fits.at(-1)!.done);
    if (to) to.done[to.n] = true;
  }
  return all;
};

/** Whether `m`, at `i`, sets an exercise you've answered: one you wrote after
 *  (at `lastYours`). Only exercises: a form you passed by stays fillable. */
export const exerciseAnswered = (m: Said, i: number, lastYours: number): boolean =>
  m.role === "assistant" && i < lastYours && m.content.includes("```wf-learn");
