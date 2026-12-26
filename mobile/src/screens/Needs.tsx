import { useEffect } from "react";
import { since } from "../../../src/floor/time";
import { paired, useComputers } from "../computers";
import { refreshNeeds, STALE, useLive, type Desk, type Fresh } from "../live";
import type { Computer } from "../native";
import { push } from "../nav";
import { Button, ComputerLine, Empty, IconButton, Mark, NoComputer, Title, TroubleCard } from "../ui";
import { ItemAnswers, type Giving } from "../ItemAnswers";
import { askedBy, cameFrom, kindOf, titleOf, toneOf, waitingOn, type Waiting } from "../waiting";
import { FloorAnswers, shownWhole } from "./Need";

/** Everything waiting on the person, computer by computer. */
export const useWaiting = (): Waiting[] => {
  const computers = paired(useComputers((s) => s.list));
  const desks = useLive((s) => s.desks);
  return computers.flatMap((c) => waitingOn(c.id, desks[c.id]));
};

/** How many of `waiting` are known to wait now, not when last heard. */
export const useCount = (): number => {
  const waiting = useWaiting();
  const fresh = useLive((s) => s.fresh);
  return waiting.filter((w) => fresh[w.computer]?.needs === "read").length;
};

export function Needs() {
  const computers = paired(useComputers((s) => s.list));
  const waiting = useWaiting();
  const count = useCount();
  const { desks, fresh } = useLive();
  const known = computers.length > 0 && computers.every((c) => fresh[c.id]?.needs === "read");
  useEffect(() => void refreshNeeds(), []);
  return (
    <main className="screen">
      <Title
        note={count > 0 ? `${count} waiting` : undefined}
        action={<IconButton icon="settings" label="Settings" onPress={() => push({ page: "settings" })} />}
      >
        Needs you
      </Title>
      {computers.map((c) => {
        const here = waiting.filter((w) => w.computer === c.id);
        return (
          <section key={c.id} className="group">
            {(computers.length > 1 || c.link !== "online") && <ComputerLine computer={c} />}
            <TroubleCard computer={c} />
            {here.map((w) => (
              <Card key={w.key} waiting={w} computer={c} now={fresh[c.id]?.needs === "read"} />
            ))}
            <Unknown computer={c} desk={desks[c.id]} fresh={fresh[c.id] ?? STALE} none={here.length === 0} />
          </section>
        );
      })}
      {computers.length === 0 && <NoComputer title="What needs you shows here" />}
      {waiting.length === 0 && known && <Empty title="Nothing needs you">When a session or your boss needs an answer, it shows here.</Empty>}
    </main>
  );
}

/** Why what waits on the person there may not be all of it. */
function Unknown({ computer, desk, fresh, none }: { computer: Computer; desk: Desk | undefined; fresh: Fresh; none: boolean }) {
  if (fresh.needs === "read") return null;
  if (computer.link !== "online")
    return none ? (
      <p className="muted note">{desk?.floor ? "Nothing waited on you there when it was last seen." : "This phone hasn’t read what waits on you there yet."}</p>
    ) : null;
  if (fresh.needs === "unread") return none ? <p className="muted note">Getting what waits on you…</p> : null;
  return (
    <section className="card trouble" role="status">
      <p>What waits on you on {computer.name} couldn’t be read.</p>
      <Button onPress={() => void refreshNeeds()}>Try again</Button>
    </section>
  );
}

/** One thing waiting on the person: its body opens it on its own page, and
 *  under it its answers, each given in one tap. What a card can't show
 *  whole is read there first. */
export function Card({ waiting, computer, now }: { waiting: Waiting; computer: Computer; now: boolean }) {
  const key = waiting.key;
  const how = useLive((s) => s.answers[`${computer.id}/${key}`]);
  const open = () => push({ page: "need", computer: waiting.computer, key });
  const giving: Giving = { busy: how?.state === "sending", away: computer.link !== "online", settle: (answer) => void answer };
  const from = waiting.from === "floor" ? cameFrom(waiting.need) : null;
  const whole = waiting.from === "list" || shownWhole(waiting.need, waiting.command);
  return (
    <section className={now ? "card need" : "card need past"} aria-label={titleOf(waiting)}>
      <button type="button" className="need-open" onClick={open}>
        <span className="need-top">
          <span className="tag" data-tone={toneOf(waiting)}>{kindOf(waiting)}</span>
          <time>{since(waiting.since)}</time>
        </span>
        <b>{titleOf(waiting)}</b>
        {waiting.from === "floor" && waiting.command && <code className="command one-line">{waiting.command}</code>}
        {waiting.from === "floor" && waiting.need.request?.cwd && <span className="muted">In {waiting.need.request.cwd}</span>}
        {waiting.from === "floor" && waiting.need.why && <span className="muted">{waiting.need.why}</span>}
        {waiting.from === "floor" && !!waiting.need.options?.length && (
          <span className="muted">
            Its options: {waiting.need.options.join(" · ")}
          </span>
        )}
        {from && <span className="muted">From {from}</span>}
        <span className="who">
          <Mark name={askedBy(waiting)} engine={waiting.from === "floor" ? waiting.need.who.engine : null} small />
          <span className="muted">
            {askedBy(waiting)} · {computer.name}
          </span>
        </span>
      </button>
      {how?.state === "failed" && (
        <p className="problem" role="alert">
          {how.why}
        </p>
      )}
      <div className="need-answers">
        {waiting.from === "list" ? (
          <ItemAnswers computer={computer} item={waiting.item} at={key} how={how} brief giving={giving} />
        ) : whole ? (
          <FloorAnswers computer={computer} need={waiting.need} command={waiting.command} at={key} how={how} giving={giving} inline />
        ) : (
          <Button onPress={open}>Read it first</Button>
        )}
      </div>
    </section>
  );
}
