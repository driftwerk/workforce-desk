import { memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { ownNotes, toShow } from "../chat/conversation";
import { formAnswer } from "../chat/forms";
import { withHistory } from "../chat/legacy";
import { cardsAt } from "../chat/cards";
import { onceEach, shownWith } from "../chat/reconcile";
import { answeringIn, answeringOf, isRunning, useChat, workingRowOf } from "../chat/store";
import { mainKey, splitKey, threadKey, type ThreadSummary } from "../chat/thread";
import { canStartThreads, isCommand, useRepliesInThreads } from "../chat/threadReplies";
import { useHubCommands } from "../chat/commands";
import { agentKey, FEATURES, threadChannel, type Agent, type ChatMessage, type HubAccount } from "../chat/types";
import { draftKey, useDraft } from "../restore/drafts";
import { useStayPut } from "../restore/scroll";
import { SidePanel, useOutOfSight } from "../panels/Stage";
import { useUi } from "../shell/ui";
import { AgentTurn, askedBy, TurnOutcome } from "../chat/TurnCard";
import { ActivityLine } from "../chat/ActivityLine";
import { StepsDrawer, useStepsDrawer } from "../chat/StepsDrawer";
import { lastTurn } from "../chat/activity";
import { useTurnSlot } from "../restore/slot";
import { PendingSetups } from "../chat/SetupCard";
import { relayedOf } from "../chat/relayed";
import { AttachButton, DropOverlay, PendingFiles, pasteFiles, useFileDrop, usePendingFiles } from "../attachments/Compose";
import { sendWithFiles, unreachable } from "../attachments/send";
import { DmMessage, waitsInQueue } from "./Rooms";
import { JumpPill } from "./JumpPill";
import { repliesText } from "./ThreadBar";
import { dayClock } from "../floor/time";
import { AgentMark, YouMark } from "../ui/Mark";
import { useDesk } from "../hub/store";
import { CopyOnSelect } from "../ui/CopiedHint";
import { Reactions, withReactions } from "./Reactions";
import { HiddenNotes, useWorkingNotes } from "./BossConversation";
import { conversing, useBossStates, useBossUpdates, useBossUpdatesOf } from "./bossState";
import { channelsOn } from "../crew/cadence";
import { useOnScreen } from "../unread/seen";
import { listedIn } from "./workList";
import { openChannel, PaneChannel } from "./picked";
import type { WorkChannel } from "../chat/channels";
import { plural } from "../ui/glance";
import { READING, readRepliesOf, summaryFor, type ThreadRef } from "../threads/list";
import { summaryOf, type Summary } from "../threads/summary";
import { isWorkingNote } from "../chat/notes";
import { hasThreads, parentOpenIn, selectThread, useThreads } from "../threads/store";
import { answersByAnchor, answersTo, withAnswers } from "../threads/answers";
import { helperChip, helperOn, helperReplies, isReply, STATE_TONES, STATE_WORDS, type HelperChip as Chip } from "../threads/helpers";

// A thread in a DM: a column beside the chat holding the message it is on,
// the replies, and a box to reply in. It is a conversation of its own (own
// history, own queue), so it works while the DM does; a conversing boss's
// runs its own turns too, on a hub whose threads are its work channels.

const NO_THREADS: ThreadSummary[] = [];

/** The thread open in the DM Rooms shows, beside it. */
export function useOpenDmThread(): { agent: Agent; hub: HubAccount; parent: string } | null {
  const key = useChat((s) => s.activeAgent);
  const parent = useUi((u) => (key ? (u.dmThreads[key] ?? null) : null));
  const agent = useChat((s) => (key ? s.roster.find((a) => agentKey(a) === key) : undefined));
  const hub = useChat((s) => (agent ? s.hubs.find((h) => h.id === agent.hubId) : undefined));
  return key && parent && agent && hub ? { agent, hub, parent } : null;
}

/** The DM's threads, newest reply first, by parent id. */
export const useDmThreads = (key: string | null): ThreadSummary[] => useChat((s) => (key ? (s.threads[key] ?? NO_THREADS) : NO_THREADS));

/** "N threads working", for the DM's header; null when none is. */
export const threadsWorking = (threads: readonly ThreadSummary[]): string | null => {
  const n = threads.filter((t) => t.working).length;
  return n ? `${n} thread${n === 1 ? "" : "s"} working` : null;
};


const NO_CHILDREN: WorkChannel[] = [];
const NO_MESSAGES: ChatMessage[] = [];

/** Whether DM `key`'s boss runs its threads as helpers. */
export const useThreadsAreHelpers = (key: string): boolean => useChat((s) => !!s.conversations[key]?.features?.has(FEATURES.threadsAreHelpers));

/** The helper on row `anchor` of DM `key`, where its boss's threads are
 *  helpers. */
export const useHelperOn = (key: string, anchor: string): WorkChannel | undefined =>
  useChat((s) => (s.conversations[key]?.features?.has(FEATURES.threadsAreHelpers) ? helperOn(s.channels[key] ?? NO_CHILDREN, anchor) : undefined));

/** Main's messages of DM `key`, each once: its history, then what came
 *  live. */
const mainMessages = (s: ReturnType<typeof useChat.getState>, key: string): ChatMessage[] => {
  const kept = s.histories[key]?.messages ?? NO_MESSAGES;
  const ids = new Set(kept.map((m) => m.id));
  return [...kept, ...(s.conversations[key]?.messages ?? NO_MESSAGES).filter((m) => !ids.has(m.id))];
};

/** A helper's answers in DM `key` to `anchor`, oldest first, where its
 *  boss's threads are helpers: those loaded in main, and `read` around it
 *  where main hasn't it loaded. */
export const useAnswers = (key: string, anchor: Pick<ChatMessage, "id" | "clientId">, read: readonly ChatMessage[] = NO_MESSAGES): readonly ChatMessage[] => {
  const helping = useThreadsAreHelpers(key);
  const loaded = useChat(useShallow((s) => (helping ? answersTo(answersByAnchor(mainMessages(s, key)), anchor) : NO_MESSAGES)));
  return useMemo(() => (helping && read.length ? withAnswers(loaded, read) : loaded), [helping, loaded, read]);
};

/** What helper `helper` on row `anchor` of DM `agent` says on its chip and
 *  its thread's header, its thread listed as `thread`, answered in main by
 *  `answers`; none without a helper. */
export const useHelperChip = (
  agent: string,
  anchor: Pick<ChatMessage, "id"> & { content?: string },
  helper: WorkChannel | undefined,
  thread: Parameters<typeof helperChip>[0]["thread"],
  answers: readonly ChatMessage[],
): Chip | null => {
  const live = useChat((s) => isRunning(s.conversations[threadKey(agent, anchor.id)]) || answeringIn(s.conversations[agent]) === anchor.id);
  const repliesOnly = useChat((s) => !!s.conversations[agent]?.features?.has(FEATURES.threads));
  return helper ? helperChip({ helper, thread, anchor: anchor.content, answers, live, repliesOnly }) : null;
};

/** Whether thread `parent` of DM `agent` is open: beside the DM, or in the
 *  Threads view. */
export const useThreadOpen = (agent: string, parent: string): boolean => {
  const beside = useUi((u) => u.dmThreads[agent] === parent);
  const viewed = useThreads((s) => parentOpenIn(agent)(s) === parent);
  return beside || viewed;
};

/** Thread `parent` of DM `key` as the Threads view has it, where that view
 *  shows it: in Desk's main window, for an agent's own DM on a hub with DM
 *  threads. */
const inView = (key: string, parent: string): ThreadRef | null => {
  const chat = useChat.getState();
  if (useDesk.getState().detached) return null;
  const { boss, parent: within } = splitKey(key);
  if (boss || within !== undefined) return null;
  const agent = chat.roster.find((a) => agentKey(a) === key);
  return agent && hasThreads(chat, agent) ? { kind: "dm", hub: agent.hubId, agent: agent.id, parent } : null;
};

/** The words of message `id` of DM `key`, where it is loaded. */
const wordsOf = (key: string, id: string): string | undefined => {
  const s = useChat.getState();
  return (s.histories[key]?.messages.find((m) => m.id === id) ?? s.conversations[key]?.messages.find((m) => m.id === id) ?? s.starting[key]?.find((m) => m.id === id))?.content;
};

/** Shows agent `agent`'s chat in main, where its threads open, unless it
 *  shows there already. */
export const showChat = (agent: string): void => {
  const chat = useChat.getState();
  const desk = useDesk.getState();
  const ui = useUi.getState();
  if (desk.view === "rooms" && !desk.activeRoom && chat.activeAgent === agent && (ui.agentTabs[agent] ?? "chat") === "chat") return;
  if (chat.panelAgent === agent) chat.setPanelAgent(null);
  void desk.openRoom(null);
  ui.setAgentTab(agent, "chat");
  chat.openDm(agent);
};

/** Opens thread `parent` of agent `agent`'s DM on the stage's far right
 *  over its chat, by `named` or what its message is about; where the
 *  Threads view doesn't show it, or it is one of its boss's work channels,
 *  beside the DM in Rooms or in its place: from a grid's pane or the side
 *  panel (`inPane`), which have no room for it, the DM opens there first. */
export const openDmThread = (agent: string, parent: string, inPane = false, named?: string): void => {
  const ref = inView(agent, parent);
  const channel = listedIn(useChat.getState().channels[agent] ?? [], parent);
  if (ref && !channel) {
    showChat(agent);
    return selectThread(ref, null, named ?? summaryOf(wordsOf(agent, parent))?.short ?? null);
  }
  if (inPane) showChat(agent);
  if (channel) openChannel(agent, parent);
  else useUi.getState().setDmThread(agent, parent);
};

/** Under a message with replies: how many, when last, and who is working in
 *  it; opens the thread. */
export const ThreadChip = memo(function ThreadChip({
  agent,
  hub,
  name,
  thread,
  inPane,
}: {
  agent: string;
  hub: string;
  name: string;
  thread: ThreadSummary;
  inPane?: boolean;
}) {
  const working = useChat(
    (s) => thread.working || isRunning(s.conversations[threadKey(agent, thread.parent)]) || answeringIn(s.conversations[agent]) === thread.parent,
  );
  return (
    <ThreadOpener agent={agent} parent={thread.parent} inPane={inPane}>
      {thread.authors.length > 0 && (
        <span className="thread-marks">
          {thread.authors.map((a) => (a === "user" ? <YouMark key={a} hub={hub} size="xs" /> : <AgentMark key={a} agent={agent} name={name} size="xs" />))}
        </span>
      )}
      <span className="thread-count">{repliesText(thread.replies, null)}</span>
      {thread.lastAt && (
        <>
          {" "}
          <span className="thread-last">last {dayClock(thread.lastAt)}</span>
        </>
      )}
      {working && (
        <>
          {" "}
          <span className="thread-live thread-answering">· working</span>
        </>
      )}
    </ThreadOpener>
  );
});

/** Under a message that started its own thread: as [`ThreadChip`], from
 *  the moment it's sent, before the hub lists the thread; working while its
 *  turn runs, and said when the message didn't get there. */
export const StartedChip = memo(function StartedChip({
  agent,
  hub,
  name,
  parent,
  thread,
  inPane,
}: {
  agent: string;
  hub: string;
  name: string;
  parent: string;
  thread: ThreadSummary | undefined;
  inPane?: boolean;
}) {
  const key = threadKey(agent, parent);
  const running = useChat((s) => isRunning(s.conversations[key]));
  const lost = useChat((s) => !!s.conversations[key]?.messages.some((m) => m.role === "user" && m.clientId === parent && m.undelivered));
  const openNow = useThreadOpen(agent, parent);
  const answered = useChat((s) => answeringIn(s.conversations[agent]) === parent);
  const working = running || answered || !!thread?.working;
  // Answered, and not shown: its connection goes until the thread is.
  const release = useChat((s) => s.release);
  const starting = useChat((s) => !!s.starting[agent]?.some((m) => m.id === parent));
  useEffect(() => {
    if (!running && !starting && !openNow) release(key);
  }, [running, starting, openNow, parent, key, release]);
  if (thread?.replies && !lost)
    return <ThreadChip agent={agent} hub={hub} name={name} inPane={inPane} thread={working ? { ...thread, working: true } : thread} />;
  return (
    <ThreadOpener agent={agent} parent={parent} inPane={inPane}>
      {lost ? (
        <span className="thread-failed">Not sent · open the thread to try again</span>
      ) : working ? (
        <span className="thread-live thread-answering">{name} is replying</span>
      ) : (
        <span className="thread-count">Open thread</span>
      )}
    </ThreadOpener>
  );
});

/** In the DM, in place of a boss's own turn answering you in thread
 *  `parent`: a pointer to where it works, opening it. */
export function ThreadWorking({ agent, name, parent, inPane }: { agent: string; name: string; parent: string; inPane: boolean }) {
  return (
    <ThreadOpener agent={agent} parent={parent} inPane={inPane}>
      <span className="thread-live thread-answering">{name} is working in a thread</span>
    </ThreadOpener>
  );
}

/** A chip in the DM opening thread `parent`, by `named` where it has a
 *  name, marked while it's the one open. */
function ThreadOpener({
  agent,
  parent,
  inPane,
  named,
  className,
  children,
}: {
  agent: string;
  parent: string;
  inPane?: boolean;
  named?: string;
  className?: string;
  children: ReactNode;
}) {
  const openNow = useThreadOpen(agent, parent);
  const pane = useContext(PaneChannel);
  const listed = useChat((s) => !!listedIn(s.channels[agent] ?? [], parent));
  const open = () => (pane?.base === agent && listed ? pane.open(parent) : openDmThread(agent, parent, inPane, named));
  return (
    <button
      type="button"
      className={`thread-bar thread-chip small${className ? ` ${className}` : ""}`}
      aria-current={openNow && !inPane ? "true" : undefined}
      onClick={open}
    >
      {children}
    </button>
  );
}

/** Under the person's message in main, on a hub whose threads are helpers:
 *  the helper answering it, how it stands, its newest line to you, its
 *  sessions and pull request, and how many replies its thread has; opens
 *  the thread. */
export const HelperChip = memo(function HelperChip({
  agent,
  message,
  helper,
  thread,
  answers,
  inPane,
}: {
  agent: string;
  message: ChatMessage;
  helper: WorkChannel;
  thread: ThreadSummary | undefined;
  answers: readonly ChatMessage[];
  inPane?: boolean;
}) {
  const chip = useHelperChip(agent, message, helper, thread, answers)!;
  const words = STATE_WORDS[chip.state];
  return (
    <ThreadOpener agent={agent} parent={message.id} inPane={inPane} named={chip.name} className={`helper-chip tone-${STATE_TONES[chip.state]}`}>
      <span className="helper-chip-name">{chip.name}</span>
      {words && (
        <span className="helper-chip-state">
          <span className="status-dot" aria-hidden="true" /> {words}
        </span>
      )}
      {chip.said && <span className="helper-chip-said">{chip.said}</span>}
      {chip.facts.map((f) => (
        <span key={f} className="helper-chip-fact">
          {f}
        </span>
      ))}
      <span className="helper-chip-fact">{chip.replies ? plural(chip.replies, "reply", "replies") : "No replies yet"}</span>
    </ThreadOpener>
  );
});

/** Above a helper's answer in main: `asked`, the message it answers, in a
 *  line, opening its thread. */
export function AnswerQuote({ agent, message, asked, inPane }: { agent: string; message: ChatMessage; asked: ChatMessage | undefined; inPane?: boolean }) {
  const words = summaryOf(asked?.content)?.short;
  return (
    <button type="button" className="answer-quote small" onClick={() => openDmThread(agent, asked?.id ?? message.replyTo!, inPane)}>
      <span aria-hidden="true">↳</span> answering {words ? <q>{words}</q> : "an earlier message"}
    </button>
  );
}

/** What you type in a thread: its own queue and drafts, the files picked
 *  for it, and "Also send to the chat", which copies the reply's words to
 *  the DM; in work channel `channel`, what you write there alone. Drawn
 *  again for what it shows, never for each of a turn's frames. */
const ThreadComposer = memo(function ThreadComposer({
  keyOf,
  parent,
  agent,
  hub,
  connected,
  busy,
  files,
  channel,
  writing,
  onSent,
}: {
  keyOf: string;
  parent: string;
  agent: Agent;
  hub: HubAccount;
  connected: boolean;
  busy: boolean;
  files: ReturnType<typeof usePendingFiles>;
  channel?: string;
  /** What writing in the channel does besides, said in its box: reopens a
   *  done one, lifts a stop. */
  writing?: string;
  /** What you wrote went, or waits in the queue: the thread shows its end. */
  onSent: () => void;
}) {
  const send = useChat((s) => s.send);
  const enqueue = useChat((s) => s.enqueue);
  const cancel = useChat((s) => s.cancel);
  const copyReply = useChat((s) => s.copyReply);
  // Where every new message starts a thread, the chat is a list of them: a
  // copy of a reply there would read as one more. A boss with work
  // channels starts none, and a reply to a helper is the helper's.
  const base = mainKey(keyOf);
  const always = useRepliesInThreads(base);
  const features = useChat((s) => s.conversations[base]?.features);
  const updates = useBossUpdatesOf((s) => s[base]);
  const copies = !channel && !features?.has(FEATURES.threadsAreHelpers) && !(always && canStartThreads(features) && !channelsOn(updates, features));
  const waiting = useChat((s) => !!s.queues[keyOf]?.items.length && !s.queues[keyOf]!.paused);
  const holding = busy || waiting;
  const hubCommands = useHubCommands(hub);
  const waits = (text: string, files: boolean) => waitsInQueue({ busy, waiting, followsUp: false, command: isCommand(text, hubCommands), files });
  const [draft, setDraft] = useDraft(draftKey.dm(keyOf));
  const [also, setAlso] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const name = agent.name;
  const queues = waits(draft, !!files.pending.length);
  const copied = (text: string) => {
    if (also && copies && text) void copyReply(keyOf, text).then((ok) => !ok && setProblem("Your reply is in the thread, but the chat didn’t take a copy."));
  };
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    const picked = files.files;
    if (sending || (!text && !picked.length)) return;
    setProblem(null);
    if (!picked.length) {
      if (waits(text, false)) enqueue(keyOf, text);
      else if (!send(keyOf, text)) return setProblem(unreachable(name));
      setDraft("");
      copied(text);
      onSent();
      return;
    }
    setSending(true);
    sendWithFiles({ hub, agent: agent.id, name, to: keyOf, channel: threadChannel(parent), text, picked, waits: (now) => waitsInQueue({ ...now, followsUp: false, command: isCommand(text, hubCommands), files: true }) })
      .then(() => {
        setDraft("");
        files.sent(picked);
        copied(text);
        onSent();
      })
      .catch((err: unknown) => files.setProblem(err instanceof Error ? err.message : String(err)))
      .finally(() => setSending(false));
  };
  return (
    <form className="composer thread-composer" onSubmit={submit} data-composer="">
      <PendingFiles pending={files.pending} problem={files.problem} onRemove={files.remove} />
      <textarea
        rows={1}
        value={draft}
        placeholder={channel ? (writing ?? `Message #${channel}`) : "Reply in thread"}
        aria-label={channel ? `Message #${channel}` : `Reply in thread to ${name}`}
        onChange={(e) => setDraft(e.target.value)}
        onPaste={pasteFiles(files.add)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "Enter" && !e.shiftKey) submit(e);
          else if (e.key === "Escape" && holding && !e.shiftKey) {
            e.preventDefault();
            e.stopPropagation();
            cancel(keyOf);
          }
        }}
      />
      <AttachButton onFiles={files.add} disabled={sending} />
      {copies && (
        <label className="also-in-room small">
          <input type="checkbox" checked={also} onChange={(e) => setAlso(e.target.checked)} /> Also send to the chat
        </label>
      )}
      <button type="submit" className="btn btn-signal composer-send" disabled={sending || (!draft.trim() && !files.pending.length) || (!queues && !connected)}>
        {sending ? "Sending…" : queues ? "Queue" : channel ? "Send" : "Reply"}
      </button>
      {problem && (
        <p className="composer-note small" role="status">
          {problem}
        </p>
      )}
    </form>
  );
});

/** What thread `parent` of DM `key` is about: the name its hub gives it,
 *  else from the words loaded of it: the message it is on, unless that is a
 *  working note, else its first reply that says something. */
const useThreadSummary = (key: string, parent: string): Summary | null => {
  const first = useChat((s) => s.histories[key]?.messages.find((m) => m.id === parent) ?? s.conversations[key]?.messages.find((m) => m.id === parent));
  const replies = useChat((s) => s.histories[threadKey(key, parent)]?.messages);
  const name = useThreads((s) => s.dms[key]?.threads.find((t) => t.parent === parent)?.name ?? null);
  return useMemo(() => summaryFor(name, [first && !isWorkingNote(first) ? first.content : null, replies && readRepliesOf(replies, true).first]), [name, first, replies]);
};

/** A thread of the DM: what it is about, its first message, the replies,
 *  and a reply box. */
export function DmThreadPanel({ agent, hub, parent }: { agent: Agent; hub: HubAccount; parent: string }) {
  const close = useUi((u) => u.setDmThread);
  const summary = useThreadSummary(agentKey(agent), parent);
  return (
    <SidePanel
      className="thread-panel"
      label="Thread"
      noun="the thread"
      onClose={() => close(agentKey(agent), null)}
      title={
        <span className="thread-head">
          <span className="thread-head-row">
            <b className="display rpanel-name" title={summary?.full}>
              {summary?.short ?? READING}
            </b>
          </span>
        </span>
      }
    >
      <DmThreadBody agent={agent} hub={hub} parent={parent} />
    </SidePanel>
  );
}

/** What a thread of the DM holds, wherever it shows: what `head` says of
 *  it, the message it is on, the replies, its own turn and the box to
 *  reply in, all of it taking dropped files. Its turn, busy
 *  state, Stop and queue are its own key's alone, so neither the DM's turn
 *  nor another thread's holds it up, nor it them. Read while on screen. */
export function DmThreadBody({
  agent,
  hub,
  parent,
  channel,
  writing,
  head,
  opened,
  openedAnswers = NO_MESSAGES,
}: {
  agent: Agent;
  hub: HubAccount;
  parent: string;
  /** The work channel it is, by its title. */
  channel?: string;
  writing?: string;
  head?: ReactNode;
  /** The message it is on, read for it where its DM hasn't it loaded. */
  opened?: ChatMessage | null;
  /** Its helper's answers in main, read with `opened`. */
  openedAnswers?: readonly ChatMessage[];
}) {
  const base = agentKey(agent);
  const key = threadKey(base, parent);
  const watch = useChat((s) => s.watchDm);
  const loadHistory = useChat((s) => s.loadHistory);
  const release = useChat((s) => s.release);
  useEffect(() => {
    watch(key);
    // Closed, a thread with nothing going on lets its connection go.
    return () => release(key);
  }, [key, watch, release]);
  const convo = useChat((s) => s.conversations[key]);
  const history = useChat((s) => s.histories[key]);
  const summary = useChat((s) => s.threads[base]?.find((t) => t.parent === parent));
  const loadedFirst = useChat(
    (s) =>
      s.histories[base]?.messages.find((m) => m.id === parent) ??
      s.conversations[base]?.messages.find((m) => m.id === parent) ??
      s.starting[base]?.find((m) => m.id === parent),
  );
  const first = loadedFirst ?? opened ?? undefined;
  const read = history?.state === "ready" || history?.state === "absent" || history?.state === "failed";
  const stay = useStayPut(`thread:${key}`, read);
  const [paneEl, setPaneEl] = useState<HTMLDivElement | null>(null);
  const scroller = useRef<HTMLDivElement | null>(null);
  const paneRef = useCallback(
    (el: HTMLDivElement | null) => {
      scroller.current = el;
      setPaneEl(el);
      stay.pane(el);
    },
    [stay.pane],
  );
  const newest = useMemo(() => {
    const said = history?.messages.at(-1);
    return said ? { at: said.at, message: said.id } : null;
  }, [history?.messages]);
  const inSight = !useOutOfSight();
  useOnScreen({ kind: "dm-thread", hub: agent.hubId, agent: agent.id, anchor: parent }, scroller, newest, { enabled: inSight });
  const pending = workingRowOf(convo);
  // On a hub whose threads run no turns of their own, a boss's own turn
  // answering you here works here, with its live notes, though it runs in
  // the DM, where Stop reaches it.
  const boss = useChat((s) => (answeringIn(s.conversations[base]) === parent ? s.conversations[base] : undefined));
  const turn = boss ? { key: base, convo: boss } : convo && { key, convo };
  const working = turn && workingRowOf(turn.convo);
  // The message that started the thread is shown once, above: here only
  // while it didn't get there, to send again.
  const liveShown = [
    ...toShow(pending ? (convo?.messages ?? []).slice(0, -1) : (convo?.messages ?? [])).filter(
      (m) => !(m.role === "user" && m.clientId === parent && !m.undelivered),
    ),
    ...(boss ? toShow(ownNotes(boss).filter((m) => m !== working)) : []),
  ];
  const { messages: own, on: reactionsOn } = withReactions(
    convo?.features?.has(FEATURES.clientIds)
      ? shownWith(history?.messages ?? [], liveShown)
      : onceEach(withHistory(history?.messages ?? [], liveShown, history?.loadedAt ?? null)),
  );
  // A helper's answers are rows of main, shown here too among the replies.
  const answers = useAnswers(base, first ?? { id: parent }, openedAnswers);
  const fromMain = useMemo(() => new Set(answers.map((m) => m.id)), [answers]);
  const replies = useMemo(() => withAnswers(own, answers), [own, answers]);
  // A boss's working notes here follow your setting, as in its DM.
  const conversation = conversing(useBossStates((s) => s[base]));
  const updates = useBossUpdates(conversation ? base : null, hub, agent.id, inSight);
  const kept = new Set([...(history?.messages ?? []).map((m) => m.id), ...fromMain]);
  const notes = useWorkingNotes(replies, { chat: base, conversation, updates, live: (m) => !kept.has(m.id) });
  // The opening row keeps the window it had; its replies may answer it.
  const cards = cardsAt(first ? [first, ...replies] : replies);
  const drawer = useStepsDrawer();
  const slot = useTurnSlot(!!turn && isRunning(turn.convo), replies.findLast((m) => m.role === "user")?.id ?? null, stay);
  useLayoutEffect(() => {
    slot.fit();
    stay.keep();
  });
  const send = useChat((s) => s.send);
  const retry = useChat((s) => s.retry);
  const discard = useChat((s) => s.discard);
  const submitForm = useCallback((summary: string, values: Record<string, unknown>) => send(key, formAnswer(summary, values)), [key, send]);
  const onRetry = useCallback((id: string) => void retry(key, id), [key, retry]);
  const onRemove = useCallback((id: string) => discard(key, id), [key, discard]);
  const files = usePendingFiles();
  const drop = useFileDrop(files.add, files.setProblem);
  const sentOn = useMemo<Parameters<typeof relayedOf>[1]>(() => ({ local: hub.local ?? false, crew: [], overseer: null, person: null }), [hub.local]);
  const origin = useMemo(() => ({ hub: agent.hubId, agent: agent.id }), [agent.hubId, agent.id]);
  const helper = useHelperOn(base, parent);
  const repliesOnly = useChat((s) => !!s.conversations[base]?.features?.has(FEATURES.threads));
  const helping = useThreadsAreHelpers(base);
  const listed = helper ? helperReplies(helper, summary, answers.length, repliesOnly) : repliesOnly || history?.more ? summary?.replies : undefined;
  const count = helping ? Math.max(listed ?? 0, replies.filter(isReply).length) : Math.max(summary?.replies ?? 0, replies.length);
  return (
    <>
      <div className="thread-body drop-target" {...drop.handlers}>
        {head}
        <div className="timeline">
          <div ref={paneRef} className="room-scroll dm-scroll">
            <div ref={slot.list} className="dm-list">
              {first && (
                <div className="room-msg thread-first">
                  <DmMessage message={first} author={agent.name} authorKey={base} youOn={agent.hubId} home={hub.label} sentOn={sentOn} origin={origin} onSubmitForm={submitForm} onRetry={onRetry} onRemove={onRemove} {...notes.shownWith(first)} />
                </div>
              )}
              <div className="thread-count-rule small">
                <span>{count ? repliesText(count, null) : "No replies yet"}</span>
                {(!!boss || (convo ? isRunning(convo) : summary?.working)) && <span className="thread-live thread-answering">· working</span>}
              </div>
              {history?.state === "loading" && replies.length === 0 && (
                <div className="history-note">
                  <span className="faint small">Loading the thread…</span>
                </div>
              )}
              {history?.state === "failed" && (
                <div className="history-note">
                  <span className="faint small">
                    Couldn’t load the thread.{" "}
                    <button type="button" className="link small" onClick={() => void loadHistory(key)}>
                      Try again
                    </button>
                  </span>
                </div>
              )}
              {replies.map((m, i) =>
                notes.away.has(m.id) ? (
                  <HiddenNotes key={m.id} run={notes.runs.get(m.id)} onShow={notes.open} />
                ) : (
                  <div key={m.id} className="room-msg">
                    <DmMessage message={m} author={agent.name} authorKey={base} youOn={agent.hubId} home={hub.label} sentOn={sentOn} origin={origin} onSubmitForm={submitForm} onRetry={onRetry} onRemove={onRemove} {...notes.shownWith(m)} {...cards.get(m.id)} />
                    <Reactions emoji={reactionsOn.get(m.id)} />
                    {m.role === "assistant" && !fromMain.has(m.id) && (
                      <TurnOutcome chatKey={key} message={m} asked={askedBy(replies, m, i)} done={turn?.convo.done?.[m.id]} latest={i === replies.length - 1 && !turn?.convo.working} stepsOpen={drawer.shows === m.id} onSteps={drawer.openMessage} />
                    )}
                  </div>
                ),
              )}
              {turn ? (
                <AgentTurn chatKey={turn.key} agent={base} name={agent.name} convo={turn.convo} answering={answeringOf(turn.convo)} tools={working?.tools}>
                  <PendingSetups origin={origin} message={working} before={replies.findLast((m) => m.role === "user")?.at ?? first?.at} />
                </AgentTurn>
              ) : (
                <PendingSetups origin={origin} message={pending} before={replies.findLast((m) => m.role === "user")?.at ?? first?.at} />
              )}
              {slot.held && <div ref={slot.spacer} className="turn-slot" aria-hidden="true" />}
            </div>
          </div>
          {stay.away && <JumpPill onClick={stay.toLatest} />}
          {drawer.target && (
            <StepsDrawer
              chatKey={turn?.key ?? key}
              name={agent.name}
              target={drawer.target}
              opened={drawer.opened}
              convo={turn?.convo}
              tools={working?.tools}
              shown={replies}
              onTarget={drawer.setTarget}
              onClose={drawer.close}
            />
          )}
        </div>
        <ActivityLine
          turnKey={turn?.key ?? key}
          queueKey={key}
          name={agent.name}
          convo={turn?.convo}
          tools={working?.tools}
          connected={!!convo?.connected}
          last={lastTurn(replies, turn?.convo.done)}
          open={drawer.target?.kind === "live"}
          shows={drawer.shows}
          onOpen={drawer.open}
        />
        <ThreadComposer keyOf={key} parent={parent} agent={agent} hub={hub} connected={!!convo?.connected} busy={isRunning(convo)} files={files} channel={channel} writing={writing} onSent={stay.toLatest} />
        {drop.dragging && <DropOverlay to={channel ? `#${channel}` : "the thread"} />}
      </div>
      <CopyOnSelect el={paneEl} />
    </>
  );
}
