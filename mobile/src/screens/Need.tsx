import { useEffect, useState } from "react";
import { since } from "../../../src/floor/time";
import type { Need, ShownRequest } from "../../../src/hub/types";
import { useComputer } from "../computers";
import { decide, useLive, type Answered } from "../live";
import type { Computer } from "../native";
import { leaveNeed } from "../nav";
import { Bar, Button, Empty, Foot, TroubleCard } from "../ui";
import { Beside, ItemAnswers, ItemWords, UseComputer, type Giving } from "../ItemAnswers";
import { answerTo, askedBy, cameFrom, fieldsOf, kindOf, mayAskMore, nowAt, offersOf, phoneMayAllow, sameAsk, titleOf, tooLongHere, toneOf, waitingOn, type Waiting } from "../waiting";

/** One thing waiting on the person, as it was when they opened it, and its
 *  answers. One that changes meanwhile is answered only once it's shown
 *  again as it is. */
export function NeedPage({ computer: id, need: needKey }: { computer: string; need: string }) {
  const computer = useComputer(id);
  const desk = useLive((s) => s.desks[id]);
  const how = useLive((s) => s.answers[`${id}/${needKey}`]);
  const [seen, see] = useState<Waiting>();
  const now = nowAt(needKey, seen, waitingOn(id, desk));
  useEffect(() => {
    if (!seen && now) see(now);
  }, [seen, now]);
  const shown = seen ?? now;
  if (!computer) return null;
  if (!shown || (!now && how?.state !== "sending"))
    return (
      <main className="screen">
        <Bar title="Needs you" note={computer.name} />
        <Empty title="This is settled">It no longer waits on you.</Empty>
      </main>
    );
  const changed = !!now && !sameAsk(shown, now);
  const giving: Giving = {
    busy: how?.state === "sending",
    away: computer.link !== "online",
    settle: (answer) =>
      void answer.then((done) => {
        if (done) leaveNeed(id, needKey);
      }),
  };
  return (
    <main className="screen footed">
      <Bar title={askedBy(shown)} note={computer.name} />
      <TroubleCard computer={computer} />
      <div className="need-top">
        <span className="tag" data-tone={toneOf(shown)}>
          {kindOf(shown)}
        </span>
        <time>Waiting {since(shown.since)}</time>
      </div>
      <h2 className="ask">{titleOf(shown)}</h2>
      {shown.from === "floor" ? <FloorNeed need={shown.need} command={shown.command} /> : <ItemWords item={shown.item} />}
      {how?.state === "failed" && (
        <p className="problem" role="alert">
          {how.why}
        </p>
      )}
      {changed ? (
        <Foot>
          <p role="alert">This changed while you had it open.</p>
          <Button kind="main" onPress={() => see(now)}>
            Show it as it is now
          </Button>
        </Foot>
      ) : shown.from === "floor" ? (
        <FloorAnswers computer={computer} need={shown.need} at={needKey} how={how} giving={giving} />
      ) : (
        <ItemAnswers key={JSON.stringify(shown.item.choices)} computer={computer} item={shown.item} at={needKey} giving={giving} />
      )}
    </main>
  );
}

function FloorNeed({ need, command }: { need: Need; command: string | null }) {
  const from = cameFrom(need);
  return (
    <>
      {need.request ? <Request request={need.request} /> : command && <pre className="command">{command}</pre>}
      {need.why && <p className="muted">{need.why}</p>}
      {!!need.options?.length && (
        <ul className="options">
          {need.options.map((o) => (
            <li key={o} className="card">
              {o}
            </li>
          ))}
        </ul>
      )}
      {need.chose && <p className="muted">It chose: {need.chose}</p>}
      {from && <p className="muted">From {from}</p>}
    </>
  );
}

function Request({ request }: { request: ShownRequest }) {
  const fields = fieldsOf(request);
  return (
    <>
      {fields.map(({ name, value }) => (
        <section key={name} className="field">
          {(fields.length > 1 || name !== "command") && <h3 className="heading">{name}</h3>}
          <pre className="command">{value}</pre>
        </section>
      ))}
      {request.cwd && <p className="muted">In {request.cwd}</p>}
      {request.hidden > 0 && <p className="muted">{request.hidden === 1 ? "A secret in it is hidden." : `${request.hidden} secrets in it are hidden.`}</p>}
    </>
  );
}

/** The longest command a card of the list shows whole, on its one line. */
const CARD_LINE = 60;

/** Whether a card of the list shows all `need` asks: no request beyond one
 *  short command line, and nothing of it hidden. Else it is read first,
 *  on its own page. */
export const shownWhole = (need: Need, command: string | null): boolean => {
  const fields = need.request?.fields ?? [];
  const short = (v: string) => !v.includes("\n") && v.length <= CARD_LINE;
  return !need.request?.hidden && fields.every((f) => f.name === "command" && short(f.value)) && (command === null || short(command));
};

/** Why it takes the computer, or its terminal, when allowing or answering
 *  it does. */
export const onlyThere = (need: Need, name: string, how: Answered | undefined): string | null => {
  if (how?.state === "useComputer") return how.why;
  const there = `Answer it in Desk on ${name}.`;
  if (need.answer.kind === "terminal" || (need.who.kind === "session" && (need.kind === "question" || !!need.options?.length)))
    return `Answer it in its terminal on ${name}.`;
  if (need.answer.kind === "reply" || need.options?.length) return there;
  if (tooLongHere(need)) return `This is too long to show here. ${there}`;
  if (mayAskMore(need, need.answer.at)) return `There may be more to this than shows here. Read it all, and allow it, in Desk on ${name}.`;
  return phoneMayAllow(need, need.answer.at) ? null : `Allowing this takes your computer. ${there}`;
};

/** The answers `need` takes from the phone, each in one tap; `inline`, on
 *  a card of the list rather than its own page. */
export function FloorAnswers({
  computer,
  need,
  at,
  how,
  giving,
  inline = false,
}: {
  computer: Computer;
  need: Need;
  at: string;
  how: Answered | undefined;
  giving: Giving;
  inline?: boolean;
}) {
  const why = onlyThere(need, computer.name, how);
  const offers = offersOf(need).filter((o) => !why || o.choice !== "allow");
  const { answer } = need;
  const Last = inline ? Beside : Foot;
  return (
    <>
      {why && (inline ? <p className="muted">{why}</p> : <UseComputer>{why}</UseComputer>)}
      {answer.kind === "decide" && offers.length > 0 && (
        <Last>
          {offers.map(({ choice, label }) => (
            <Button
              key={choice}
              kind={choice === "allow" ? "main" : "plain"}
              busy={giving.busy}
              disabled={giving.away}
              onPress={() => giving.settle(decide(computer.id, at, answerTo(need, answer.at, choice), choice))}
            >
              {label}
            </Button>
          ))}
        </Last>
      )}
    </>
  );
}
