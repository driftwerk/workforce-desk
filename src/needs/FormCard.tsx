import { useState } from "react";
import type { FormGiven, FormQuestion } from "../hub/types";
import { settledAlready } from "../rooms/cards";
import { plainError } from "../ui/plainError";
import { Chips, QuestionRow } from "../ui/Questions";
import { ANSWER_CHARS, answeredCount, answersOf, givenOf, offers, picked, picking, saidOf, writing, written, type FormDraft, type Said } from "./form";

// A form the boss asks on one card: each question a row, answered with its
// options as chips or in your own words, and all of them sent together.

/** What you sent here, by form, for as long as Desk runs: a card drawn
 *  again says so at once. */
const sentHere = new Map<string, Said>();

const SETTLED = "Already answered.";

/** Form `id`'s `questions`, answered here and sent together by `send`;
 *  once answered, here or as its hub says (even while it shows), what each
 *  answer was. One set aside is dropped unanswered by `drop`, where given. */
export function FormCard({
  id,
  questions,
  connected,
  send,
  drop,
}: {
  id: string;
  questions: readonly FormQuestion[];
  /** Whether its hub can be reached to take the answers. */
  connected: boolean;
  send: (given: FormGiven[]) => Promise<unknown>;
  drop?: () => Promise<unknown>;
}) {
  const [draft, setDraft] = useState<FormDraft>({});
  const [mine, setMine] = useState<Said | null>(() => sentHere.get(id) ?? null);
  const sent = mine ?? answersOf(questions);
  const [settled, setSettled] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  if (settled) return <p className="faint small" role="status">{settled}</p>;
  if (sent) return <Answered questions={questions} said={sent} />;
  const given = givenOf(questions, draft);
  const answered = answeredCount(given);
  const act = async (run: () => Promise<unknown>, done: () => void) => {
    setBusy(true);
    setProblem(null);
    try {
      await run();
      done();
    } catch (e) {
      if (settledAlready(e)) setSettled(SETTLED);
      else setProblem(plainError(e));
    }
    setBusy(false);
  };
  const submit = () =>
    act(
      () => send(given),
      () => {
        const said = saidOf(given);
        sentHere.set(id, said);
        setMine(said);
      },
    );
  return (
    <div className="form-card">
      <ul className="dir-list">
        {questions.map((q) => (
          <QuestionRow
            key={q.key}
            question={q.question}
            answer={(by) =>
              !offers(q) ? (
                <input
                  className="form-words"
                  aria-labelledby={by}
                  placeholder="Your answer"
                  maxLength={ANSWER_CHARS}
                  value={written(draft, q)}
                  disabled={busy}
                  onChange={(e) => setDraft((d) => writing(d, q, e.target.value))}
                />
              ) : q.multi ? (
                <Chips many options={q.options.map(chip)} value={picked(draft, q)} offline={busy} aria-labelledby={by} onPick={(o) => setDraft((d) => picking(d, q, o))} />
              ) : (
                <Chips options={q.options.map(chip)} value={picked(draft, q)[0] ?? null} offline={busy} aria-labelledby={by} onPick={(o) => setDraft((d) => picking(d, q, o))} />
              )
            }
          >
            {q.multi && <span className="dir-note">Choose any of these.</span>}
          </QuestionRow>
        ))}
      </ul>
      <div className="dir-foot">
        <button type="button" className="btn btn-sm btn-signal" disabled={busy || !connected || answered === 0} onClick={() => void submit()}>
          {busy ? "Sending…" : "Send answers"}
        </button>
        <span className="dir-note">
          {answered} of {questions.length} answered{answered > 0 && answered < questions.length ? " · the rest go as not answered" : ""}
        </span>
        {drop && (
          <button type="button" className="link small" disabled={busy || !connected} onClick={() => void act(drop, () => setSettled("Dropped."))}>
            Drop
          </button>
        )}
      </div>
      {problem && (
        <p className="small state-blocked" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}

const chip = (o: string) => ({ key: o, label: o });

/** A form answered: each question with what its answer said. */
function Answered({ questions, said }: { questions: readonly FormQuestion[]; said: Said }) {
  return (
    <div className="form-card">
      <ul className="dir-list">
        {questions.map((q) => {
          const a = said.get(q.key) ?? null;
          return <QuestionRow key={q.key} question={q.question} answer={() => <span className={a ? "form-answer" : "form-answer faint"}>{a ?? "Not answered"}</span>} />;
        })}
      </ul>
      <p className="faint small" role="status">
        You answered.
      </p>
    </div>
  );
}
