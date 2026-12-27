import { Fragment, useEffect, useMemo, useState } from "react";
import type { ChatMessage } from "../../../src/chat/types";
import { clock } from "../../../src/floor/time";
import { findTerms } from "../../../src/threads/found";
import { answersByAnchor, answersTo, withAnswers } from "../../../src/threads/answers";
import { nameOf, type Said } from "../../../src/threads/list";
import { plural } from "../../../src/ui/glance";
import { phraseParts } from "../../../src/ui/marks";
import { agentOn } from "../agents";
import { shownIn, useChats } from "../chat";
import { Composer } from "../Composer";
import { keyOf, threadKeyOf } from "../keys";
import { atWorkIn, SILENT, type Line } from "../line";
import { holdLine, useLines } from "../lines";
import { Day, daysOver, Log } from "../Log";
import { useLive } from "../live";
import { useNav } from "../nav";
import { isReached, isWorkspace, useNameOf, usePlaces, type Place } from "../places";
import { Reply } from "../Reply";
import { besideOf, cannotReply, draftReply, markThreadRead, readBeside, readThread, readThreadEarlier, replyIn, useListing, useThreads } from "../threads";
import { Bar, Button, IconButton, Mark } from "../ui";
import { asRead } from "../Unsent";
import { Thinking, useInFront, Written } from "./Chat";
import { MarkTag } from "./Threads";

const NO_REPLYING = { sending: false, problem: null, sent: null };
const NONE: readonly ChatMessage[] = [];

const isAtWork = (line: Line): boolean => atWorkIn(line).length > 0;

/** How many replies a thread has, in words. */
const repliesWord = (n: number, loading: boolean): string => (n ? plural(n, "reply", "replies") : loading ? "Getting its replies…" : "No replies yet");

/** What a thread's listing says of the message it's on, as a message. */
const asMessage = (id: string, { who, text, at }: Said): ChatMessage => ({ id, role: who === "user" ? "user" : "assistant", content: text, at, status: "complete", tools: [] });

/** The messages of `messages` holding any of `terms`. */
const hitsIn = (messages: readonly ChatMessage[], terms: readonly string[]): string[] =>
  terms.length ? messages.filter((m) => phraseParts(m.content, terms).some((p) => p.match)).map((m) => m.id) : [];

/** A thread of the person's DM with `agent` of place `computer`, on message
 *  `parent`: its first message, its replies, and where to reply. */
export function ThreadPage({ computer, agent, parent, find }: { computer: string; agent: string; parent: string; find?: { q: string; at: string } }) {
  const place = usePlaces().find((p) => p.id === computer);
  return place ? <Thread place={place} agent={agent} parent={parent} find={find} /> : null;
}

function Thread({ place, agent: agentId, parent, find }: { place: Place; agent: string; parent: string; find?: { q: string; at: string } }) {
  const key = keyOf(place.id, agentId);
  const at = threadKeyOf(key, parent);
  const placeName = useNameOf(place);
  const remote = isWorkspace(place);
  const online = isReached(place);
  const chat = useChats((s) => s.chats[key]);
  const main = chat?.read?.messages ?? NONE;
  const agent = agentOn(useLive((s) => s.desks[place.id]), agentId, chat?.name ?? null);
  const name = agent.name ?? "This agent";
  const opened = useThreads((s) => s.opened[at]);
  const row = useListing().rows.find((r) => r.key === at);
  const listed = useThreads((s) => s.feeds[key]?.threads.find((t) => t.parent === parent) ?? null);
  const beside = besideOf(main, opened, parent);
  const said = useMemo(() => listed?.anchor && asMessage(parent, listed.anchor), [parent, listed?.anchor]);
  const anchor = beside.find((m) => m.id === parent) ?? said ?? null;
  const own = useMemo(() => shownIn(opened?.read?.messages ?? NONE).filter((m) => m.id !== parent), [opened?.read?.messages, parent]);
  const messages = useMemo(() => withAnswers(own, anchor ? answersTo(answersByAnchor(beside), anchor) : []), [own, beside, anchor]);
  const working = useLines((s) => isAtWork(s[at] ?? SILENT));
  const covered = useNav((s) => s.over.at(-1)?.page !== "thread");
  const inFront = useInFront();
  const [atEnd, setAtEnd] = useState(!find);
  const last = own.at(-1);
  const terms = useMemo(() => findTerms(find?.q ?? ""), [find?.q]);
  const hits = useMemo(() => hitsIn(anchor ? [anchor, ...messages] : messages, terms), [anchor, messages, terms]);
  const [hit, setHit] = useState<string | null>(find?.at ?? null);
  const ids = useMemo(() => new Set(messages.map((m) => m.id)), [messages]);
  const hitShown = !!hit && (hit === parent ? !!anchor : ids.has(hit));
  const read = !!opened?.read;
  const why = cannotReply(at, place, placeName, name);
  useEffect(() => {
    if (!online) return;
    void readThread(at);
    void readBeside(at);
    return remote ? holdLine(at, () => void readThread(at)) : undefined;
  }, [at, online, remote]);
  useEffect(() => {
    const was = useThreads.getState().opened[at]?.read;
    if (read && find?.at && find.at !== parent && !was?.messages.some((m) => m.id === find.at)) void readThreadEarlier(at, find.at);
  }, [at, find?.at, parent, read]);
  useEffect(() => {
    if (hit && hitShown) document.querySelector(`[data-message-id="${CSS.escape(hit)}"]`)?.scrollIntoView({ block: "center" });
  }, [hit, hitShown]);
  useEffect(() => {
    if (last && online && inFront && atEnd && !covered) void markThreadRead(at, last);
  }, [at, last, online, inFront, atEnd, covered]);
  const days = useMemo(() => daysOver(messages), [messages]);
  const title = row?.name ?? nameOf(null, anchor?.content);
  const n = hit ? hits.indexOf(hit) : -1;
  const step = (by: number) => setHit(hits[(Math.max(n, 0) + by + hits.length) % hits.length] ?? null);
  return (
    <main className="screen chat thread">
      <Bar title={title} note={working ? `Working · ${name} · ${placeName}` : `${name} · ${placeName}`} mark={<Mark name={name} small />} action={<MarkTag mark={row?.mark ?? null} />} />
      {hits.length > 0 && (
        <div className="hits" role="status">
          <span>
            {n >= 0 ? `${n + 1} of ${hits.length}` : `${hits.length} ${hits.length === 1 ? "match" : "matches"}`} for “{find!.q}”
          </span>
          <IconButton icon="up" label="Previous match" onPress={() => step(-1)} />
          <IconButton icon="down" label="Next match" onPress={() => step(1)} />
        </div>
      )}
      <Log label={`Thread: ${title}`} onEnd={setAtEnd}>
        {anchor ? (
          <Message at={at} message={anchor} terms={terms} hit={anchor.id === hit} first />
        ) : (
          <p className="muted note">{online ? "Getting the message this thread is on…" : "The message this thread is on isn’t here."}</p>
        )}
        <p className="replies-rule">{repliesWord(Math.max(listed?.replies ?? 0, messages.length), opened?.state === "loading")}</p>
        {opened?.read?.before && online && <Button onPress={() => void readThreadEarlier(at)}>Earlier replies</Button>}
        {messages.map((m, i) => (
          <Fragment key={m.id}>
            <Day day={days[i]!} />
            <Message at={at} message={m} terms={terms} hit={m.id === hit} />
          </Fragment>
        ))}
        {remote && <Written at={at} shown={ids} />}
        {working && <Thinking name={name} />}
        {opened?.problem && (
          <p className="problem" role="alert">
            {opened.problem}
          </p>
        )}
      </Log>
      {why ? (
        <p className="strip" role="note">
          {why}
        </p>
      ) : (
        <Replying at={at} name={name} />
      )}
    </main>
  );
}

function Message({ at, message: m, terms, hit, first = false }: { at: string; message: ChatMessage; terms: readonly string[]; hit: boolean; first?: boolean }) {
  const mine = m.role === "user";
  const marked = hit && terms.length > 0;
  return (
    <article data-message-id={m.id} data-hit={hit || undefined} data-first={first || undefined} className={mine ? "bubble" : m.status === "error" ? "reply problem" : "reply"} aria-label={`${mine ? "You" : "Reply"}, ${clock(m.at)}`}>
      {marked ? (
        <p>{phraseParts(m.content, terms).map((p, i) => (p.match ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>))}</p>
      ) : mine ? (
        <p>{asRead(m.content)}</p>
      ) : (
        <Reply at={at} id={m.id} text={m.content} practised={false} />
      )}
    </article>
  );
}

function Replying({ at, name }: { at: string; name: string }) {
  const text = useThreads((s) => s.drafts[at] ?? "");
  const { sending, problem } = useThreads((s) => s.replying[at] ?? NO_REPLYING);
  return (
    <>
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
      <Composer label="Reply in the thread" text={text} onText={(t) => draftReply(at, t)} onSend={() => void replyIn(at, name)} holds={sending} />
    </>
  );
}
