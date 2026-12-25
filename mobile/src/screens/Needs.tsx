import { useEffect } from "react";
import { since } from "../../../src/floor/time";
import { paired, useComputers } from "../computers";
import { refreshNeeds, STALE, useLive, type Desk, type Fresh } from "../live";
import type { Computer } from "../native";
import { push } from "../nav";
import { Button, ComputerLine, Empty, IconButton, Mark, NoComputer, Title, TroubleCard } from "../ui";
import { askedBy, kindOf, titleOf, toneOf, waitingOn, type Waiting } from "../waiting";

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
              <Card key={w.key} waiting={w} on={c.name} now={fresh[c.id]?.needs === "read"} />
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

function Card({ waiting, on, now }: { waiting: Waiting; on: string; now: boolean }) {
  const suggested = waiting.from === "list" ? waiting.item.choices.find((c) => c.suggested) : undefined;
  return (
    <button type="button" className={now ? "card need" : "card need past"} onClick={() => push({ page: "need", computer: waiting.computer, key: waiting.key })}>
      <span className="need-top">
        <span className="tag" data-tone={toneOf(waiting)}>{kindOf(waiting)}</span>
        <time>{since(waiting.since)}</time>
      </span>
      <b>{titleOf(waiting)}</b>
      {waiting.from === "floor" && waiting.command && <code className="command one-line">{waiting.command}</code>}
      <span className="who">
        <Mark name={askedBy(waiting)} engine={waiting.from === "floor" ? waiting.need.who.engine : null} small />
        <span className="muted">
          {askedBy(waiting)} · {on}
        </span>
      </span>
      {suggested && (
        <span className="suggested">
          Suggested: <b>{suggested.label}</b>
        </span>
      )}
    </button>
  );
}
