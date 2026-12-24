import { Fragment, memo, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ChatMessage } from "../../../src/chat/types";
import { clock } from "../../../src/floor/time";
import { bossIn, draft, markRead, NO_CHAT, readChat, readEarlier, say, sendAgain, shownIn, stopBoss, takeBack, useChats } from "../chat";
import { paired, useComputers } from "../computers";
import { Icon } from "../icons";
import { Day, daysOver, Log } from "../Log";
import { readFloor, useLive } from "../live";
import type { Computer } from "../native";
import { chatWith, useNav } from "../nav";
import { canTakeBack, isTheirs, type Outbox, type Outgoing } from "../outbox";
import { Bar, Button, Empty, IconButton, Mark, Sheet, TroubleCard } from "../ui";
import { Markdown } from "../Markdown";

const LISTEN_MS = 3_000;
const REPLY_WITHIN_MS = 120_000;

export function ChatTab() {
  const computers = paired(useComputers((s) => s.list));
  const chosen = useNav((s) => s.chat);
  const computer = computers.find((c) => c.id === chosen) ?? computers[0];
  if (!computer) return null;
  return (
    <>
      {computers.length > 1 && (
        <div className="chips computers" role="group" aria-label="Computer">
          {computers.map((c) => (
            <button key={c.id} type="button" aria-pressed={c.id === computer.id} onClick={() => chatWith(c.id)}>
              {c.name}
            </button>
          ))}
        </div>
      )}
      <Conversation key={computer.id} computer={computer} />
    </>
  );
}

/** Reads again while an answer is on its way: a phone hears that one came,
 *  not each word as it's written. */
const useListening = (computer: Computer, on: boolean): void =>
  useEffect(() => {
    if (!on || computer.link !== "online") return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void Promise.all([readFloor(computer.id), readChat(computer.id)]);
    }, LISTEN_MS);
    return () => clearInterval(timer);
  }, [computer, on]);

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

function Conversation({ computer }: { computer: Computer }) {
  const { id, name } = computer;
  const chat = useChats((s) => s.chats[id] ?? NO_CHAT);
  const desk = useLive((s) => s.desks[id]);
  const known = useLive((s) => s.fresh[id]?.needs) ?? "unread";
  const boss = bossIn(desk);
  const online = computer.link === "online";
  const messages = shownIn(chat.read.messages);
  const last = messages.at(-1);
  const working = known === "read" && boss?.state === "working";
  const [stopAsked, askStop] = useState(false);
  const [stopNews, setStopNews] = useState<string | null>(null);
  useListening(computer, useAwaited(last) || working);
  const [atEnd, setAtEnd] = useState(true);
  const covered = useNav((s) => s.over.length > 0);
  const inView = useInFront() && atEnd && !covered;
  useEffect(() => {
    if (inView && online) void markRead(id);
  }, [id, last?.id, online, inView]);
  const days = daysOver(messages);

  if (!boss)
    return (
      <main className="screen">
        <Bar title="Chat" note={name} onBack={null} />
        <TroubleCard computer={computer} strip />
        {desk?.floor && (desk.own !== undefined || !desk.floor.bosses?.length) ? (
          <Empty title="No boss yet">Set one up in Desk on {name}, and talk to it from here.</Empty>
        ) : (
          online && (known === "unread" ? <Empty title="Getting your boss…" /> : <Empty title="Your boss couldn’t be read">Desk keeps trying.</Empty>)
        )}
        <Unsent computer={computer} box={chat.outbox} />
      </main>
    );
  return (
    <main className="screen chat">
      <Bar
        title={boss.name}
        note={working ? `Working · ${name}` : name}
        mark={<Mark name={boss.name} small />}
        onBack={null}
        action={working && <IconButton icon="stop" label={`Stop ${boss.name}`} disabled={!online || chat.stopping} onPress={() => askStop(true)} />}
      />
      <TroubleCard computer={computer} strip />
      <Log label={`Conversation with ${boss.name}`} first={messages[0]?.id} own={chat.outbox.at(-1)?.id} onEnd={setAtEnd}>
        {chat.read.before && online && <Button onPress={() => void readEarlier(id)}>Earlier messages</Button>}
        {messages.length === 0 && chat.outbox.length === 0 && <Empty title={`Say something to ${boss.name}`}>It runs your sessions and answers here.</Empty>}
        {messages.map((m, i) => (
          <Fragment key={m.id}>
            <Day day={days[i]!} />
            <Message message={m} />
          </Fragment>
        ))}
        <Unsent computer={computer} box={chat.outbox} />
        {known === "read" && boss.paused && <p className="muted note">{boss.paused}</p>}
        {stopNews && <p className="muted note">{stopNews}</p>}
        {chat.problem && online && (
          <p className="problem" role="alert">
            {chat.problem}
          </p>
        )}
      </Log>
      <Composer to={boss.name} computer={id} />
      {stopAsked && (
        <Sheet title={`Stop ${boss.name}?`} onClose={() => askStop(false)}>
          <p>It stops what it’s doing now. Its sessions carry on.</p>
          {computer.mayRun !== true && <p>You may need your computer to start it again.</p>}
          <Button
            kind="danger"
            onPress={() => {
              askStop(false);
              void stopBoss(id).then((stopped) => {
                setStopNews(stopped === null ? null : stopped ? `You stopped ${boss.name}.` : `${boss.name} had already finished.`);
                return Promise.all([readFloor(id), readChat(id)]);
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

const Message = memo(function Message({ message: m }: { message: ChatMessage }) {
  const mine = m.role === "user";
  return (
    <article className={mine ? "bubble" : m.status === "error" ? "reply problem" : "reply"} aria-label={`${mine ? "You" : "Reply"}, ${clock(m.at)}`}>
      {m.content.trim() !== "" && (mine ? <p>{m.content}</p> : <Markdown text={m.content} />)}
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
  return (
    <div className="outgoing">
      <p className="bubble">{m.text}</p>
      <p className={isTheirs(m) ? "problem" : "muted"} role="status">
        {STANDS[m.state]}
        {m.why && `: ${m.why}`}
      </p>
      {isTheirs(m) && (
        <button type="button" className="link" onClick={() => void sendAgain(computer.id, m.id)}>
          {m.state === "unsure" ? "Send again" : "Try again"}
        </button>
      )}
      {canTakeBack(m) && (
        <button type="button" className="link" onClick={() => void takeBack(computer.id, m.id)}>
          {m.state === "unsure" ? "Leave it" : "Don’t send"}
        </button>
      )}
    </div>
  );
}

function Composer({ to, computer }: { to: string; computer: string }) {
  const text = useChats((s) => s.drafts[computer] ?? "");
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
        if (ready) void say(computer);
      }}
    >
      <textarea ref={field} aria-label={`Message ${to}`} placeholder={`Message ${to}`} rows={1} maxLength={20_000} value={text} onChange={(e) => draft(computer, e.target.value)} />
      <button type="submit" aria-label="Send" disabled={!ready}>
        <Icon name="send" />
      </button>
    </form>
  );
}
