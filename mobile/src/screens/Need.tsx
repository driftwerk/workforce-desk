import type { ReactNode } from "react";
import { since } from "../../../src/floor/time";
import type { Need } from "../../../src/hub/types";
import type { Need as Item, NeedAct } from "../../../src/needs/api";
import { useComputer } from "../computers";
import { actOn, decide, useLive, type Answered } from "../live";
import type { Computer } from "../native";
import { back } from "../nav";
import { Bar, Button, Empty, TroubleCard } from "../ui";
import { allows, askedBy, choicesOf, kindOf, phoneMayAllow, titleOf, waitingOn } from "../waiting";

const settled = (done: boolean): void => {
  if (done) back();
};

/** One thing waiting on the person, and its answers. */
export function NeedPage({ computer: id, need: needKey }: { computer: string; need: string }) {
  const computer = useComputer(id);
  const desk = useLive((s) => s.desks[id]);
  const how = useLive((s) => s.answers[`${id}/${needKey}`]);
  if (!computer) return null;
  const waiting = waitingOn(id, desk?.floor, desk?.items).find((w) => w.key === needKey);
  if (!waiting)
    return (
      <main className="screen">
        <Bar title="Needs you" note={computer.name} />
        <Empty title="This is settled">It no longer waits on you.</Empty>
      </main>
    );
  return (
    <main className="screen">
      <Bar title={askedBy(waiting)} note={computer.name} />
      <TroubleCard computer={computer} />
      <div className="need-top">
        <span className="tag">{kindOf(waiting)}</span>
        <time>Waiting {since(waiting.since)}</time>
      </div>
      <h2 className="ask">{titleOf(waiting)}</h2>
      {waiting.from === "floor" ? (
        <FloorNeed computer={computer} need={waiting.need} at={waiting.key} how={how} />
      ) : (
        <ListItem computer={computer} item={waiting.item} at={waiting.key} how={how} />
      )}
    </main>
  );
}

const UseComputer = ({ children }: { children: ReactNode }) => (
  <section className="card">
    <p>{children}</p>
  </section>
);

const Failed = ({ how }: { how: Answered | undefined }) =>
  how?.state === "failed" ? (
    <p className="problem" role="alert">
      {how.why}
    </p>
  ) : null;

function FloorNeed({ computer, need, at, how }: { computer: Computer; need: Need; at: string; how: Answered | undefined }) {
  const { answer } = need;
  const busy = how?.state === "sending";
  const away = computer.link !== "online";
  if (answer.kind !== "decide")
    return (
      <>
        {need.why && <p className="muted">{need.why}</p>}
        <UseComputer>
          {answer.kind === "terminal" ? "This is asked in the session’s own terminal." : "This is answered where it was asked."} Answer it in Desk on {computer.name}.
        </UseComputer>
      </>
    );
  const mayAllow = phoneMayAllow(answer.at) && how?.state !== "useComputer";
  const choices = choicesOf(answer.at).filter((c) => mayAllow || !allows(c.choice));
  return (
    <>
      {need.why && <p className="muted">{need.why}</p>}
      {!mayAllow && (
        <UseComputer>{how?.state === "useComputer" ? how.why : `Allowing this takes your computer. Do it in Desk on ${computer.name}.`}</UseComputer>
      )}
      <Failed how={how} />
      <div className="answers">
        {choices.map(({ choice, label }) => (
          <Button
            key={choice}
            kind={choice === "allow" ? "main" : "plain"}
            busy={busy}
            disabled={away}
            onPress={() => void decide(computer.id, at, answer.at, choice).then(settled)}
          >
            {label}
          </Button>
        ))}
      </div>
    </>
  );
}

function ListItem({ computer, item, at, how }: { computer: Computer; item: Item; at: string; how: Answered | undefined }) {
  const busy = how?.state === "sending";
  const away = computer.link !== "online";
  const act = (what: NeedAct) => void actOn(computer.id, at, item.id, what).then(settled);
  const elsewhere = !!item.approval || !!item.plan || !!item.session;
  return (
    <>
      {item.what && <p>{item.what}</p>}
      {item.why && <p className="muted">{item.why}</p>}
      {item.holdingUp && <p className="muted">Holding up: {item.holdingUp}</p>}
      <Failed how={how} />
      <div className="answers">
        {elsewhere ? (
          <UseComputer>Answer this in Desk on {computer.name}.</UseComputer>
        ) : (
          item.choices.map((c) => (
            <button key={c.label} type="button" className="card choice" disabled={busy || away} onClick={() => act({ act: "answer", answer: c.label })}>
              <b>{c.label}</b>
              {c.then && <span className="muted">{c.then}</span>}
              {c.suggested && <span className="suggested">Suggested</span>}
            </button>
          ))
        )}
        {item.forYou && (
          <Button kind="main" busy={busy} disabled={away} onPress={() => act({ act: "done" })}>
            Done
          </Button>
        )}
        <Button busy={busy} disabled={away} onPress={() => act({ act: "snooze", until: "tomorrow" })}>
          Tomorrow
        </Button>
        <Button busy={busy} disabled={away} onPress={() => act({ act: "dismiss" })}>
          Dismiss
        </Button>
      </div>
    </>
  );
}
