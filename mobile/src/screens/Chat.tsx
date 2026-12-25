import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { exerciseAnswered, formAnswer, formAnswerParts, formsAnswered } from "../../../src/chat/forms";
import { thinkingLine } from "../../../src/chat/thinking";
import type { ChatMessage } from "../../../src/chat/types";
import { clock } from "../../../src/floor/time";
import { agentOn, agentsOn, type Agent } from "../agents";
import { answerForm, begun, draft, markRead, NO_CHAT, NO_MESSAGES, NOTHING_READ, readChat, readEarlier, resume, say, sendAgain, shownIn, stopAgent, takeBack, useChats, type Chat } from "../chat";
import { paired, useComputers } from "../computers";
import { Icon } from "../icons";
import { keyOf, partsOf } from "../keys";
import { Day, daysOver, Log } from "../Log";
import { readFloor, useLive } from "../live";
import type { Computer } from "../native";
import { push, useNav } from "../nav";
import { canTakeBack, isTheirs, type Outbox, type Outgoing } from "../outbox";
import { useShown } from "../shown";
import { Bar, Button, Empty, IconButton, Mark, Sheet, TroubleCard } from "../ui";
import { Answerable, Markdown } from "../Markdown";
import { NoAgents } from "./Agents";

const LISTEN_MS = 3_000;
const REPLY_WITHIN_MS = 120_000;

const ChooseButton = () => <IconButton icon="agents" label="Choose an agent" onPress={() => push({ page: "agents" })} />;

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
  return (
    <main className="screen">
      <Bar title="Chat" note={computer.name} onBack={null} action={<ChooseButton />} />
      <TroubleCard computer={computer} strip />
      {desk?.floor && agentsOn(desk).length > 0 ? (
        <>
          <Empty title="Who do you want to talk to?" />
          <Button kind="main" onPress={() => push({ page: "agents" })}>
            Choose an agent
          </Button>
        </>
      ) : (
        <NoAgents computer={computer} desk={desk} />
      )}
      <Unsent computer={computer} box={outbox} />
    </main>
  );
}

/** Reads again while an answer is on its way: a phone hears that one came,
 *  not each word as it's written. */
const useListening = (computer: Computer, key: string, on: boolean): void =>
  useEffect(() => {
    if (!on || computer.link !== "online") return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void Promise.all([readFloor(computer.id), readChat(key)]);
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
  const { boss, reach } = agent;
  const name = agent.name ?? "This agent";
  const reading = useLive((s) => s.fresh[id]?.needs);
  const isRead = reading === "read";
  const online = computer.link === "online";
  const read = chat.read ?? NOTHING_READ;
  const messages = shownIn(read.messages);
  const last = messages.at(-1);
  const working = isRead && boss?.state === "working";
  useEffect(() => {
    if (working) begun(at);
  }, [at, working]);
  const busy = boss?.state === "working" || chat.taken !== null;
  const lost = !online || reading === "failed";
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
            {working && <IconButton icon="stop" label={`Stop ${name}`} disabled={!online || chat.stopping} onPress={() => askStop(true)} />}
            <ChooseButton />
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
            <Message message={m} answered={formsDone.has(m.id) || exerciseAnswered(m, i, lastTheirs)} submit={canWrite ? submit : undefined} />
          </Fragment>
        ))}
        <Unsent computer={computer} box={box} />
        {(working || (chat.taken !== null && !lost)) && <Thinking name={name} step={working ? boss.step : null} />}
        {busy && lost && (
          <p className="muted note" role="status">
            This phone can’t tell whether {name} is still working.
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
      {canWrite ? <Composer to={name} at={at} /> : <Unreached name={name} place={place} reach={reach} />}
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

/** Where the reply will come, while the agent works on it. */
const Thinking = ({ name, step }: { name: string; step?: string | null }) => (
  <p className="thinking muted" role="status">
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
  if (chat.read) return boss ? <Empty title={`Say something to ${name}`}>It runs your sessions and answers here.</Empty> : <Empty title="Nothing said yet" />;
  if (reach === "gone") return <Empty title="This phone kept nothing of this conversation" />;
  if (!online) return <Empty title="This phone hasn’t read this conversation yet" />;
  return chat.problem ? null : <Empty title="Getting the conversation…" />;
}

/** Why there is nowhere to write to an agent. */
const Unreached = ({ name, place, reach }: { name: string; place: string; reach: Exclude<Agent["reach"], "takes" | "unknown"> }) => (
  <p className="strip" role="status">
    {reach === "gone"
      ? `${name} is no longer on ${place}. Choose another agent to talk to.`
      : `${name} can’t take messages from a phone yet: only bosses can. Talk to it in Desk on ${place}.`}
  </p>
);

/** What the person wrote, as they read it: of a form they filled in, its
 *  summary without the values under it. */
const asRead = (text: string): string => formAnswerParts(text)?.summary ?? text;

const Message = memo(function Message({ message: m, answered, submit }: { message: ChatMessage; answered: boolean; submit?: (summary: string, values: Record<string, unknown>) => Promise<boolean> }) {
  const mine = m.role === "user";
  const words = <Markdown text={m.content} />;
  return (
    <article className={mine ? "bubble" : m.status === "error" ? "reply problem" : "reply"} aria-label={`${mine ? "You" : "Reply"}, ${clock(m.at)}`}>
      {m.content.trim() !== "" && (mine ? <p>{asRead(m.content)}</p> : submit ? <Answerable answered={answered} submit={submit}>{words}</Answerable> : words)}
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
  held: "On its way: your boss is busy",
  kept: "Sent",
  refused: "Not sent",
  unsure: "May already have been sent",
};

/** What the person wrote that the conversation doesn't show yet. */
const Unsent = ({ computer, box }: { computer: Computer; box: Outbox }) => (
  <>
    {box.map((m) => (
      <Waiting key={m.id} computer={computer} message={m} />
    ))}
    {computer.link !== "online" && box.some((m) => m.state === "waiting") && (
      <p className="muted note">What waits here goes when {computer.name} is back.</p>
    )}
  </>
);

function Waiting({ computer, message: m }: { computer: Computer; message: Outgoing }) {
  const key = keyOf(computer.id, m.agent);
  return (
    <div className="outgoing">
      <p className="bubble">{asRead(m.text)}</p>
      <p className={isTheirs(m) ? "problem" : "muted"} role="status">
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
