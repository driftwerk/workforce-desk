import { Fragment, memo, useEffect, type ReactNode } from "react";
import { heldFor, lookOf } from "../../../src/floor/background";
import { clock, dayClock } from "../../../src/floor/time";
import type { Session } from "../../../src/hub/types";
import { useComputer } from "../computers";
import { Icon } from "../icons";
import { keyOf } from "../keys";
import { useLive } from "../live";
import { Day, daysOver, Log } from "../Log";
import type { Computer } from "../native";
import { push } from "../nav";
import { leaveTalk, NO_TALK, readTalk, readTalkBefore, useTalks, whyUnread, type Said } from "../talk";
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
    <main className="screen chat">
      <Bar title={nameOf(s)} note={`${lineOf(s, fresh)} · ${computer.name}`} mark={<Mark name={nameOf(s)} engine={s.engine} look={fresh ? lookOf(s) : undefined} small />} />
      <TroubleCard computer={computer} strip />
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
      <details className="about">
        <summary>
          <span>{s.goal || "About this session"}</span>
          <Icon name="next" />
        </summary>
        <div className="muted">
          <p>
            {s.cwd}
            {s.branch && ` · ${s.branch}`}
          </p>
          <p>Started {dayClock(s.createdAt)}</p>
        </div>
      </details>
      <SessionTalk computer={computer} session={s} fresh={fresh} />
    </main>
  );
}

const LISTEN_MS = 4_000;

/** What was said in the session: read again as it changes, and every few
 *  seconds while it works. */
function SessionTalk({ computer, session: s, fresh }: { computer: Computer; session: Session; fresh: boolean }) {
  const key = keyOf(computer.id, s.id);
  const { read, failure } = useTalks((t) => t.talks[key] ?? NO_TALK);
  const has = useLive((l) => l.fresh[computer.id]?.conversations ?? null);
  const online = computer.link === "online";
  const busy = fresh && (s.state === "working" || s.state === "starting");
  const problem = online && failure ? whyUnread(failure, s.engine, computer.name, has) : null;
  useEffect(() => () => leaveTalk(key), [key]);
  useEffect(() => {
    if (online) void readTalk(key);
  }, [key, online, s.state, s.lastPrompt, s.lastReply]);
  const listening = online && (problem ? problem.retry : busy);
  useEffect(() => {
    if (!listening) return;
    const timer = setInterval(() => document.visibilityState === "visible" && void readTalk(key), LISTEN_MS);
    return () => clearInterval(timer);
  }, [key, listening]);

  const messages = read?.messages ?? [];
  const days = daysOver(messages);
  return (
    <Log label={`Conversation in ${nameOf(s)}`} first={messages[0]?.id}>
      {read?.before && online && <Button onPress={() => void readTalkBefore(key)}>Earlier messages</Button>}
      {messages.map((m, i) => (
        <Fragment key={m.id}>
          <Day day={days[i]!} />
          <SaidMessage message={m} />
        </Fragment>
      ))}
      {messages.length === 0 && (online && !read && !problem ? <Empty title="Getting the conversation…" /> : <LastKnown session={s} />)}
      {busy && s.currentTool && (
        <p className="state" data-state="working">
          {s.currentTool}
        </p>
      )}
      {problem && (
        <div className="note" role="status">
          <p>{problem.why}</p>
          {problem.retry && <Button onPress={() => void readTalk(key)}>Try again</Button>}
        </div>
      )}
    </Log>
  );
}

/** The ends of the conversation, as its computer's sessions list has them. */
const LastKnown = ({ session: s }: { session: Session }) => (
  <>
    {s.lastPrompt && (
      <Part title="Last said to it">
        <p className="bubble other">{s.lastPrompt}</p>
      </Part>
    )}
    {s.lastReply && (
      <Part title="Its last reply">
        <Markdown text={s.lastReply} />
      </Part>
    )}
    {!s.lastPrompt && !s.lastReply && <Empty title="Nothing said yet" />}
  </>
);

const FROM = new Map([
  ["person", "You"],
  ["engine", "Reply"],
  ["desk", "Desk"],
  ["session", "Another session"],
  ["agent", "An agent"],
]);

const SaidMessage = memo(function SaidMessage({ message: m }: { message: Said }) {
  const from = FROM.get(m.role) ?? "Someone else";
  const theirs = m.role === "engine";
  const mine = m.role === "person";
  return (
    <article className={theirs ? "said" : "said asked"} aria-label={[from, m.at && clock(m.at)].filter(Boolean).join(", ")}>
      {!theirs && !mine && <p className="aside">{from}</p>}
      {m.text && (theirs ? <Markdown text={m.text} /> : <p className={mine ? "bubble" : "bubble other"}>{m.text}</p>)}
      {m.tools.length > 0 && <p className="aside">Used {m.tools.join(", ")}</p>}
      {m.hidden > 0 && <p className="aside">{m.hidden === 1 ? "A secret is hidden here" : `${m.hidden} secrets are hidden here`}</p>}
    </article>
  );
});
