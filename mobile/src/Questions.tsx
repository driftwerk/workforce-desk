import { useEffect, useState, type ReactNode } from "react";
import type { DialogAnswer, DialogQuestion } from "../../src/hub/types";
import { Composer } from "./Composer";
import { mayRunOn } from "./computers";
import { said, unanswered } from "./errors";
import { TakesComputer, type Giving } from "./ItemAnswers";
import { answerDialog, readDialog } from "./live";
import type { Computer } from "./native";
import { Still } from "./Still";
import { mayNotRun } from "./tell";
import { Button, Foot } from "./ui";

/** What a session's dialog asks: `null` until it's read, or why it isn't, and
 *  whether it may be yet. */
type Asked = readonly DialogQuestion[] | { why: string; retry: boolean } | null;

const NOTHING: DialogAnswer = { options: [], text: "" };

const isGiven = ({ options, text }: DialogAnswer): boolean => options.length > 0 || text.trim() !== "";

/** `was` with option `at` of `q` picked, or let go of; one that takes a
 *  single answer has that alone. */
const picking = (q: DialogQuestion, was: DialogAnswer, at: number): DialogAnswer => {
  if (!q.many) return { options: [at], text: "" };
  const options = was.options.includes(at) ? was.options.filter((o) => o !== at) : [...was.options, at].sort((a, b) => a - b);
  return { ...was, options };
};

const writing = (q: DialogQuestion, was: DialogAnswer, text: string): DialogAnswer => ({ options: q.many || !text.trim() ? was.options : [], text });

/** All that a session's terminal asks as `approval`, `title` its heading, and
 *  the person's answers: a single question's option in one tap, several with
 *  their own button. `otherwise`, where this can't be done here. */
export function Questions({
  computer,
  session,
  approval,
  title,
  at,
  giving,
  otherwise,
}: {
  computer: Computer;
  session: string;
  approval: string;
  title: string;
  at: string;
  giving: Giving;
  otherwise: ReactNode;
}) {
  const [asked, setAsked] = useState<Asked>(null);
  const [answers, setAnswers] = useState<readonly DialogAnswer[]>([]);
  const [tries, setTries] = useState(0);
  const { away, busy } = giving;
  useEffect(() => {
    if (away) return;
    let isOver = false;
    readDialog(computer, session, approval).then(
      (questions) => !isOver && setAsked(questions),
      (e: unknown) => !isOver && setAsked((was) => (was && !("why" in was) ? was : { why: said(e), retry: unanswered(e) })),
    );
    return () => {
      isOver = true;
    };
  }, [computer.id, session, approval, away, tries]);

  if (asked === null) return <p className="muted">{away ? "" : "Getting all of what it asks…"}</p>;
  if ("why" in asked)
    return (
      <>
        <p className="muted">{asked.why}</p>
        {asked.retry ? <Button onPress={() => setTries(tries + 1)}>Try again</Button> : otherwise}
      </>
    );
  const mayWrite = mayRunOn(computer);
  const given = asked.map((_, i) => answers[i] ?? NOTHING);
  const change = (i: number, next: (was: DialogAnswer) => DialogAnswer): void =>
    setAnswers((answers) => asked.map((_, n) => (n === i ? next(answers[n] ?? NOTHING) : (answers[n] ?? NOTHING))));
  const give = (all: readonly DialogAnswer[]): void => giving.settle(answerDialog(computer.id, at, session, approval, all));
  const [only] = asked.length === 1 && !asked[0]!.many ? asked : [];
  return (
    <>
      <Still className="answers" asks={approval}>
        {asked.map((q, i) => (
          <section key={i} className="field" aria-label={q.question}>
            {q.question !== title && <h3 className="ask-too">{q.question}</h3>}
            {q.many && <p className="muted">Choose any of these.</p>}
            {q.options.length > 0 && (
              <div className="choices" role="group" aria-label="Your answer">
                {q.options.map((o, n) => (
                  <button
                    key={n}
                    type="button"
                    className="card choice"
                    aria-pressed={only ? undefined : given[i]!.options.includes(n)}
                    disabled={away || busy}
                    aria-busy={busy}
                    onClick={() => (only ? give([{ options: [n], text: "" }]) : change(i, (was) => picking(q, was, n)))}
                  >
                    <b>{o.label}</b>
                    {o.description && <span className="muted">{o.description}</span>}
                  </button>
                ))}
              </div>
            )}
            {!only && q.other && mayWrite && (
              <textarea
                aria-label={q.options.length ? "Or say something else" : "Your answer"}
                placeholder={q.options.length ? "Or say something else" : "Your answer"}
                rows={1}
                maxLength={20_000}
                disabled={busy}
                value={given[i]!.text}
                onChange={(e) => change(i, (was) => writing(q, was, e.target.value))}
              />
            )}
          </section>
        ))}
        {!mayWrite && asked.some((q) => q.other) && <TakesComputer inline>{mayNotRun(computer.name)}</TakesComputer>}
        {!only && (
          <Foot>
            <Button kind="main" busy={busy} disabled={away || !given.every(isGiven)} onPress={() => give(given)}>
              Send
            </Button>
          </Foot>
        )}
      </Still>
      {only?.other && mayWrite && !away && !busy && (
        <Foot>
          <Composer
            label={only.options.length ? "Or say something else" : "Your answer"}
            text={given[0]!.text}
            onText={(text) => change(0, () => ({ options: [], text }))}
            onSend={() => give([{ options: [], text: given[0]!.text }])}
          />
        </Foot>
      )}
    </>
  );
}
