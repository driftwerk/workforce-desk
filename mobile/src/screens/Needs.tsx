import { useEffect } from "react";
import { since } from "../../../src/floor/time";
import { paired, useComputers } from "../computers";
import { refreshNeeds, useLive } from "../live";
import { push } from "../nav";
import { ComputerLine, Empty, IconButton, Mark, Title, TroubleCard } from "../ui";
import { askedBy, kindOf, titleOf, waitingOn, type Waiting } from "../waiting";

/** Everything waiting on the person, computer by computer. */
export const useWaiting = (): Waiting[] => {
  const computers = paired(useComputers((s) => s.list));
  const desks = useLive((s) => s.desks);
  return computers.flatMap((c) => waitingOn(c.id, desks[c.id]?.floor, desks[c.id]?.items));
};

export function Needs() {
  const computers = paired(useComputers((s) => s.list));
  const waiting = useWaiting();
  useEffect(() => void refreshNeeds(), []);
  return (
    <main className="screen">
      <Title
        note={waiting.length ? `${waiting.length} waiting` : undefined}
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
              <Card key={w.key} waiting={w} on={c.name} />
            ))}
          </section>
        );
      })}
      {waiting.length === 0 && <Empty title="Nothing needs you">When a session or your boss needs an answer, it shows here.</Empty>}
    </main>
  );
}

function Card({ waiting, on }: { waiting: Waiting; on: string }) {
  const suggested = waiting.from === "list" ? waiting.item.choices.find((c) => c.suggested) : undefined;
  return (
    <button type="button" className="card need" onClick={() => push({ page: "need", computer: waiting.computer, key: waiting.key })}>
      <span className="need-top">
        <span className="tag">{kindOf(waiting)}</span>
        <time>{since(waiting.since)}</time>
      </span>
      <b>{titleOf(waiting)}</b>
      <span className="who">
        <Mark name={askedBy(waiting)} engine={waiting.from === "floor" ? waiting.need.who.engine : null} small />
        <span className="muted">
          {askedBy(waiting)} · {on}
        </span>
      </span>
      {suggested && (
        <span className="muted">
          Suggested: <b>{suggested.label}</b>
        </span>
      )}
    </button>
  );
}
