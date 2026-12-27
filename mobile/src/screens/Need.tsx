import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { create } from "zustand";
import { since } from "../../../src/floor/time";
import type { FloorNeed as Asked } from "../../../src/floor/merge";
import type { Need, PendingApproval, ShownRequest } from "../../../src/hub/types";
import { backAt } from "../../../src/needs/words";
import { mayRunOn } from "../computers";
import { decide, useDialogOf, useLive, type Answered } from "../live";
import type { Computer } from "../native";
import { leaveNeed, push, showSession } from "../nav";
import { Still } from "../Still";
import { Bar, Button, Empty, Foot } from "../ui";
import { Questions } from "../Questions";
import { ReplyOptions, ReplyWords } from "../Replies";
import { ANSWERED_THERE, Beside, ItemAnswers, ItemWords, TakesComputer, Wake, type Giving } from "../ItemAnswers";
import { PlaceTrouble } from "../Place";
import { isReached, isWorkspace, nameAmong, usePlaces } from "../places";
import { allOn, answerTo, askedBy, asksInTerminal, askedOf, cameFrom, fieldsOf, kindOf, mayAskMore, nowAt, offersOf, phoneMayAllow, putOffBy, repliesTo, sameAsk, titleOf, tooLongHere, toneOf, wordsOf, type Waiting } from "../waiting";

/** What its page shows of what it asks, as it is. */
const valuesOf = (w: Waiting): string[] => (w.from === "list" ? [] : (w.need.request?.fields.map((f) => f.value) ?? (w.command ? [w.command] : [])));

/** What each thing asked when the person first saw its card, or last opened
 *  it, while the app runs. */
export const useSawAsking = create<Record<string, string>>(() => ({}));

/** `dialog`, or while that isn't known or its answer is on its way (`isHeld`),
 *  what it was, so that its answers stay where they are. */
const useSteady = (dialog: string | null | undefined, isHeld: boolean): string | null => {
  const [was, keep] = useState<string | null>(null);
  const isKnown = dialog !== undefined && !isHeld;
  useEffect(() => {
    if (isKnown) keep(dialog);
  }, [isKnown, dialog]);
  return isKnown ? dialog : was;
};

/** One thing waiting on the person, as it was when they opened it, and its
 *  answers. One that changes meanwhile is answered only once it's shown
 *  again as it is. */
export function NeedPage({ computer: id, need: needKey }: { computer: string; need: string }) {
  const places = usePlaces();
  const place = places.find((p) => p.id === id);
  const desk = useLive((s) => s.desks[id]);
  const how = useLive((s) => s.answers[`${id}/${needKey}`]);
  const [seen, see] = useState<Waiting>();
  const now = nowAt(needKey, seen, allOn(id, desk));
  useEffect(() => {
    if (!seen && now) see(now);
  }, [seen, now]);
  const shown = seen ?? now;
  const asking = useDialogOf(id, shown?.from === "floor" ? shown.need : undefined);
  const dialog = useSteady(asking, how?.state === "sending");
  const silent = useLive((s) => !!s.fresh[id]?.silent);
  const [at, asks] = [shown && `${id}/${shown.key}`, shown && askedOf(shown)];
  useEffect(() => {
    if (at && asks) useSawAsking.setState({ [at]: asks });
  }, [at, asks]);
  if (!place) return null;
  const name = nameAmong(place, places);
  if (!shown || (!now && how?.state !== "sending"))
    return (
      <main className="screen">
        <Bar title="Needs you" note={name} />
        <Empty title="This is settled">It no longer waits on you.</Empty>
      </main>
    );
  const changed = !!now && !sameAsk(shown, now);
  const giving: Giving = {
    busy: how?.state === "sending",
    away: !isReached(place),
    settle: (answer) =>
      void answer.then((done) => {
        if (done) leaveNeed(id, needKey);
      }),
  };
  const putOff = putOffBy(now ?? shown);
  const words = wordsOf(shown, valuesOf(shown));
  const replies = !changed && !isWorkspace(place) && !putOff && shown.from === "floor" && repliesTo(shown.need);
  return (
    <main className="screen footed">
      <Bar title={askedBy(shown)} note={name} />
      <PlaceTrouble place={place} />
      <div className="need-top">
        <span className="tag" data-tone={toneOf(shown)}>
          {kindOf(shown)}
        </span>
        <time>{putOff?.snoozedUntil ? `Back ${backAt(putOff.snoozedUntil)}` : `Waiting ${since(shown.since)}`}</time>
      </div>
      <h2 className="ask">{titleOf(shown)}</h2>
      {words && <p className="own-words">{words}</p>}
      {shown.from === "floor" ? <FloorNeed need={shown.need} command={shown.command} listed={!dialog && (!replies || (!isWorkspace(place) && !mayRunOn(place) && "session" in replies))} /> : <ItemWords item={shown.item} />}
      {how?.state === "failed" && (
        <p className="problem" role="alert">
          {how.why}
        </p>
      )}
      <Still className="answers" asks={askedOf(shown)}>
        {changed ? (
          <Foot>
            <p role="alert">This changed while you had it open.</p>
            <Button kind="main" onPress={() => see(now)}>
              Show it as it is now
            </Button>
          </Foot>
        ) : isWorkspace(place) ? (
          <TakesComputer inline={false}>{ANSWERED_THERE}</TakesComputer>
        ) : putOff ? (
          <Foot>
            <Wake computer={place} item={putOff} at={needKey} giving={giving} />
          </Foot>
        ) : dialog ? null : shown.from === "floor" ? (
          <FloorAnswers computer={place} need={shown.need} command={shown.command} at={needKey} how={how} giving={giving} />
        ) : (
          <ItemAnswers key={JSON.stringify(shown.item.choices)} computer={place} item={shown.item} at={needKey} how={how} giving={giving} />
        )}
      </Still>
      {dialog && asking === undefined && silent && (
        <p className="muted" role="status">
          Waiting to hear from {name}. You can answer once it’s there.
        </p>
      )}
      {dialog && !changed && !putOff && !isWorkspace(place) && shown.from === "floor" && (
        <Questions
          key={dialog}
          computer={place}
          session={shown.need.who.id}
          approval={dialog}
          title={titleOf(shown)}
          at={needKey}
          giving={{ ...giving, away: giving.away || asking === undefined }}
          note={shown.need.who.engine === "claude" && how?.state !== "failed" ? "What’s typed in its terminal stays there, unsent." : undefined}
          otherwise={<InWords computer={place} need={shown.need} />}
        >
          <FloorAnswers computer={place} need={shown.need} command={shown.command} at={needKey} how={how} giving={giving} beside />
        </Questions>
      )}
      {replies && shown.from === "floor" && <ReplyWords computer={place} need={shown.need} at={needKey} giving={giving} />}
    </main>
  );
}

/** What `need` asks, with its options `listed` where they aren't answers to
 *  give here. */
function FloorNeed({ need, command, listed }: { need: Need; command: string | null; listed: boolean }) {
  const from = cameFrom(need);
  return (
    <>
      {need.request ? <Request request={need.request} /> : command && <pre className="command">{command}</pre>}
      {need.why && <p className="muted">{need.why}</p>}
      {listed && !!need.options?.length && (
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

/** Whether everything above `foot`, which stays in view, has been on the
 *  screen since `shown` was. */
const useReadToEnd = (foot: RefObject<HTMLElement | null>, shown: string): boolean => {
  const [read, setRead] = useState<string | null>(null);
  useLayoutEffect(() => {
    const look = () => {
      const last = foot.current?.previousElementSibling ?? foot.current?.parentElement?.previousElementSibling;
      if (last && last.getBoundingClientRect().bottom <= foot.current!.getBoundingClientRect().top + 1) setRead(shown);
    };
    look();
    document.addEventListener("scroll", look, true);
    window.addEventListener("resize", look);
    return () => {
      document.removeEventListener("scroll", look, true);
      window.removeEventListener("resize", look);
    };
  }, [foot, shown]);
  return read === shown;
};

/** The longest command a card of the list shows whole. */
const CARD_LINE = 60;

/** Whether a card of the list shows all `need` asks: no request beyond one
 *  short command line, and nothing of it hidden. Else it is read first,
 *  on its own page. */
export const shownWhole = (need: Need, command: string | null): boolean => {
  const fields = need.request?.fields ?? [];
  const short = (v: string) => !v.includes("\n") && v.length <= CARD_LINE;
  return !need.request?.hidden && fields.every((f) => f.name === "command" && short(f.value)) && (command === null || short(command));
};

const IN_WORDS = "Stop it, then answer in your own words.";

/** How a question that a terminal shows is answered from the session's page. */
const InWords = ({ computer, need }: { computer: Computer; need: Need }) => (
  <>
    <TakesComputer inline={false}>{mayRunOn(computer) ? IN_WORDS : `Answer it in its terminal on ${computer.name}.`}</TakesComputer>
    <Button onPress={() => showSession(computer.id, need.who.id)}>Go to the session</Button>
  </>
);

/** Why it takes the computer, or its terminal, when allowing or answering
 *  it does. */
const onlyThere = (need: Need, computer: Computer, pending: PendingApproval | null | undefined, how: Answered | undefined): string | null => {
  if (how?.state === "useComputer") return how.why;
  const { name } = computer;
  const there = `Answer it in Desk on ${name}.`;
  if (repliesTo(need)) return null;
  if (asksInTerminal(need, pending) && mayRunOn(computer)) return IN_WORDS;
  if (need.answer.kind === "terminal" || (need.who.kind === "session" && (need.kind === "question" || !!need.options?.length)))
    return `Answer it in its terminal on ${name}.`;
  if (need.answer.kind === "reply" || need.options?.length) return there;
  if (tooLongHere(need)) return `This is too long to show here. ${there}`;
  if (mayAskMore(need, need.answer.at)) return `There may be more to this than shows here. Read it all, and allow it, in Desk on ${name}.`;
  return phoneMayAllow(need, need.answer.at) ? null : `Allowing this takes your computer. ${there}`;
};

/** The answers `need`, asking to run `command`, takes from the phone, each
 *  in one tap; `beside` those of its own that are given apart; `inline`, on a card of the list rather than its own page,
 *  where what the card couldn't show whole is allowed once read to the end. */
export function FloorAnswers({
  computer,
  need,
  command,
  at,
  how,
  giving,
  inline = false,
  beside = false,
}: {
  computer: Computer;
  need: Asked;
  command: string | null;
  at: string;
  how: Answered | undefined;
  giving: Giving;
  inline?: boolean;
  beside?: boolean;
}) {
  const pending = useLive((s) => s.desks[computer.id]?.sessions?.[need.who.id]?.pending);
  const dialog = useDialogOf(computer.id, need);
  const why = onlyThere(need, computer, pending, how);
  const offers = offersOf(need).filter((o) => !why || o.choice !== "allow");
  const asked = need.answer.kind === "decide" ? need.answer.at : null;
  const foot = useRef<HTMLElement>(null);
  const read = useReadToEnd(foot, need.request?.revision ?? "");
  const unread = !inline && !read && !shownWhole(need, command) && offers.some((o) => o.choice === "allow");
  const answers = (asked ? offers : []).map(({ choice, label }) => (
    <Button
      key={choice}
      kind={choice === "allow" ? "main" : "plain"}
      busy={giving.busy}
      disabled={giving.away || (choice === "allow" && unread)}
      onPress={() => asked && giving.settle(decide(computer.id, at, answerTo(need, asked, choice), choice))}
    >
      {label}
    </Button>
  ));
  if (beside) return answers.length > 0 && <Beside>{answers}</Beside>;
  if (dialog && inline)
    return (
      <Button kind="main" onPress={() => push({ page: "need", computer: computer.id, key: at })}>
        Answer it
      </Button>
    );
  return (
    <>
      {why && <TakesComputer inline={inline}>{why}</TakesComputer>}
      {repliesTo(need) && <ReplyOptions computer={computer} need={need} at={at} giving={giving} />}
      {why === IN_WORDS && !inline && <Button onPress={() => showSession(computer.id, need.who.id)}>Go to the session</Button>}
      {answers.length > 0 &&
        (inline ? (
          <Beside>{answers}</Beside>
        ) : (
          <Foot ref={foot}>
            {unread && <p className="muted">Read to the end to allow it.</p>}
            {answers}
          </Foot>
        ))}
    </>
  );
}
