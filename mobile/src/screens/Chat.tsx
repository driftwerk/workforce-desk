import { Fragment, memo, useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { exerciseAnswered, formAnswer, formsAnswered } from "../../../src/chat/forms";
import { thinkingLine } from "../../../src/chat/thinking";
import type { ChatMessage } from "../../../src/chat/types";
import { answersByAnchor, answersTo, byName, isAnswerRow, repliesOf } from "../../../src/threads/answers";
import type { ThreadRow } from "../../../src/threads/list";
import { firstLine, plural } from "../../../src/ui/glance";
import { clock } from "../../../src/floor/time";
import { agentOn, agentsOn, type Agent } from "../agents";
import { AttachButton, AttachedList } from "../Attach";
import { attach, NOTHING, useAttaching } from "../attaching";
import { answerForm, askAgain, begun, draft, follow, forgetAgent, markRead, NO_CHAT, NO_MESSAGES, NOTHING_READ, readChat, readEarlier, resume, say, shownIn, stopAgent, isUnsettledElsewhere, useChats, type Aside, type Chat } from "../chat";
import { Card, useMissing } from "../Card";
import { answeredElsewhere, cardsIn, type CardOf } from "../cards";
import { Composer } from "../Composer";
import { Icon } from "../icons";
import { Files } from "../Files";
import { keyOf, partsOf } from "../keys";
import { atWorkIn, confirms, isIdle, lastUnanswered, SILENT, type Asked, type Line } from "../line";
import { useLines } from "../lines";
import { Day, daysOver, Log } from "../Log";
import { readFloor, useLive, useTakesFiles } from "../live";
import { push, useNav } from "../nav";
import { isBehind, isTheirs, type Outbox, type Outgoing } from "../outbox";
import { OnTheWay } from "../OnTheWay";
import { isGivenBackElsewhere, lastWritten, leftWith, NO_PARCELS, TAKES_NONE, useParcels, type Parcel } from "../parcels";
import { PlaceTrouble } from "../Place";
import { isReached, isWorkspace, useNameOf, usePlaces, type Place } from "../places";
import { useShown } from "../shown";
import { runningIn, useSpoken } from "../spoken";
import { talkWith } from "../talking";
import { keepsThreads, readNewest, useDmRows } from "../threads";
import { Bar, Button, Empty, IconButton, Mark, Sheet } from "../ui";
import { lostWords } from "../words";
import { Reply } from "../Reply";
import { asRead, Unsent } from "../Unsent";
import { NoAgents } from "./Agents";
import { MarkTag } from "./Threads";

const LISTEN_MS = 3_000;
/** Who works is also heard as it changes, so it is read less often. */
const FLOOR_EVERY = 5;
const REPLY_WITHIN_MS = 120_000;

const chooseAgent = (): void => push({ page: "agents" });

const UNSETTLED = "A message to another agent wasn’t sent, or may not have been";

/** Whether a message is the person's to settle in a conversation that isn't
 *  `shown`. */
const useUnsettledElsewhere = (shown: (key: string) => boolean): boolean => {
  const isUnsettled = useChats((s) => isUnsettledElsewhere(s.outboxes, shown));
  return useParcels((all) => isGivenBackElsewhere(all, shown)) || isUnsettled;
};

/** Takes the person to the agents, and says when a message to one that
 *  isn't shown is theirs to settle. */
function ChooseButton({ marked }: { marked: boolean }) {
  return <IconButton icon="agents" label={marked ? `Choose an agent. ${UNSETTLED}` : "Choose an agent"} marked={marked} onPress={chooseAgent} />;
}

/** Has the person talk aloud with an agent, or takes them back to it. */
function TalkButton({ to, at }: { to: string; at: string }) {
  const isTalking = useSpoken((s) => runningIn(s) === at);
  const isHeard = useSpoken((s) => s.view?.microphone === "on") && isTalking;
  return <IconButton icon={isTalking && !isHeard ? "muted" : "voice"} label={isTalking ? `Back to talking with ${to}` : `Talk with ${to}`} lit={isHeard} onPress={() => talkWith(at)} />;
}

export function ChatTab() {
  const places = usePlaces();
  const restored = useChats((s) => places.every((p) => p.id in s.outboxes));
  const shown = useShown();
  if (!shown) return null;
  if (!restored)
    return (
      <main className="screen">
        <Bar title="Chat" onBack={null} />
      </main>
    );
  const { place, agent } = shown;
  if (agent === null) return <Nobody place={place} />;
  const key = keyOf(place.id, agent);
  return <Conversation key={key} at={key} place={place} />;
}

/** Chat in a place where nobody answers until the person chooses. */
function Nobody({ place }: { place: Place }) {
  const desk = useLive((s) => s.desks[place.id]);
  const name = useNameOf(place);
  const outbox = useChats((s) => s.outboxes[place.id] ?? NO_MESSAGES);
  const elsewhere = useUnsettledElsewhere((key) => partsOf(key).place === place.id);
  const parcels = useParcels((s) => s[place.id] ?? NO_PARCELS);
  const offers = !!(isWorkspace(place) ? desk?.agents : desk?.floor) && agentsOn(desk).length > 0;
  return (
    <main className="screen">
      <Bar title="Chat" note={name} onBack={null} action={!offers && <ChooseButton marked={elsewhere} />} />
      <PlaceTrouble place={place} />
      {offers ? (
        <>
          <Empty title="Who do you want to talk to?" />
          <Button kind="main" onPress={chooseAgent}>
            Choose an agent
          </Button>
          {elsewhere && <p className="problem">{UNSETTLED}.</p>}
        </>
      ) : (
        <NoAgents place={place} desk={desk} />
      )}
      <Unsent place={place} box={outbox} named />
      <OnTheWay place={place} parcels={parcels} />
    </main>
  );
}

/** Reads again while an answer is on its way from a computer: its phone
 *  hears that one came, not each word as it's written. */
const useListening = (place: Place, key: string, on: boolean): void =>
  useEffect(() => {
    if (!on || isWorkspace(place) || !isReached(place)) return;
    let times = 0;
    const timer = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      void readChat(key);
      if (++times % FLOOR_EVERY === 0) void readFloor(place.id);
    }, LISTEN_MS);
    return () => clearInterval(timer);
  }, [place, key, on]);

const hearFront = (heard: () => void): (() => void) => {
  document.addEventListener("visibilitychange", heard);
  return () => document.removeEventListener("visibilitychange", heard);
};

export const useInFront = (): boolean => useSyncExternalStore(hearFront, () => document.visibilityState === "visible");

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

/** What the phone knows of an agent at work on an answer. */
interface Work {
  working: boolean;
  /** Whether it's `thinking` about one; `unsure` when that can't be told. */
  shows: "thinking" | "unsure" | null;
  /** What it does, when that's known. */
  step: string | null;
}

/** An agent's work, as its computer says when it's asked. */
const useComputerWork = (place: Place, at: string, { boss, doing }: Agent, { taken }: Chat): Work => {
  const reading = useLive((s) => s.fresh[place.id]?.floor);
  const isRead = reading === "read";
  const thinking = isRead && doing !== null;
  useEffect(() => {
    if (thinking) begun(at);
  }, [at, thinking]);
  const lost = !isReached(place) || reading === "failed";
  const busy = doing !== null || taken !== null;
  return {
    working: thinking || (isRead && boss?.state === "working"),
    shows: thinking || (taken !== null && !lost) ? "thinking" : busy && lost ? "unsure" : null,
    step: thinking ? doing.now : null,
  };
};

/** What `pick` takes of a conversation's line: something plain, so that each
 *  word its agent writes doesn't draw the conversation anew. */
const useOfLine = <T extends string | boolean | null>(at: string, pick: (line: Line) => T): T => useLines((s) => pick(s[at] ?? SILENT));

const isAtWork = (line: Line): boolean => atWorkIn(line).length > 0;
const isStalled = ({ turns, isRenewing }: Line): boolean => !isRenewing && Object.values(turns).some((t) => t.state === "stalled");
const stepOf = (line: Line): string | null => {
  const { phase, step } = atWorkIn(line).at(-1)?.working ?? {};
  return phase === "sending" ? null : (step ?? null);
};

/** An agent's work, as its workspace says while it goes on. */
const useWorkspaceWork = (place: Place, at: string, { reach }: Agent): Work => {
  const isOn = isWorkspace(place) && reach !== "gone";
  useEffect(() => (isOn ? follow(at) : undefined), [at, isOn]);
  const working = useOfLine(at, isAtWork);
  const stalled = useOfLine(at, isStalled);
  const step = useOfLine(at, stepOf);
  return { working, shows: working ? "thinking" : stalled ? "unsure" : null, step };
};

/** What an agent of a workspace writes, as it does, but for what is `shown` as
 *  kept already. */
export const Written = memo(function Written({ at, shown }: { at: string; shown: ReadonlySet<string> }) {
  const turns = useLines((s) => (s[at] ?? SILENT).turns);
  return Object.values(turns)
    .filter((t) => t.text.trim() !== "" && !(t.replyId && shown.has(t.replyId)))
    .map((t) => (
      <article key={t.ref} className="reply" aria-live="off" aria-label="Reply, as it’s written">
        <Reply at={at} id={t.ref} text={t.text} practised={false} />
      </article>
    ));
});

function Conversation({ at, place }: { at: string; place: Place }) {
  const { id } = place;
  const remote = isWorkspace(place);
  const placeName = useNameOf(place);
  const chat = useChats((s) => s.chats[at] ?? NO_CHAT);
  const outbox = useChats((s) => s.outboxes[id] ?? NO_MESSAGES);
  const agentId = partsOf(at).id;
  const box = outbox.filter((m) => m.agent === agentId);
  const parcels = useParcels((s) => s[id] ?? NO_PARCELS).filter((p) => p.agent === agentId);
  const desk = useLive((s) => s.desks[id]);
  const agent = agentOn(desk, agentId, chat.name);
  const { boss, reach } = agent;
  const name = agent.name ?? "This agent";
  const onComputer = useComputerWork(place, at, agent, chat);
  const onWorkspace = useWorkspaceWork(place, at, agent);
  const { working, shows, step } = remote ? onWorkspace : onComputer;
  const asked = useOfLine(at, (line) => line.asked);
  const idle = useOfLine(at, isIdle);
  const confirming = useOfLine(at, (line) => !line.features || confirms(line));
  const isRead = useLive((s) => s.fresh[id]?.floor === "read");
  const elsewhere = useUnsettledElsewhere((key) => key === at);
  const isTalking = useSpoken((s) => runningIn(s) === at);
  const online = isReached(place);
  const read = chat.read ?? NOTHING_READ;
  const messages = useMemo(() => shownIn(read.messages), [read.messages]);
  const ids = useMemo(() => new Set(messages.map((m) => m.id)), [messages]);
  // One for the person to settle isn't left out of sight above what is read.
  const isInReach = (m: Outgoing): boolean => m.state === "stopped" || !read.before || (!!m.after && ids.has(m.after));
  const isShownInPlace = (m: Outgoing): boolean => isPlaced(box, m) && isInReach(m);
  const [placed, left] = [box.filter(isShownInPlace), box.filter((m) => !isShownInPlace(m))];
  const cards = useMemo(() => {
    const cards = cardsIn(messages);
    return remote ? answeredElsewhere(cards) : cards;
  }, [messages, remote]);
  const missing = useMissing(place, cards);
  const last = messages.at(-1);
  const [stopAsked, askStop] = useState(false);
  const [stopNews, setStopNews] = useState<string | null>(null);
  useEffect(() => {
    if (working) setStopNews(null);
  }, [working]);
  useEffect(() => {
    if (online) resume(at);
  }, [at, online]);
  useListening(place, at, useAwaited(last) || working || chat.taken !== null);
  const [atEnd, setAtEnd] = useState(true);
  const covered = useNav((s) => s.over.length > 0);
  const inView = useInFront() && atEnd && !covered;
  useEffect(() => {
    if (inView && online) void markRead(at);
  }, [at, last?.id, online, inView]);
  const days = useMemo(() => daysOver(messages), [messages]);
  const listsThreads = useLive((s) => keepsThreads(s.fresh[id]?.features));
  useEffect(() => {
    if (online && listsThreads) void readNewest(at);
  }, [at, online, listsThreads]);
  const { rows: threadRows, repliesOnly } = useDmRows(at);
  const threads = useMemo(() => {
    const byParent = new Map(threadRows.flatMap((r) => (r.ref.kind === "dm" ? [[r.ref.parent, r]] : [])));
    const answers = answersByAnchor(read.messages);
    return new Map(
      messages.flatMap((m) => {
        const row = byParent.get(m.id) ?? (m.clientId ? byParent.get(m.clientId) : undefined);
        return row ? [[m.id, { row, replies: repliesOf(row.replies, answersTo(answers, m).length, repliesOnly) }]] : [];
      }),
    );
  }, [threadRows, repliesOnly, messages, read.messages]);
  const quotes = useMemo(() => {
    const named = byName(read.messages);
    return new Map(messages.filter(isAnswerRow).map((m) => [m.id, firstLine(named.get(m.replyTo!)?.content ?? "")]));
  }, [messages, read.messages]);
  const lastTheirs = messages.findLastIndex((m) => m.role === "user");
  const unsent = box.length > 0;
  const formsDone = useMemo(() => {
    const unsent = outbox.filter((m) => m.agent === agentId).map((m) => ({ id: m.id, role: "user" as const, content: m.text }));
    return formsAnswered([...read.messages, ...unsent]);
  }, [read.messages, outbox, agentId]);
  const onlyReads = remote && !confirming;
  const canWrite = reach !== "readOnly" && reach !== "gone" && !onlyReads;
  const unanswered = remote && canWrite && idle && !chat.stopping && box.length === 0 ? lastUnanswered(read.messages) : null;
  const submit = useCallback((summary: string, values: Record<string, unknown>) => answerForm(at, formAnswer(summary, values)), [at]);

  return (
    <main className="screen chat">
      <Bar
        title={name}
        note={working ? `Working · ${placeName}` : placeName}
        mark={<Mark name={name} small />}
        about={reach === "gone" || reach === "readOnly" ? undefined : { label: `How ${name} sounds`, onPress: () => push({ page: "sounds", at }) }}
        onBack={null}
        action={
          <>
            {working && canWrite && <IconButton icon="stop" label={`Stop ${name}`} disabled={!online || chat.stopping} onPress={() => askStop(true)} />}
            {reach !== "gone" && <TalkButton to={name} at={at} />}
            <ChooseButton marked={elsewhere} />
          </>
        }
      />
      <PlaceTrouble place={place} />
      <Log quiet={isTalking} label={`Conversation with ${name}`} own={lastWritten(parcels, box)} onEnd={setAtEnd}>
        {read.before && online && <Button onPress={() => void readEarlier(at)}>Earlier messages</Button>}
        {messages.length === 0 && box.length === 0 && parcels.length === 0 && chat.asides.length === 0 && <Quiet agent={agent} name={name} chat={chat} online={online} remote={remote} />}
        <Asides at={at} asides={chat.asides.filter((a) => a.after === null || !ids.has(a.after))} />
        <Unsent quiet={isTalking} place={place} box={placed.filter((m) => m.after === null || !ids.has(m.after!))} />
        {messages.map((m, i) => (
          <Fragment key={m.id}>
            <Day day={days[i]!} />
            <Message at={at} place={place} card={cards.get(m.id)} missing={isIn(missing, cards.get(m.id))} message={m} answered={formsDone.get(m.id)} practised={exerciseAnswered(m, i, lastTheirs) || (unsent && exerciseAnswered(m, i, messages.length) && "unsent")} submit={canWrite ? submit : undefined} quote={quotes.get(m.id)} thread={threads.get(m.id)} />
            <Asides at={at} asides={chat.asides.filter((a) => a.after === m.id)} />
            <Unsent quiet={isTalking} place={place} box={placed.filter((o) => o.after === m.id)} />
          </Fragment>
        ))}
        {unanswered && (
          <div className="outgoing">
            <p className="problem" role="status">
              Sent, but not answered{chat.why && `: ${chat.why}`}
            </p>
            {unanswered.isWhole ? (
              <button type="button" className="link" onClick={() => void askAgain(at, unanswered)}>
                Send again
              </button>
            ) : (
              <p className="muted">Part of it was private and wasn’t kept. Write it again to send it.</p>
            )}
          </div>
        )}
        <Unsent quiet={isTalking} place={place} box={left} />
        <OnTheWay quiet={isTalking} place={place} parcels={parcels} />
        <Written at={at} shown={ids} />
        {shows === "thinking" && <Thinking name={name} step={step} />}
        {shows === "unsure" && (
          <p className="muted note" aria-live="off">
            {unsure(name)}
          </p>
        )}
        {asked && (
          <p className="muted note" role="status">
            {askedWords(name, asked)}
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
        {isTalking ? null : shows === "thinking" ? `${name} is thinking` : shows === "unsure" ? unsure(name) : null}
      </p>
      {canWrite ? <Writing to={name} at={at} place={place} /> : <Unreached at={at} name={name} place={place} reach={reach} box={box} parcels={parcels} />}
      {stopAsked && (
        <Sheet title={`Stop ${name}?`} onClose={() => askStop(false)}>
          <p>It stops what it’s doing now.{!remote && " Its sessions carry on."}</p>
          {!remote && place.mayRun !== true && <p>You may need your computer to start it again.</p>}
          <Button
            kind="danger"
            onPress={() => {
              askStop(false);
              void stopAgent(at).then((stopped) => {
                setStopNews(stopNewsOf(name, stopped));
                return remote ? undefined : Promise.all([readFloor(id), readChat(at)]);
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

const stopNewsOf = (name: string, stopped: Awaited<ReturnType<typeof stopAgent>>): string | null => {
  if (stopped === "asked") return `You asked ${name} to stop.`;
  if (stopped === null) return null;
  return stopped ? `You stopped ${name}.` : `${name} had already finished.`;
};

/** What an agent asked that can't be answered here, and where it can. */
const askedWords = (name: string, asked: Asked): string =>
  asked === "approval" ? `${name} asked for an approval. Answer it in Desk on your computer.` : `${name} needs you to sign in to something. Do that in Desk on your computer.`;

/** What a workspace answered by itself, which only this phone still shows. */
const Asides = ({ at, asides }: { at: string; asides: readonly Aside[] }) =>
  asides.map((a) => (
    <Fragment key={a.at}>
      <article className="bubble" aria-label={`You, ${clock(a.at)}`}>
        <p>{a.asked}</p>
      </article>
      {a.answer.trim() !== "" && (
        <article className="reply" aria-label={`Reply, ${clock(a.at)}`}>
          <Reply at={at} id={a.at} text={a.answer} practised={false} />
        </article>
      )}
    </Fragment>
  ));

const unsure = (name: string): string => `This phone can’t tell whether ${name} is still working.`;

/** Where the reply will come, while the agent works on it. That it began is
 *  read out apart from this, so that not each thing it does is. */
export const Thinking = ({ name, step }: { name: string; step?: string | null }) => (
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
function Quiet({ agent: { boss, reach }, name, chat, online, remote }: { agent: Agent; name: string; chat: Chat; online: boolean; remote: boolean }) {
  if (chat.read && reach === "takes" && remote) return <Empty title={`Say something to ${name}`}>It answers here. When it needs your approval, give it in Desk on your computer.</Empty>;
  if (chat.read && reach === "takes") return <Empty title={`Say something to ${name}`}>{boss ? "It runs your sessions and answers here." : "It answers here."}</Empty>;
  if (chat.read) return <Empty title="Nothing said yet" />;
  if (reach === "gone") return <Empty title="This phone kept nothing of this conversation" />;
  if (!online) return <Empty title="This phone hasn’t read this conversation yet" />;
  return chat.problem ? null : <Empty title="Getting the conversation…" />;
}

/** Why there is nowhere to write to an agent, and letting go of one that is
 *  gone. */
function Unreached({ at, name, place, reach, box, parcels }: { at: string; name: string; place: Place; reach: Agent["reach"]; box: Outbox; parcels: readonly Parcel[] }) {
  const [asked, ask] = useState(false);
  const placeName = useNameOf(place);
  const remote = isWorkspace(place);
  if (reach !== "readOnly" && reach !== "gone")
    return (
      <p className="strip" role="status">
        You can only read here: {placeName} can’t confirm messages from a phone. Write to {name} in Desk on your computer.
      </p>
    );
  if (reach === "readOnly")
    return (
      <p className="strip" role="status">
        {name} can’t take messages from a phone. Talk to it in Desk on {remote ? "your computer" : placeName}.
      </p>
    );
  return (
    <>
      <p className="strip" role="status">
        {name} is no longer {remote ? "in" : "on"} {placeName}. Choose another agent to talk to.
      </p>
      <Button onPress={() => ask(true)}>Remove from this phone</Button>
      {asked && (
        <Sheet title={`Remove ${name}?`} onClose={() => ask(false)}>
          <p>What this phone kept of your conversation is deleted. {lostWords(leftWith(box, parcels))}</p>
          <Button kind="danger" onPress={() => void forgetAgent(at)}>
            Remove
          </Button>
          <Button onPress={() => ask(false)}>Keep it</Button>
        </Sheet>
      )}
    </>
  );
}

export const isIn = (missing: ReadonlySet<string>, card: CardOf | undefined): boolean => typeof card === "object" && missing.has(card.item);

interface Shown {
  at: string;
  place: Place;
  message: ChatMessage;
  card?: CardOf;
  /** Whether what it asks isn't in the person's list. */
  missing: boolean;
  /** Which of its forms were answered. */
  answered?: readonly boolean[];
  /** Whether its exercises were. */
  practised: boolean | "unsent";
  submit?: (summary: string, values: Record<string, unknown>) => Promise<boolean>;
  /** The start of the message it answers, where it is a helper's answer. */
  quote?: string;
  /** The thread on it, as listed, and how many replies it has. */
  thread?: { row: ThreadRow; replies: number };
  /** Whether it is the match a search is at. */
  hit?: boolean;
}

export const Message = memo(function Message({ at, place, card, missing, message: m, answered, practised, submit, quote, thread, hit }: Shown) {
  const mine = m.role === "user";
  const takesFiles = useTakesFiles(place);
  return (
    <article data-message-id={m.id} data-hit={hit || undefined} className={mine ? "bubble" : m.status === "error" ? "reply problem" : "reply"} aria-label={`${mine ? "You" : "Reply"}, ${clock(m.at)}`}>
      {quote !== undefined && <p className="quote muted">↳ answering “{quote || "a message further up"}”</p>}
      {m.content.trim() !== "" && (mine ? <p>{asRead(m.content)}</p> : <Reply at={at} id={m.id} text={m.content} answered={answered} practised={practised} submit={submit} />)}
      {card && <Card place={place} message={m} card={card} missing={missing} writable={!!submit} />}
      {!!m.attachments?.length &&
        (takesFiles !== false ? (
          <Files at={at} files={m.attachments} online={isReached(place) && takesFiles === true} />
        ) : (
          m.attachments.map((a) => (
            <p key={a.artifact_id} className="muted">
              {a.filename || "A file"} · open it on your computer
            </p>
          ))
        ))}
      {thread && <ThreadChip {...thread} />}
    </article>
  );
});

/** The thread on a message, under it: a tap opens it. */
function ThreadChip({ row, replies }: { row: ThreadRow; replies: number }) {
  if (row.ref.kind !== "dm") return null;
  const { hub, agent, parent } = row.ref;
  return (
    <button type="button" className="thread-chip" data-unread={row.unread > 0 || undefined} onClick={() => push({ page: "thread", computer: hub, agent, parent })}>
      <Icon name="threads" size={16} />
      <b>{row.name}</b>
      <MarkTag mark={row.mark} />
      <span className="muted">
        {plural(replies, "reply", "replies")} · {row.snippet}
      </span>
    </button>
  );
}

/** Whether it stays where it was written in the conversation, which goes on
 *  past it: not one that others wait for, which is shown with them. */
const isPlaced = (box: Outbox, m: Outgoing): boolean => m.after !== undefined && (m.state === "stopped" || (isTheirs(m) && !box.some((o) => isBehind(box, o))));

function Writing({ to, at, place }: { to: string; at: string; place: Place }) {
  const text = useChats((s) => s.drafts[at] ?? "");
  const { files, isChoosing } = useAttaching((s) => s[at] ?? NOTHING);
  const cannot = useTakesFiles(place) === false ? TAKES_NONE : null;
  return (
    <>
      <AttachedList at={at} />
      <Composer
        label={`Message ${to}`}
        text={text}
        onText={(words) => draft(at, words)}
        onSend={() => void say(at)}
        onFiles={cannot === null ? () => void attach(at, "paste") : undefined}
        beside={<AttachButton at={at} cannot={cannot} />}
        carries={files.length > 0}
        holds={isChoosing}
      />
    </>
  );
}
