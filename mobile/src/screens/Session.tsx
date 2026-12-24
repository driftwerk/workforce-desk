import type { ReactNode } from "react";
import { heldFor, lookOf } from "../../../src/floor/background";
import { dayClock } from "../../../src/floor/time";
import { useComputer } from "../computers";
import { useLive } from "../live";
import { push } from "../nav";
import { Bar, Button, Empty, Mark, TroubleCard } from "../ui";
import { titleOf, waitingOn } from "../waiting";
import { Markdown } from "../Markdown";
import { lineOf } from "../words";
import { nameOf } from "./Sessions";

const Part = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="part">
    <h2>{title}</h2>
    {children}
  </section>
);

/** One session, as its computer last said it was. */
export function SessionPage({ computer: id, id: sessionId }: { computer: string; id: string }) {
  const computer = useComputer(id);
  const desk = useLive((s) => s.desks[id]);
  const fresh = useLive((s) => !!s.fresh[id]?.sessions);
  const asked = useLive((s) => s.fresh[id]?.needs === "read");
  const s = desk?.sessions?.[sessionId];
  if (!computer) return null;
  if (!s)
    return (
      <main className="screen">
        <Bar title="Session" note={computer.name} />
        <Empty title="This session is gone">It was removed in Desk on {computer.name}.</Empty>
      </main>
    );
  const waits = waitingOn(id, desk).find((w) =>
    w.from === "floor" ? w.need.who.kind === "session" && w.need.who.id === s.id : w.item.session === s.id,
  );
  const held = heldFor(s);
  return (
    <main className="screen">
      <Bar title={nameOf(s)} note={`${lineOf(s, fresh)} · ${computer.name}`} mark={<Mark name={nameOf(s)} engine={s.engine} look={fresh ? lookOf(s) : undefined} small />} />
      <TroubleCard computer={computer} />
      {waits && (
        <section className={asked ? "card asks" : "card asks past"}>
          {!asked && <p className="muted">When it was last seen, it asked:</p>}
          <p>{titleOf(waits)}</p>
          <Button kind={asked ? "main" : undefined} onPress={() => push({ page: "need", computer: id, key: waits.key })}>
            Look at what it asks
          </Button>
        </section>
      )}
      {!waits && fresh && held && (
        <section className="card asks">
          <p>{held}</p>
        </section>
      )}
      {s.goal && (
        <Part title="What it’s for">
          <p>{s.goal}</p>
        </Part>
      )}
      {s.lastPrompt && (
        <Part title="Last said to it">
          <p className="bubble">{s.lastPrompt}</p>
        </Part>
      )}
      {fresh && s.currentTool && (
        <Part title="Doing now">
          <p className="state" data-state="working">
            {s.currentTool}
          </p>
        </Part>
      )}
      {s.lastReply && (
        <Part title="Its last reply">
          <Markdown text={s.lastReply} />
        </Part>
      )}
      <Part title="Where">
        <p className="muted">
          {s.cwd}
          {s.branch && ` · ${s.branch}`}
        </p>
        <p className="muted">Started {dayClock(s.createdAt)}</p>
      </Part>
    </main>
  );
}
