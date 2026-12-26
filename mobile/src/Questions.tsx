import { useEffect, useState, type ReactNode } from "react";
import type { DialogAnswer, DialogQuestion } from "../../src/hub/types";
import { Composer } from "./Composer";
import { mayRunOn } from "./computers";
import { said, unanswered } from "./errors";
import { TakesComputer, type Giving } from "./ItemAnswers";
import { answerDialog, readDialog } from "./live";
import type { Computer } from "./native";
import { Still } from "./Still";
import { draftAt, draftTell, mayNotRun, useTells, wordsAt } from "./tell";
import { Button, Foot } from "./ui";

/** What a session's dialog asks: `null` until it's read, or why it isn't, and
 *  whether it may be yet. */
type Asked = readonly DialogQuestion[] | { why: string; retry: boolean } | null;

const isGiven = ({ options, text }: DialogAnswer): boolean => options.length > 0 || text.trim() !== "";

/** `was` with option `at` of `q` picked, or let go of; one that takes a
 *  single answer has that alone. */
const picking = (q: DialogQuestion, was: readonly number[], at: number): number[] => {
  if (!q.many) return [at];
  return was.includes(at) ? was.filter((o) => o !== at) : [...was, at].sort((a, b) => a - b);
};

/** All that a session's terminal asks as `approval`, `title` its heading, and
 *  the person's answers: a single question's option in one tap, several with
 *  their own button; `note`, what to know of answering here; `children`, what
 *  else can be done of it. `otherwise`, where this can't be done here. */
export function Questions({
  computer,
  session,
  approval,
  title,
  at,
  giving,
  note,
  otherwise,
  children,
}: {
  computer: Computer;
  session: string;
  approval: string;
  title: string;
  at: string;
  giving: Giving;
  note?: string | undefined;
  otherwise: ReactNode;
  children: ReactNode;
}) {
  const [asked, setAsked] = useState<Asked>(null);
  const [picks, setPicks] = useState<Readonly<Record<number, readonly number[]>>>({});
  const drafts = useTells((s) => s.drafts);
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

  if (asked === null)
    return (
      <Still className="answers" asks={approval}>
        <p className="muted">{away ? "" : "Getting all of what it asks…"}</p>
        {children}
      </Still>
    );
  if ("why" in asked)
    return (
      <Still className="answers" asks={approval}>
        <p className="muted">{asked.why}</p>
        {asked.retry ? <Button onPress={() => setTries(tries + 1)}>Try again</Button> : otherwise}
        {children}
      </Still>
    );
  const mayWrite = mayRunOn(computer);
  const refs = asked.map((_, i) => wordsAt(computer.id, session, approval, i));
  const words = refs.map((ref) => (mayWrite ? draftAt(drafts, ref).text : ""));
  const isLeftOut = asked.map((q, i) => !q.many && !!picks[i]?.length && words[i]!.trim() !== "");
  const given = asked.map((_, i): DialogAnswer => ({ options: [...(picks[i] ?? [])], text: isLeftOut[i] ? "" : words[i]! }));
  const pick = (i: number, n: number): void => setPicks((was) => ({ ...was, [i]: picking(asked[i]!, was[i] ?? [], n) }));
  const goByWords = (i: number, text: string): void => {
    if (!asked[i]!.many && text.trim()) setPicks((was) => ({ ...was, [i]: [] }));
  };
  const write = (i: number, text: string): void => {
    draftTell(refs[i]!, text);
    goByWords(i, text);
  };
  const give = (all: readonly DialogAnswer[]): void =>
    giving.settle(
      answerDialog(computer.id, at, session, approval, all).then((done) => {
        if (done) refs.forEach((ref) => draftTell(ref, ""));
        return done;
      }),
    );
  const [only] = asked.length === 1 && !asked[0]!.many ? asked : [];
  const takesWords = !mayWrite && asked.some((q) => q.options.length === 0);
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
                    disabled={away || busy || takesWords}
                    aria-busy={busy}
                    onClick={() => (only ? give([{ options: [n], text: "" }]) : pick(i, n))}
                  >
                    <b>{o.label}</b>
                    {o.description && <span className="muted">{o.description}</span>}
                  </button>
                ))}
              </div>
            )}
            {!only && q.other && mayWrite && (
              <textarea
                className={isLeftOut[i] ? "left-out" : undefined}
                aria-label={q.options.length ? "Or say something else" : "Your answer"}
                placeholder={q.options.length ? "Or say something else" : "Your answer"}
                rows={1}
                maxLength={20_000}
                disabled={away || busy}
                value={words[i]}
                onFocus={() => goByWords(i, words[i]!)}
                onChange={(e) => write(i, e.target.value)}
              />
            )}
            {isLeftOut[i] && <p className="muted">Not sent while an option is picked</p>}
          </section>
        ))}
        {takesWords ? (
          <TakesComputer inline={false}>{`It takes an answer in words, which this phone may not give. Answer it in its terminal on ${computer.name}.`}</TakesComputer>
        ) : (
          !mayWrite && asked.some((q) => q.other) && <TakesComputer inline>{mayNotRun(computer.name)}</TakesComputer>
        )}
        {children}
        {note && !takesWords && <p className="muted">{note}</p>}
        {!only && !takesWords && (
          <Foot>
            <Button kind="main" busy={busy} disabled={away || !given.every(isGiven)} onPress={() => give(given)}>
              Send
            </Button>
          </Foot>
        )}
      </Still>
      {only?.other && mayWrite && (
        <Foot>
          <Composer label={only.options.length ? "Or say something else" : "Your answer"} text={words[0]!} holds={away} locked={busy} onText={(text) => write(0, text)} onSend={() => give([{ options: [], text: words[0]! }])} />
        </Foot>
      )}
    </>
  );
}
