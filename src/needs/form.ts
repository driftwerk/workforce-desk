import type { FormGiven, FormQuestion } from "../hub/types";

// A form the boss asks on one card: what you have given it so far, and
// what goes to its hub, all its answers together, by each question's key.

/** What you have given a form so far, by question key: the options picked,
 *  or your own words. */
export type FormDraft = Readonly<Record<string, readonly string[] | string>>;

/** The most characters an answer of your own words has, as its hub keeps. */
export const ANSWER_CHARS = 600;

/** Whether `q` offers answers to pick, rather than taking your words. */
export const offers = (q: FormQuestion): q is FormQuestion & { options: string[] } => (q.options?.length ?? 0) > 0;

const picksIn = (draft: FormDraft, key: string): readonly string[] => {
  const d = draft[key];
  return Array.isArray(d) ? d : [];
};

/** The options of `q` picked in `draft`. */
export const picked = (draft: FormDraft, q: FormQuestion): readonly string[] => picksIn(draft, q.key);

/** `draft` with `option` of `q` picked; let go of again where `q` takes
 *  several, which keep the order `q` offers them in, each once. */
export const picking = (draft: FormDraft, q: FormQuestion, option: string): FormDraft => {
  const was = picksIn(draft, q.key);
  const now = !q.multi ? [option] : [...new Set(q.options)].filter((o) => (o === option ? !was.includes(o) : was.includes(o)));
  return { ...draft, [q.key]: now };
};

/** `draft` with `text` as your words to `q`. */
export const writing = (draft: FormDraft, q: FormQuestion, text: string): FormDraft => ({ ...draft, [q.key]: text });

/** The words `draft` holds for `q`. */
export const written = (draft: FormDraft, q: FormQuestion): string => {
  const d = draft[q.key];
  return typeof d === "string" ? d : "";
};

/** The answer `draft` gives `q`: every option picked where it takes
 *  several, the one picked where it takes one, else your words; blank
 *  where none is given. */
const answerTo = (draft: FormDraft, q: FormQuestion): string | string[] => {
  if (!offers(q)) return written(draft, q).trim();
  const picks = [...picked(draft, q)];
  return q.multi ? picks : (picks[0] ?? "");
};

const isGiven = (a: string | string[]): boolean => (Array.isArray(a) ? a.length > 0 : a !== "");

/** Every question's answer in `draft`, in the form's order, as its hub
 *  takes them. */
export const givenOf = (questions: readonly FormQuestion[], draft: FormDraft): FormGiven[] => questions.map((q) => ({ key: q.key, answer: answerTo(draft, q) }));

/** How many of `given` say something. */
export const answeredCount = (given: readonly FormGiven[]): number => given.filter((g) => isGiven(g.answer)).length;

/** What each question's answer says, by key, null where none was given. */
export type Said = ReadonlyMap<string, string | null>;

/** What `given` says, by key. */
export const saidOf = (given: readonly FormGiven[]): Said =>
  new Map(given.map((g) => [g.key, isGiven(g.answer) ? (Array.isArray(g.answer) ? g.answer.join(", ") : g.answer) : null]));

/** What a form's answers say once its hub read them: null while it isn't
 *  answered. */
export const answersOf = (questions: readonly FormQuestion[]): Said | null =>
  questions.some((q) => q.answer) ? new Map(questions.map((q) => [q.key, q.answer || null])) : null;
