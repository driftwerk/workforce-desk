import { Fragment, useEffect, useMemo, useState } from "react";
import { exerciseAnswered, formsAnswered } from "../../../src/chat/forms";
import type { ChatMessage } from "../../../src/chat/types";
import { findTerms } from "../../../src/threads/found";
import { answersByAnchor, answersTo, isNamed, repliesOf, withAnswers } from "../../../src/threads/answers";
import { WORDLESS, type Said } from "../../../src/threads/list";
import { summaryOf } from "../../../src/threads/summary";
import { plural } from "../../../src/ui/glance";
import { phraseParts } from "../../../src/ui/marks";
import { FIND_MARKS, useSearchMarks } from "../../../src/ui/searchMarks";
import { agentOn } from "../agents";
import { shownIn, useChats } from "../chat";
import { useMissing } from "../Card";
import { answeredElsewhere, cardsIn } from "../cards";
import { Composer } from "../Composer";
import { keyOf, threadKeyOf } from "../keys";
import { atWorkIn, SILENT, type Line } from "../line";
import { holdLine, useLines } from "../lines";
import { Day, daysOver, Log } from "../Log";
import { useLive } from "../live";
import { useNav } from "../nav";
import { isReached, isWorkspace, useNameOf, usePlaces, type Place } from "../places";
import { besideOf, cannotReply, draftReply, markThreadRead, readBeside, readThread, readThreadEarlier, replyIn, useDmRows, useThreads } from "../threads";
import { Bar, Button, IconButton, Mark } from "../ui";
import { isIn, Message, Thinking, useInFront, Written } from "./Chat";
import { MarkTag } from "./Threads";

const NO_REPLYING = { sending: false, problem: null, sent: null };
const NONE: readonly ChatMessage[] = [];

const isAtWork = (line: Line): boolean => atWorkIn(line).length > 0;

/** How many replies a thread has, in words. */
const repliesWord = (n: number, loading: boolean): string => (n ? plural(n, "reply", "replies") : loading ? "Getting its replies…" : "No replies yet");

/** What a thread's listing says of the message it's on, as a message. */
const asMessage = (id: string, { who, text, at }: Said): ChatMessage => ({ id, role: who === "user" ? "user" : "assistant", content: text, at, status: "complete", tools: [] });

/** The messages of `messages` holding any of `terms`. */
export const hitsIn = (messages: readonly ChatMessage[], terms: readonly string[]): string[] =>
  terms.length ? messages.filter((m) => phraseParts(m.content, terms).some((p) => p.match)).map((m) => m.id) : [];

/** The match `by` steps from match `n` of `hits` (-1 where none is chosen
 *  yet: the first, or the last going back), round from either end. */
export const stepped = (hits: readonly string[], n: number, by: 1 | -1): string | null =>
  hits.length ? hits[n < 0 ? (by > 0 ? 0 : hits.length - 1) : (n + by + hits.length) % hits.length]! : null;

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
  const { rows, repliesOnly } = useDmRows(key);
  const row = rows.find((r) => r.key === at);
  const listed = useThreads((s) => s.feeds[key]?.threads.find((t) => t.parent === parent) ?? null);
  const beside = besideOf(main, opened, parent);
  const said = useMemo(() => listed?.anchor && asMessage(parent, listed.anchor), [parent, listed?.anchor]);
  const anchor = beside.find((m) => isNamed(m, parent)) ?? said ?? null;
  const answers = useMemo(() => (anchor ? answersTo(answersByAnchor(beside), anchor) : NONE), [beside, anchor]);
  const own = useMemo(() => shownIn(opened?.read?.messages ?? NONE).filter((m) => !isNamed(m, parent)), [opened?.read?.messages, parent]);
  const messages = useMemo(() => withAnswers(own, answers), [own, answers]);
  const all = useMemo(() => (anchor ? [anchor, ...messages] : messages), [anchor, messages]);
  const cards = useMemo(() => (remote ? answeredElsewhere(cardsIn(all)) : cardsIn(all)), [all, remote]);
  const missing = useMissing(place, cards);
  const formsDone = useMemo(() => formsAnswered(all), [all]);
  const lastTheirs = all.findLastIndex((m) => m.role === "user");
  const working = useLines((s) => isAtWork(s[at] ?? SILENT));
  const covered = useNav((s) => s.over.at(-1)?.page !== "thread");
  const inFront = useInFront();
  const [atEnd, setAtEnd] = useState(!find);
  const [pane, setPane] = useState<HTMLElement | null>(null);
  const last = opened?.read?.messages.at(-1);
  const terms = useMemo(() => findTerms(find?.q ?? ""), [find?.q]);
  const hits = useMemo(() => hitsIn(all, terms), [all, terms]);
  const [hit, setHit] = useState<string | null>(find?.at ?? null);
  const ids = useMemo(() => new Set(all.map((m) => m.id)), [all]);
  const hitShown = !!hit && ids.has(hit);
  const read = !!opened?.read;
  const why = cannotReply(at, place, placeName, name);
  useSearchMarks(pane, terms, hit, all.length, FIND_MARKS);
  useEffect(() => {
    if (!online) return;
    void readThread(at);
    void readBeside(at);
    return remote ? holdLine(at, () => void readThread(at)) : undefined;
  }, [at, online, remote]);
  const wanted = find?.at && !ids.has(find.at) ? find.at : null;
  useEffect(() => {
    if (read && wanted) void readThreadEarlier(at, wanted);
  }, [at, wanted, read]);
  useEffect(() => {
    if (hit && hitShown) document.querySelector(`[data-message-id="${CSS.escape(hit)}"]`)?.scrollIntoView({ block: "center" });
  }, [hit, hitShown]);
  useEffect(() => {
    if (last && online && inFront && atEnd && !covered) void markThreadRead(at, last);
  }, [at, last, online, inFront, atEnd, covered]);
  const days = useMemo(() => daysOver(messages), [messages]);
  const title = row?.name ?? summaryOf(anchor?.content)?.short ?? WORDLESS;
  const n = hit ? hits.indexOf(hit) : -1;
  const shown = (m: ChatMessage, i: number) => (
    <Message
      at={at}
      place={place}
      card={cards.get(m.id)}
      missing={isIn(missing, cards.get(m.id))}
      message={m}
      answered={formsDone.get(m.id)}
      practised={exerciseAnswered(m, i, lastTheirs)}
      hit={m.id === hit}
    />
  );
  return (
    <main ref={setPane} className="screen chat thread">
      <Bar title={title} note={working ? `Working · ${name} · ${placeName}` : `${name} · ${placeName}`} mark={<Mark name={name} small />} action={<MarkTag mark={row?.mark ?? null} />} />
      {hits.length > 0 && (
        <div className="hits" role="status">
          <span>
            {n >= 0 ? `${n + 1} of ${hits.length}` : plural(hits.length, "match", "matches")} for “{find!.q}”
          </span>
          <IconButton icon="up" label="Previous match" onPress={() => setHit(stepped(hits, n, -1))} />
          <IconButton icon="down" label="Next match" onPress={() => setHit(stepped(hits, n, 1))} />
        </div>
      )}
      <Log label={`Thread: ${title}`} onEnd={setAtEnd}>
        {anchor ? shown(anchor, 0) : <p className="muted note">{online ? "Getting the message this thread is on…" : "The message this thread is on isn’t here."}</p>}
        <p className="replies-rule">{repliesWord(Math.max(repliesOf(listed?.replies ?? 0, answers.length, repliesOnly), messages.length), opened?.state === "loading")}</p>
        {opened?.read?.before && online && <Button onPress={() => void readThreadEarlier(at)}>Earlier replies</Button>}
        {messages.map((m, i) => (
          <Fragment key={m.id}>
            <Day day={days[i]!} />
            {shown(m, anchor ? i + 1 : i)}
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
