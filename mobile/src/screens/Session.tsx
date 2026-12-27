import { Fragment, memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { FloorNeed } from "../../../src/floor/merge";
import { heldFor, lookOf } from "../../../src/floor/background";
import { clock, dayClock } from "../../../src/floor/time";
import type { LineMessage, Session } from "../../../src/hub/types";
import { deliveryText } from "../../../src/line/rows";
import { Composer } from "../Composer";
import { mayRunOn, useComputer } from "../computers";
import { Icon } from "../icons";
import { Beside } from "../ItemAnswers";
import { keyOf } from "../keys";
import { useLive } from "../live";
import { Day, daysOver, Log } from "../Log";
import type { Computer } from "../native";
import { isBehind, isTheirs, type Outbox, type Outgoing } from "../outbox";
import { leaveTalk, NO_TALK, readTalk, readTalkBefore, useTalks, whyUnread, type Said } from "../talk";
import {
  askedRef,
  boxFor,
  canStartAgain,
  draftAt,
  draftTell,
  isAnswered,
  isFailed,
  isWaiting,
  keepDraft,
  leaveTell,
  NOT_ASKED,
  readLine,
  rewrite,
  shownRows,
  startAgain,
  stopSession,
  stopsNow,
  tell,
  tellAgain,
  tellNow,
  theirWords,
  unfound,
  useTells,
  whyNotTold,
} from "../tell";
import { Still } from "../Still";
import { Bar, Button, Empty, IconButton, Mark, Sheet, TroubleCard } from "../ui";
import { LinkButton, OutgoingWords, STANDS } from "../Unsent";
import { repliesTo, waitingOn } from "../waiting";
import { Markdown } from "../Markdown";
import { lineOf } from "../words";
import { Card } from "./Needs";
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
  const tells = useTells();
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
  const need = waits?.from === "floor" ? waits.need : undefined;
  const isGiven = !!need && !!repliesTo(need) && isAnswered(tells, askedRef(id, need));
  const held = heldFor(s);
  const name = nameOf(s);
  const stops = fresh ? stopsNow(s, need) : null;
  return (
    <main className="screen chat">
      <Bar
        title={name}
        note={`${lineOf(s, fresh)} · ${computer.name}`}
        mark={<Mark name={name} engine={s.engine} look={fresh ? lookOf(s) : undefined} small />}
        action={stops && <StopButton key={stops} at={keyOf(id, s.id)} name={name} need={need} stops={stops} />}
      />
      <TroubleCard computer={computer} strip />
      {waits && !isGiven && (
        <AskedHere>
          {!asked && <p className="muted">When it was last seen, it asked:</p>}
          <Card key={waits.key} waiting={waits} computer={computer} now={asked} inSession />
        </AskedHere>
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
      <Writing computer={computer} session={s} need={isGiven ? undefined : need} />
    </main>
  );
}

/** What a session asks, over its conversation: in part of the page, which
 *  scrolls and says when there is more under it. */
function AskedHere({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [isCut, setCut] = useState(false);
  const [isAtEnd, setAtEnd] = useState(true);
  useLayoutEffect(() => {
    const el = box.current!;
    const look = (): void => {
      setCut(el.scrollHeight > el.clientHeight + 1);
      setAtEnd(el.scrollTop + el.clientHeight >= el.scrollHeight - 1);
    };
    const sizes = new ResizeObserver(look);
    [el, ...el.children].forEach((part) => sizes.observe(part));
    el.addEventListener("scroll", look);
    look();
    return () => {
      sizes.disconnect();
      el.removeEventListener("scroll", look);
    };
  }, []);
  return (
    <>
      <div ref={box} className="asked-here">
        {children}
      </div>
      {isCut && <p className="muted under">{isAtEnd ? "That’s all it asks." : "Scroll this for the rest."}</p>}
    </>
  );
}

/** Stops what a session does now (`stops`), once the person has said so of
 *  just that: another one asks anew. */
function StopButton({ at, name, need, stops }: { at: string; name: string; need: FloorNeed | undefined; stops: string }) {
  const [asked, ask] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <>
      <IconButton icon="stop" label={`Stop ${name}`} disabled={busy} onPress={() => ask(true)} />
      {asked && (
        <Sheet title={`Stop ${name}?`} onClose={() => ask(false)}>
          <p>{stops === "turn" ? "It stops what it’s doing now. You can write to it here after." : "What it asks goes unanswered. Then write to it here."}</p>
          <Button
            kind="danger"
            onPress={() => {
              ask(false);
              setBusy(true);
              void stopSession(at, stops, need).finally(() => setBusy(false));
            }}
          >
            Stop
          </Button>
          <Button onPress={() => ask(false)}>Let it carry on</Button>
        </Sheet>
      )}
    </>
  );
}

/** Why words begun for one thing don't go to what is asked now. */
const noticeOf = (begunFor: string | undefined, answers: string | undefined): string => {
  if (!answers) return "It isn’t asking that any more.";
  return begunFor ? "It asked something new since you began writing." : "It asked something since you began writing.";
};

/** Where the person writes to a session, which answers what it ended its
 *  turn on (`need`); or why they can't. */
function Writing({ computer, session: s, need }: { computer: Computer; session: Session; need: FloorNeed | undefined }) {
  const key = keyOf(computer.id, s.id);
  const { text, answers: begunFor } = useTells((t) => draftAt(t.drafts, key));
  const problem = useTells((t) => t.problems[key]);
  const [starting, setStarting] = useState(false);
  const why = whyNotTold(s, computer);
  const to = need && repliesTo(need);
  const answers = to && "session" in to ? askedRef(computer.id, need) : undefined;
  const isForOther = text !== "" && begunFor !== answers;
  return (
    <>
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
      {!why && canStartAgain(s) && (
        <div className="strip">
          <p>It isn’t running. It reads what you write once it runs again.</p>
          {mayRunOn(computer) && (
            <Button
              busy={starting}
              disabled={computer.link !== "online"}
              onPress={() => {
                setStarting(true);
                void startAgain(key).finally(() => setStarting(false));
              }}
            >
              Start it again
            </Button>
          )}
        </div>
      )}
      {why ? (
        <p className="strip" role="status">
          {why}
        </p>
      ) : (
        <>
          {isForOther && (
            <Still asks={answers ?? "nothing"} className="strip">
              <p role="alert">{noticeOf(begunFor, answers)}</p>
              <Beside>
                <Button onPress={() => draftTell(key, "")}>Start over</Button>
                <Button onPress={() => keepDraft(key, answers)}>Keep my words</Button>
              </Beside>
            </Still>
          )}
          <Composer
            label={`${answers ? "Answer" : "Message"} ${nameOf(s)}`}
            text={text}
            onText={(words) => draftTell(key, words, answers)}
            onSend={() => {
              draftTell(key, "");
              void tell(key, text, answers);
            }}
            holds={isForOther}
          />
        </>
      )}
    </>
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

  useEffect(() => {
    if (online) void readLine(key);
  }, [key, online, s.state]);

  const messages = read?.messages ?? [];
  const days = daysOver(messages);
  const boxes = useTells((t) => t.boxes);
  const had = useTells((t) => t.had[key]);
  const sent = useTells((t) => t.sent[key]);
  const box = unfound(boxFor(boxes, key), had);
  const rows = shownRows(had, sent, theirWords(messages));
  return (
    <Log label={`Conversation in ${nameOf(s)}`} own={box.at(-1)?.id}>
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
      {rows.map((m) => (
        <Taken key={m.id} at={key} message={m} online={online} />
      ))}
      {box.map((m) => (
        <Told key={m.id} at={key} message={m} box={box} computer={computer} />
      ))}
    </Log>
  );
}

/** A message that its computer has, and that the conversation doesn't show
 *  yet. */
function Taken({ at, message: m, online }: { at: string; message: LineMessage; online: boolean }) {
  const [busy, setBusy] = useState(false);
  const goesNow = isWaiting(m) && m.actions?.includes("send_now");
  return (
    <OutgoingWords text={m.text} stands={m.delivery === "delivered" ? STANDS.kept : deliveryText(m, Date.now())} isProblem={isFailed(m)}>
      {goesNow && (
        <LinkButton
          disabled={busy || !online}
          onPress={() => {
            setBusy(true);
            void tellNow(at, m.id).finally(() => setBusy(false));
          }}
        >
          Send now
        </LinkButton>
      )}
    </OutgoingWords>
  );
}

const toldWords = (m: Outgoing, computer: Computer, behind: boolean): string => {
  if (behind) return "Waiting for the one above";
  if (m.state === "waiting" && computer.link !== "online") return `Waiting to send: it goes when ${computer.name} is back`;
  if (m.state === "waiting" && m.tried) return "Seeing whether it arrived…";
  return m.why ? `${STANDS[m.state]}: ${m.why}` : STANDS[m.state];
};

/** A message that isn't known to have reached its computer. */
const Told = ({ at, message: m, box, computer }: { at: string; message: Outgoing; box: Outbox; computer: Computer }) => (
  <OutgoingWords text={m.text} stands={toldWords(m, computer, isBehind(box, m))} isProblem={isTheirs(m)}>
    {isTheirs(m) && m.why !== NOT_ASKED && <LinkButton onPress={() => void tellAgain(at, m.id)}>{m.state === "unsure" ? "Send again" : "Try again"}</LinkButton>}
    {m.state === "refused" && <LinkButton onPress={() => void rewrite(at, m.id)}>Change it</LinkButton>}
    {(isTheirs(m) || (m.state === "waiting" && !m.tried)) && <LinkButton onPress={() => void leaveTell(at, m.id)}>{m.state === "unsure" ? "Leave it" : "Don’t send"}</LinkButton>}
  </OutgoingWords>
);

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
    <article data-message-id={m.id} className={theirs ? "said" : "said asked"} aria-label={[from, m.at && clock(m.at)].filter(Boolean).join(", ")}>
      {!theirs && !mine && <p className="aside">{from}</p>}
      {m.text && (theirs ? <Markdown text={m.text} /> : <p className={mine ? "bubble" : "bubble other"}>{m.text}</p>)}
      {m.tools.length > 0 && <p className="aside">Used {m.tools.join(", ")}</p>}
      {m.hidden > 0 && <p className="aside">{m.hidden === 1 ? "A secret is hidden here" : `${m.hidden} secrets are hidden here`}</p>}
    </article>
  );
});
