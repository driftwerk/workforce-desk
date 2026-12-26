import { useEffect } from "react";
import type { FloorNeed } from "../../src/floor/merge";
import { Composer } from "./Composer";
import { mayRunOn } from "./computers";
import { Beside, TakesComputer, type Giving } from "./ItemAnswers";
import { keyOf } from "./keys";
import { answerAsk, dismissAsk, useLive } from "./live";
import type { Computer } from "./native";
import { showSession } from "./nav";
import { askedRef, draftAt, draftTell, isAnswered, mayNotRun, readLine, tell, useTells } from "./tell";
import { Button, Foot } from "./ui";
import { isAsked, repliesTo } from "./waiting";

interface Asked {
  computer: Computer;
  need: FloorNeed;
  /** Its key in what waits on the person. */
  at: string;
  giving: Giving;
}

/** Answers `need` with `text`: whether it was taken, once that is known. What
 *  a session itself is told shows in its conversation, and is seen to from
 *  there. */
const reply = ({ computer, need, at, giving }: Asked, text: string): void => {
  const to = repliesTo(need)!;
  const ref = askedRef(computer.id, need);
  if ("session" in to) {
    void tell(keyOf(computer.id, to.session), text, ref);
    draftTell(ref, "");
    return showSession(computer.id, to.session);
  }
  giving.settle(
    answerAsk(computer.id, at, to.ask, text).then((done) => {
      if (done) draftTell(ref, "");
      return done;
    }),
  );
};

/** The answers a session's question offers, each given in one tap, and
 *  leaving it unanswered. */
export function ReplyOptions(asked: Asked) {
  const { computer, need, at, giving } = asked;
  const to = repliesTo(need)!;
  const isAsking = useLive((s) => s.desks[computer.id]?.sessions?.[need.who.id]?.state === "asking");
  const isGiven = useTells((s) => isAnswered(s, askedRef(computer.id, need)));
  const isLonger = useTells((s) => "ask" in to && !!s.longer[keyOf(computer.id, need.who.id)]?.includes(to.ask));
  const [away, session] = [giving.away, need.who.id];
  useEffect(() => {
    if (!away) void readLine(keyOf(computer.id, session));
  }, [computer.id, session, away]);
  if ("session" in to && !mayRunOn(computer)) return <TakesComputer inline>{mayNotRun(computer.name)}</TakesComputer>;
  if (!isAsked(need)) return null;
  return (
    <>
      {isLonger && <p className="muted">There’s more to this question. Read all of it in Desk on {computer.name}.</p>}
      {!!need.options?.length && (
        <div className="choices" role="group" aria-label="Your answer">
          {need.options.map((o) => (
            <button key={o} type="button" className="card choice" disabled={giving.away || giving.busy || isGiven} aria-busy={giving.busy} onClick={() => reply(asked, o)}>
              <b>{o}</b>
            </button>
          ))}
        </div>
      )}
      {("ask" in to || isAsking) && (
        <Beside>
          <Button busy={giving.busy} disabled={giving.away || isGiven} onPress={() => giving.settle(dismissAsk(computer.id, at, need))}>
            Dismiss
          </Button>
        </Beside>
      )}
    </>
  );
}

/** Where the person answers a session's question in their own words: only
 *  Send gives them. */
export function ReplyWords(asked: Asked) {
  const { computer, need, giving } = asked;
  const ref = askedRef(computer.id, need);
  const text = useTells((s) => draftAt(s.drafts, ref).text);
  const isGiven = useTells((s) => isAnswered(s, ref));
  if (!mayRunOn(computer)) return "ask" in repliesTo(need)! ? <TakesComputer inline>{mayNotRun(computer.name)}</TakesComputer> : null;
  if (giving.away || giving.busy || isGiven) return null;
  return (
    <Foot>
      <Composer label={need.options?.length ? "Or say something else" : "Your answer"} text={text} onText={(words) => draftTell(ref, words)} onSend={() => reply(asked, text)} />
    </Foot>
  );
}
