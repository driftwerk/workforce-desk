import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { since } from "../../../src/floor/time";
import type { Need, ShownRequest } from "../../../src/hub/types";
import type { Need as Item, NeedAct } from "../../../src/needs/api";
import { useComputer } from "../computers";
import { actOn, decide, useLive, type Answered } from "../live";
import type { Computer } from "../native";
import { leaveNeed } from "../nav";
import { Bar, Button, Empty, Foot, TroubleCard } from "../ui";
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

/** What stands in the way of an answer, and what follows one. */
interface Giving {
  busy: boolean;
  away: boolean;
  settle: (answer: Promise<boolean>) => void;
}

const UseComputer = ({ children }: { children: ReactNode }) => (
  <section className="card">
    <p>{children}</p>
  </section>
);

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

/** Whether everything above `foot`, which stays in view, has been on the
 *  screen since `shown` was. */
const useReadToEnd = (foot: RefObject<HTMLElement | null>, shown: string): boolean => {
  const [read, setRead] = useState<string | null>(null);
  useLayoutEffect(() => {
    const look = () => {
      const last = foot.current?.previousElementSibling;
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

/** Why it takes the computer, when allowing or answering it does. */
const onlyThere = (need: Need, name: string, how: Answered | undefined): string | null => {
  if (how?.state === "useComputer") return how.why;
  const there = `Answer it in Desk on ${name}.`;
  if (need.answer.kind === "terminal") return `This is asked in the session’s own terminal. ${there}`;
  if (need.answer.kind === "reply" || need.options?.length) return there;
  if (tooLongHere(need)) return `This is too long to show here. ${there}`;
  if (mayAskMore(need, need.answer.at)) return `There may be more to this than shows here. Read it all, and allow it, in Desk on ${name}.`;
  return phoneMayAllow(need, need.answer.at) ? null : `Allowing this takes your computer. ${there}`;
};

function FloorAnswers({ computer, need, at, how, giving }: { computer: Computer; need: Need; at: string; how: Answered | undefined; giving: Giving }) {
  const why = onlyThere(need, computer.name, how);
  const offers = offersOf(need).filter((o) => !why || o.choice !== "allow");
  const { answer } = need;
  const foot = useRef<HTMLElement>(null);
  const read = useReadToEnd(foot, need.request?.revision ?? "");
  const unread = !read && offers.some((o) => o.choice === "allow");
  return (
    <>
      {why && <UseComputer>{why}</UseComputer>}
      {answer.kind === "decide" && offers.length > 0 && (
        <Foot ref={foot}>
          {unread && <p className="muted">Read to the end to allow it.</p>}
          {offers.map(({ choice, label }) => (
            <Button
              key={choice}
              kind={choice === "allow" ? "main" : "plain"}
              busy={giving.busy}
              disabled={giving.away || (choice === "allow" && unread)}
              onPress={() => giving.settle(decide(computer.id, at, answerTo(need, answer.at, choice), choice))}
            >
              {label}
            </Button>
          ))}
        </Foot>
      )}
    </>
  );
}

const ItemWords = ({ item }: { item: Item }) => (
  <>
    {item.what && <p>{item.what}</p>}
    {item.why && <p className="muted">{item.why}</p>}
    {item.holdingUp && <p className="muted">Holding up: {item.holdingUp}</p>}
  </>
);

function ItemAnswers({ computer, item, at, giving: { busy, away, settle } }: { computer: Computer; item: Item; at: string; giving: Giving }) {
  const [picked, pick] = useState<string | null>(item.choices.find((c) => c.suggested)?.label ?? null);
  const act = (what: NeedAct) => settle(actOn(computer.id, at, item, what));
  const decidedOnly = !!(item.approval || item.plan || item.talk || item.draft);
  const elsewhere = decidedOnly || !!item.session;
  const chosen = item.choices.some((c) => c.label === picked) ? picked : null;
  return (
    <>
      {elsewhere && <UseComputer>Answer this in Desk on {computer.name}.</UseComputer>}
      {!elsewhere && item.choices.length > 0 && (
        <fieldset className="choices" disabled={busy || away}>
          <legend className="heading">Your answer</legend>
          {item.choices.map((c) => (
            <label key={c.label} className="card choice">
              <input type="radio" name={item.id} checked={chosen === c.label} onChange={() => pick(c.label)} />
              <span>
                <b>{c.label}</b>
                {c.suggested && <span className="suggested">Suggested</span>}
                {c.then && <span className="muted">{c.then}</span>}
              </span>
            </label>
          ))}
        </fieldset>
      )}
      <div className="beside">
        <Button busy={busy} disabled={away} onPress={() => act({ act: "snooze", until: "tomorrow" })}>
          Tomorrow
        </Button>
        {!decidedOnly && (
          <Button busy={busy} disabled={away} onPress={() => act({ act: "dismiss" })}>
            Dismiss
          </Button>
        )}
      </div>
      {!elsewhere && (item.choices.length > 0 || item.forYou) && (
        <Foot>
          {item.choices.length > 0 && (
            <Button kind="main" busy={busy} disabled={away || !chosen} onPress={() => chosen && act({ act: "answer", answer: chosen })}>
              Answer
            </Button>
          )}
          {item.forYou && (
            <Button kind={item.choices.length > 0 ? "plain" : "main"} busy={busy} disabled={away} onPress={() => act({ act: "done" })}>
              Done
            </Button>
          )}
        </Foot>
      )}
    </>
  );
}
