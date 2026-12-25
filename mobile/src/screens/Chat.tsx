import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { exerciseAnswered, formAnswer, formAnswerParts, formsAnswered } from "../../../src/chat/forms";
import { thinkingLine } from "../../../src/chat/thinking";
import type { ChatMessage } from "../../../src/chat/types";
import { clock } from "../../../src/floor/time";
import { agentOn, agentsOn, type Agent } from "../agents";
import { answerForm, begun, draft, forgetAgent, markRead, NO_CHAT, NO_MESSAGES, NOTHING_READ, readChat, readEarlier, resume, say, sendAgain, shownIn, stopAgent, takeBack, isUnsettledElsewhere, useChats, type Chat } from "../chat";
import { Card, useMissing } from "../Card";
import { cardsIn, type CardOf } from "../cards";
import { paired, useComputers } from "../computers";
import { Icon } from "../icons";
import { keyOf, partsOf } from "../keys";
import { Day, daysOver, Log } from "../Log";
import { readFloor, useLive } from "../live";
import type { Computer } from "../native";
import { push, useNav } from "../nav";
import { canTakeBack, isTheirs, leftIn, type Outbox, type Outgoing } from "../outbox";
import { useShown } from "../shown";
import { Bar, Button, Empty, IconButton, Mark, Sheet, TroubleCard } from "../ui";
import { lostWords } from "../words";
import { Reply } from "../Reply";
import { NoAgents } from "./Agents";

const LISTEN_MS = 3_000;
/** Who works is also heard as it changes, so it is read less often. */
const FLOOR_EVERY = 5;
const REPLY_WITHIN_MS = 120_000;

const chooseAgent = (): void => push({ page: "agents" });

const UNSETTLED = "A message to another agent wasn’t sent, or may not have been";

/** Takes the person to the agents, and says when a message to one that
 *  isn't shown is theirs to settle. */
function ChooseButton({ marked }: { marked: boolean }) {
  return <IconButton icon="agents" label={marked ? `Choose an agent. ${UNSETTLED}` : "Choose an agent"} marked={marked} onPress={chooseAgent} />;
}

export function ChatTab() {
  const computers = paired(useComputers((s) => s.list));
  const restored = useChats((s) => computers.every((c) => c.id in s.outboxes));
  const shown = useShown();
  if (!shown) return null;
  if (!restored)
    return (
      <main className="screen">
        <Bar title="Chat" onBack={null} />
      </main>
    );
  const { computer, agent } = shown;
  if (agent === null) return <Nobody computer={computer} />;
  const key = keyOf(computer.id, agent);
  return <Conversation key={key} at={key} computer={computer} />;
}

/** Chat on a computer where nobody answers until the person chooses. */
function Nobody({ computer }: { computer: Computer }) {
  const desk = useLive((s) => s.desks[computer.id]);
  const outbox = useChats((s) => s.outboxes[computer.id] ?? NO_MESSAGES);
  const elsewhere = useChats((s) => isUnsettledElsewhere(s.outboxes, (key) => partsOf(key).place === computer.id));
  const offers = !!desk?.floor && agentsOn(desk).length > 0;
  return (
    <main className="screen">
      <Bar title="Chat" note={computer.name} onBack={null} action={!offers && <ChooseButton marked={elsewhere} />} />
      <TroubleCard computer={computer} strip />
      {offers ? (
        <>
          <Empty title="Who do you want to talk to?" />
          <Button kind="main" onPress={chooseAgent}>
            Choose an agent
          </Button>
          {elsewhere && <p className="problem">{UNSETTLED}.</p>}
        </>
      ) : (
        <NoAgents computer={computer} desk={desk} />
      )}
      <Unsent computer={computer} box={outbox} named />
    </main>
  );
}

/** Reads again while an answer is on its way: a phone hears that one came,
 *  not each word as it's written. */
const useListening = (computer: Computer, key: string, on: boolean): void =>
  useEffect(() => {
    if (!on || computer.link !== "online") return;
    let times = 0;
    const timer = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      void readChat(key);
      if (++times % FLOOR_EVERY === 0) void readFloor(computer.id);
    }, LISTEN_MS);
    return () => clearInterval(timer);
  }, [computer, key, on]);

const hearFront = (heard: () => void): (() => void) => {
  document.addEventListener("visibilitychange", heard);
  return () => document.removeEventListener("visibilitychange", heard);
};

const useInFront = (): boolean => useSyncExternalStore(hearFront, () => document.visibilityState === "visible");

/** Whether the person's last words may still be answered: for a while
 *  after the phone saw them last in the conversation. */
const useAwaited = (last: ChatMessage | undefined): boolean => {
  const asked = last?.role === "user" ? last.id : null;
  const [awaited, setAwaited] = useState<string | null>(null);
  useEffect(() => {
    setAwaited(asked);
    if (!asked) return;
    const timer = setTimeout(() => setAwaited(null), REPLY_WITHIN_MS);
    return () => clearTimeout(timer);
  }, [asked]);
  return awaited !== null;
};

function Conversation({ at, computer }: { at: string; computer: Computer }) {
  const { id, name: place } = computer;
  const chat = useChats((s) => s.chats[at] ?? NO_CHAT);
  const outbox = useChats((s) => s.outboxes[id] ?? NO_MESSAGES);
  const agentId = partsOf(at).id;
  const box = outbox.filter((m) => m.agent === agentId);
  const desk = useLive((s) => s.desks[id]);
  const agent = agentOn(desk, agentId, chat.name);
  const { boss, reach, doing } = agent;
  const name = agent.name ?? "This agent";
  const reading = useLive((s) => s.fresh[id]?.floor);
  const isRead = reading === "read";
  const elsewhere = useChats((s) => isUnsettledElsewhere(s.outboxes, (key) => key === at));
  const online = computer.link === "online";
  const read = chat.read ?? NOTHING_READ;
  const messages = shownIn(read.messages);
  const cards = useMemo(() => cardsIn(shownIn(read.messages)), [read.messages]);
  const missing = useMissing(computer, cards);
  const last = messages.at(-1);
  const thinking = isRead && doing !== null;
  const working = thinking || (isRead && boss?.state === "working");
  useEffect(() => {
    if (thinking) begun(at);
  }, [at, thinking]);
  const busy = doing !== null || chat.taken !== null;
  const lost = !online || reading === "failed";
  const shows = thinking || (chat.taken !== null && !lost) ? "thinking" : busy && lost ? "unsure" : null;
  const [stopAsked, askStop] = useState(false);
  const [stopNews, setStopNews] = useState<string | null>(null);
  useEffect(() => {
    if (online) resume(at);
  }, [at, online]);
  useListening(computer, at, useAwaited(last) || working || chat.taken !== null);
  const [atEnd, setAtEnd] = useState(true);
  const covered = useNav((s) => s.over.length > 0);
  const inView = useInFront() && atEnd && !covered;
  useEffect(() => {
    if (inView && online) void markRead(at);
  }, [at, last?.id, online, inView]);
  const days = daysOver(messages);
  const lastTheirs = messages.findLastIndex((m) => m.role === "user");
  const unsent = box.length > 0;
  const formsDone = useMemo(() => {
    const unsent = outbox.filter((m) => m.agent === agentId).map((m) => ({ id: m.id, role: "user" as const, content: m.text }));
    return formsAnswered([...read.messages, ...unsent]);
  }, [read.messages, outbox, agentId]);
  const canWrite = reach !== "readOnly" && reach !== "gone";
  const submit = useCallback((summary: string, values: Record<string, unknown>) => answerForm(at, formAnswer(summary, values)), [at]);

  return (
    <main className="screen chat">
      <Bar
        title={name}
        note={working ? `Working · ${place}` : place}
        mark={<Mark name={name} small />}
        onBack={null}
        action={
          <>
            {working && canWrite && <IconButton icon="stop" label={`Stop ${name}`} disabled={!online || chat.stopping} onPress={() => askStop(true)} />}
            <ChooseButton marked={elsewhere} />
          </>
        }
      />
      <TroubleCard computer={computer} strip />
      <Log label={`Conversation with ${name}`} first={messages[0]?.id} own={box.at(-1)?.id} onEnd={setAtEnd}>
        {read.before && online && <Button onPress={() => void readEarlier(at)}>Earlier messages</Button>}
        {messages.length === 0 && box.length === 0 && <Quiet agent={agent} name={name} chat={chat} online={online} />}
        {messages.map((m, i) => (
          <Fragment key={m.id}>
            <Day day={days[i]!} />
            <Message at={at} computer={computer} card={cards.get(m.id)} missing={isIn(missing, cards.get(m.id))} message={m} answered={formsDone.get(m.id)} practised={exerciseAnswered(m, i, lastTheirs) || (unsent && exerciseAnswered(m, i, messages.length) && "unsent")} submit={canWrite ? submit : undefined} />
          </Fragment>
        ))}
        <Unsent computer={computer} box={box} />
        {shows === "thinking" && <Thinking name={name} step={thinking ? doing.now : null} />}
        {shows === "unsure" && (
          <p className="muted note" aria-live="off">
            {unsure(name)}
          </p>
        )}
        {isRead && boss?.paused && <p className="muted note">{boss.paused}</p>}
        {stopNews && <p className="muted note">{stopNews}</p>}
        {chat.problem && online && (
          <p className="problem" role="alert">
            {chat.problem}
          </p>
        )}
      </Log>
      <p className="heard" role="status">
        {shows === "thinking" ? `${name} is thinking` : shows === "unsure" ? unsure(name) : null}
      </p>
      {canWrite ? <Composer to={name} at={at} /> : <Unreached at={at} name={name} place={place} reach={reach} box={box} />}
      {stopAsked && (
        <Sheet title={`Stop ${name}?`} onClose={() => askStop(false)}>
          <p>It stops what it’s doing now. Its sessions carry on.</p>
          {computer.mayRun !== true && <p>You may need your computer to start it again.</p>}
          <Button
            kind="danger"
            onPress={() => {
              askStop(false);
              void stopAgent(at).then((stopped) => {
                setStopNews(stopped === null ? null : stopped ? `You stopped ${name}.` : `${name} had already finished.`);
                return Promise.all([readFloor(id), readChat(at)]);
              });
            }}
          >
            Stop
          </Button>
          <Button onPress={() => askStop(false)}>Let it carry on</Button>
        </Sheet>
      )}
    </main>
  );
}

const unsure = (name: string): string => `This phone can’t tell whether ${name} is still working.`;

/** Where the reply will come, while the agent works on it. That it began is
 *  read out apart from this, so that not each thing it does is. */
const Thinking = ({ name, step }: { name: string; step?: string | null }) => (
  <p className="thinking muted" aria-live="off">
    <span className="dots" aria-hidden="true">
      <i />
      <i />
      <i />
    </span>
    {name} is {thinkingLine(step)}
  </p>
);

/** Why a conversation shows nothing. */
function Quiet({ agent: { boss, reach }, name, chat, online }: { agent: Agent; name: string; chat: Chat; online: boolean }) {
  if (chat.read && reach === "takes") return <Empty title={`Say something to ${name}`}>{boss ? "It runs your sessions and answers here." : "It answers here."}</Empty>;
  if (chat.read) return <Empty title="Nothing said yet" />;
  if (reach === "gone") return <Empty title="This phone kept nothing of this conversation" />;
  if (!online) return <Empty title="This phone hasn’t read this conversation yet" />;
  return chat.problem ? null : <Empty title="Getting the conversation…" />;
}

/** Why there is nowhere to write to an agent, and letting go of one that is
 *  gone. */
function Unreached({ at, name, place, reach, box }: { at: string; name: string; place: string; reach: "readOnly" | "gone"; box: Outbox }) {
  const [asked, ask] = useState(false);
  if (reach === "readOnly")
    return (
      <p className="strip" role="status">
        {name} can’t take messages from a phone. Talk to it in Desk on {place}.
      </p>
    );
  return (
    <>
      <p className="strip" role="status">
        {name} is no longer on {place}. Choose another agent to talk to.
      </p>
      <Button onPress={() => ask(true)}>Remove from this phone</Button>
      {asked && (
        <Sheet title={`Remove ${name}?`} onClose={() => ask(false)}>
          <p>What this phone kept of your conversation is deleted. {lostWords(leftIn(box))}</p>
          <Button kind="danger" onPress={() => void forgetAgent(at)}>
            Remove
          </Button>
          <Button onPress={() => ask(false)}>Keep it</Button>
        </Sheet>
      )}
    </>
  );
}

/** What the person wrote, as they read it: of a form they filled in, its
 *  summary without the values under it. */
const asRead = (text: string): string => formAnswerParts(text)?.summary ?? text;

const isIn = (missing: ReadonlySet<string>, card: CardOf | undefined): boolean => typeof card === "object" && missing.has(card.item);

interface Shown {
  at: string;
  computer: Computer;
  message: ChatMessage;
  card?: CardOf;
  /** Whether what it asks isn't in the person's list. */
  missing: boolean;
  /** Which of its forms were answered. */
  answered?: readonly boolean[];
  /** Whether its exercises were. */
  practised: boolean | "unsent";
  submit?: (summary: string, values: Record<string, unknown>) => Promise<boolean>;
}

const Message = memo(function Message({ at, computer, card, missing, message: m, answered, practised, submit }: Shown) {
  const mine = m.role === "user";
  return (
    <article className={mine ? "bubble" : m.status === "error" ? "reply problem" : "reply"} aria-label={`${mine ? "You" : "Reply"}, ${clock(m.at)}`}>
      {m.content.trim() !== "" && (mine ? <p>{asRead(m.content)}</p> : <Reply at={at} id={m.id} text={m.content} answered={answered} practised={practised} submit={submit} />)}
      {card && <Card computer={computer} message={m} card={card} missing={missing} writable={!!submit} />}
      {m.attachments?.map((a) => (
        <p key={a.artifact_id} className="muted">
          {a.filename || "A file"} · open it on your computer
        </p>
      ))}
    </article>
  );
});

const STANDS: Record<Outgoing["state"], string> = {
  waiting: "Waiting to send",
  sending: "Sending…",
  held: "On its way: it’s still busy",
  kept: "Sent",
  refused: "Not sent",
  unsure: "May already have been sent",
};

/** What the person wrote that the conversation doesn't show yet; `named`,
 *  with who each is for. */
const Unsent = ({ computer, box, named = false }: { computer: Computer; box: Outbox; named?: boolean }) => (
  <>
    {box.map((m) => (
      <Waiting key={m.id} computer={computer} message={m} named={named} />
    ))}
    {computer.link !== "online" && box.some((m) => m.state === "waiting") && (
      <p className="muted note">What waits here goes when {computer.name} is back.</p>
    )}
  </>
);

function Waiting({ computer, message: m, named }: { computer: Computer; message: Outgoing; named: boolean }) {
  const key = keyOf(computer.id, m.agent);
  const was = useChats((s) => s.chats[key]?.name ?? null);
  const desk = useLive((s) => s.desks[computer.id]);
  const to = agentOn(desk, m.agent, was);
  return (
    <div className="outgoing">
      <p className="bubble">{asRead(m.text)}</p>
      <p className={isTheirs(m) ? "problem" : "muted"} role="status">
        {named && `To ${to.name ?? (to.reach === "gone" ? "an agent that’s gone" : "an agent")} · `}
        {STANDS[m.state]}
        {m.why && `: ${m.why}`}
      </p>
      {isTheirs(m) && (
        <button type="button" className="link" onClick={() => void sendAgain(key, m.id)}>
          {m.state === "unsure" ? "Send again" : "Try again"}
        </button>
      )}
      {canTakeBack(m) && (
        <button type="button" className="link" onClick={() => void takeBack(key, m.id)}>
          {m.state === "unsure" ? "Leave it" : "Don’t send"}
        </button>
      )}
    </div>
  );
}

function Composer({ to, at }: { to: string; at: string }) {
  const text = useChats((s) => s.drafts[at] ?? "");
  const ready = text.trim() !== "";
  const field = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const { current } = field;
    if (!current) return;
    current.style.height = "auto";
    current.style.height = `${current.scrollHeight}px`;
  }, [text]);
  return (
    <form
      className="composer"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) void say(at);
      }}
    >
      <textarea ref={field} aria-label={`Message ${to}`} placeholder={`Message ${to}`} rows={1} maxLength={20_000} value={text} onChange={(e) => draft(at, e.target.value)} />
      <button type="submit" aria-label="Send" disabled={!ready}>
        <Icon name="send" />
      </button>
    </form>
  );
}
