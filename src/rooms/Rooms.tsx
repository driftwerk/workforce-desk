import { CopyOnSelect } from "../ui/CopiedHint";
import { ShowUpdates, UpdatesBeside, type UpdatesFocus } from "../crew/updatesShown";
import { BossBanner, BossConversationWork, HiddenNotes, NoticeRow, noticeRow, useWorkingNotes } from "./BossConversation";
import { conversing, shownStanding, useBossState, useBossUpdates } from "./bossState";
import { ownNotes, toShow, type ConversationState } from "../chat/conversation";
import { SetupInDm } from "../setup/slot";
import { exerciseAnswered, formAnswer, formsAnswered } from "../chat/forms";
import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import { useShallow } from "zustand/react/shallow";
import { AttachButton, DropOverlay, PendingFiles, pasteFiles, useFileDrop, usePendingFiles } from "../attachments/Compose";
import { sendWithFiles, unreachable } from "../attachments/send";
import { uploadAll } from "../attachments/upload";
import { PromptCard } from "../chat/Approvals";
import { AgentAccess } from "../computer/AgentAccess";
import { withHistory } from "../chat/legacy";
import { onceEach, shownWith } from "../chat/reconcile";
import { useCommandMenu, useHubCommands } from "../chat/commands";
import { answeringIn, answeringOf, isRunning, useChat, workingRowOf } from "../chat/store";
import { useDesk, localSessions } from "../hub/store";
import { DM_TYPING_EVERY_MS, typingPinger } from "../line/typing";
import { RoomView } from "./RoomView";
import { Unread as UnreadPage } from "../unread/Unread";
import { agentKey, describeAgent, DESK_DM, FEATURES, threadChannel, yourRoute } from "../chat/types";
import { useAgentBrain } from "../crew/agentBrain";
import { AgentConnectors } from "../crew/AgentConnectors";
import { AgentFiles, discardDrafts, saveDraft } from "../crew/AgentFiles";
import { AgentSettings } from "../crew/AgentSettings";
import { NOTICES_FEATURE } from "../notices/api";
import { AgentHistory } from "../notices/NoticesView";
import { brainLine } from "../crew/brain";
import { dirtyFiles, useDrafts } from "../crew/files";
import { useProviders } from "../providers/store";
import { CloseButton, Dialog } from "../ui/Dialog";
import { AgentMark } from "../ui/Mark";
import { AgentChip, AgentTurn, askedBy, TurnOutcome } from "../chat/TurnCard";
import { ActivityLine } from "../chat/ActivityLine";
import { StepsDrawer, useStepsDrawer } from "../chat/StepsDrawer";
import { lastTurn } from "../chat/activity";
import { PendingSetups } from "../chat/SetupCard";
import { cardsAt } from "../chat/cards";
import { TalkRow } from "../talks/TalkCard";
import { EmojiButton } from "../emoji/EmojiButton";
import { useEmojiInput } from "../emoji/useEmojiInput";
import { Message } from "./Message";
import { Reactions, withReactions } from "./Reactions";
import { relayedOf } from "../chat/relayed";
import { memoriesFrom, type SavedMemory } from "../chat/remove";
import { termsOf, type Around } from "../chat/search";
import { SearchBar, SearchResults, useDmSearch } from "./DmSearch";
import { useSearchMarks } from "../ui/searchMarks";
import { WorkSplit } from "./WorkChannels";
import { MovedRow, MoveOffer, PointerRow } from "./ChannelRows";
import { SlackDraftCard } from "./SlackDraft";
import { offersMove } from "./workList";
import { AnswerQuote, HelperChip, openDmThread, StartedChip, ThreadChip, ThreadWorking, threadsWorking, useDmThreads, useThreadsAreHelpers } from "./DmThread";
import { answersByAnchor, answersTo, isAnswerRow } from "../threads/answers";
import { helpersByAnchor, helpersLine } from "../threads/helpers";
import { parentOpenIn, useThreads } from "../threads/store";
import type { WorkChannel } from "../chat/channels";
import { canStartThreads, isCommand, setRepliesInThreads, useRepliesInThreads, whyNoThreads } from "../chat/threadReplies";
import { splitKey } from "../chat/thread";
import { useOverview } from "../overview/store";
import { useUi, type AgentTab } from "../shell/ui";
import { draftKey, useDraft } from "../restore/drafts";
import { useStayPut } from "../restore/scroll";
import { JumpPill } from "./JumpPill";
import { useTurnSlot } from "../restore/slot";
import { useReads } from "../unread/reads";
import { useStable } from "../ui/useStable";
import type { Agent, ChatMessage, HubAccount } from "../chat/types";
import type { MenuEntry } from "../ui/Menu";
import type { Step } from "../hub/types";
import { BossedGroupChip, GroupChip, useGroupName } from "../groups/GroupChip";
import { agentItem } from "../groups/model";
import type { OversightLevel } from "../hub/types";
import { useFocusRequest } from "../shell/focus";
import { channelsOn } from "../crew/cadence";
import { useOutOfSight } from "../panels/Stage";
import { useOnScreen } from "../unread/seen";
import { useUnread } from "../unread/summary";
import { DmVoiceBar, DmVoiceControls, useDmVoiceEntries } from "../voice/DmVoice";
import { ComposerMore } from "./ComposerMore";
import { useDmPresence } from "../voice/dms";
import { sayInTalk } from "../voice/useVoice";
import { after } from "./time";
import type { ReadPoint } from "../hub/types";

const LEVEL: Record<OversightLevel, string> = { watch: "Watch", suggest: "Suggest", act: "Act", full: "Act fully" };

/** Who said a message and what, as one key. */
const saidKey = (m: ChatMessage): string => `${m.role}\u0000${m.content.trim()}`;

/** A message's time in ms; 0 when it has none. */
const ms = (iso: string): number => Date.parse(iso) || 0;

/** Whether `m` is the agent's, said for you: not a boss's working note, nor
 *  a notice row of its conversation (`conversation`). */
const forYou = (m: ChatMessage, conversation: boolean): boolean => m.role === "assistant" && !m.note && !noticeRow(m, conversation);

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "Overseeing 3 crew and 4 sessions · Suggest" */
const overseeingLine = (roster: Agent[], manager: Agent, tracked: number, level: OversightLevel): string => {
  const crew = roster.filter((a) => a.hubId === manager.hubId && a.id !== manager.id).length;
  return `Overseeing ${crew} crew and ${count(tracked, "session", "sessions")} · ${LEVEL[level]}`;
};

/** What of conversation `c` shows among its DM's messages: not the working
 *  row its turn shows as, nor a boss's live notes from a turn answering you
 *  in a thread, which work there. */
const liveShownOf = (c: ConversationState | undefined): ChatMessage[] => {
  if (!c) return [];
  const inThread = new Set(answeringIn(c) ? ownNotes(c).map((m) => m.id) : []);
  return toShow(workingRowOf(c) ? c.messages.slice(0, -1) : c.messages).filter((m) => !inThread.has(m.id));
};

/** A DM's messages as shown, from what its hub kept (`kept`, read at
 *  `loadedAt`) and what is `live`: or the stretch `around` a search match.
 *  A hub with client ids (`byClientIds`) says which kept row each live
 *  message became; an older hub's are matched by words and times. A new
 *  message `starting` its thread shows at once, until the hub's copy has
 *  it; what an edit set `aside` doesn't. */
const timelineOf = ({
  kept,
  loadedAt,
  live,
  around,
  byClientIds,
  starting,
  aside,
}: {
  kept: readonly ChatMessage[];
  loadedAt: string | null;
  live: ChatMessage[];
  around: Around | undefined;
  byClientIds: boolean;
  starting: readonly ChatMessage[] | undefined;
  aside: readonly string[] | undefined;
}) => {
  const all = around ? around.messages : byClientIds ? shownWith(kept, live) : onceEach(withHistory(kept, live, loadedAt));
  const keptAs = new Set(all.flatMap((m) => (m.clientId ? [m.id, m.clientId] : [m.id])));
  const keptIds = new Set(kept.map((m) => m.id));
  const pendingStarts = !around && starting?.length ? starting.filter((m) => !keptAs.has(m.id)) : [];
  // Each where it was sent among the live messages after the hub's copy.
  const withStarting = pendingStarts.reduce((list, top) => {
    const at = list.findIndex((m) => !keptIds.has(m.id) && ms(m.at) > ms(top.at));
    return at < 0 ? [...list, top] : [...list.slice(0, at), top, ...list.slice(at)];
  }, all);
  const asideSet = new Set(aside);
  const { messages: shown, on: reactionsOn } = withReactions(
    asideSet.size ? withStarting.filter((m) => !asideSet.has(m.id) && !(m.clientId && asideSet.has(m.clientId))) : withStarting,
  );
  return { shown, reactionsOn, cards: cardsAt(shown), keptIds };
};

const NO_CHILDREN: WorkChannel[] = [];
const NO_ANSWERS: ChatMessage[] = [];

export function Rooms() {
  const activeRoom = useDesk((s) => s.activeRoom);
  const room = useDesk((s) => (s.activeRoom ? s.rooms[s.activeRoom] : undefined));
  const loaded = useDesk((s) => s.loaded);
  const activeAgent = useChat((s) => s.activeAgent);
  const inbox = useDesk((s) => s.inbox);
  if (inbox) return <UnreadPage />;
  // Each keyed by what it shows, so nothing typed or picked for one shows in another.
  if (room) return <RoomView key={room.id} room={room} />;
  // A room put back on launch shows once the hub says what rooms it has.
  if (activeRoom && !loaded) return <Waiting />;
  return <WorkSplit key={activeAgent ?? ""} base={activeAgent ?? ""} main={<DirectMessage />} />;
}

/** In place of a room or DM that's open but not loaded yet: not the empty
 *  Rooms, which would read as everything having closed. */
function Waiting() {
  return <main className="room room-empty" aria-label="Rooms" aria-busy="true" />;
}

type Tab = AgentTab;

const TABS: { id: Tab; label: string }[] = [
  { id: "chat", label: "Chat" },
  { id: "notices", label: "Notifications" },
  { id: "settings", label: "Settings" },
  { id: "access", label: "This computer" },
  { id: "connectors", label: "Connectors" },
  { id: "files", label: "Files" },
];

/** A DM: the one Rooms shows, or with `agent`, that agent's in a grid pane
 *  or the side panel — the conversation alone, under its own header. */
export function DirectMessage({ agent: inPane }: { agent?: string } = {}) {
  // Only what this conversation shows: the rest of the chat store changing
  // (another conversation streaming, someone's picture) leaves it be.
  const shownInRooms = useChat((s) => s.activeAgent);
  const activeAgent = inPane ?? shownInRooms;
  const roster = useChat((s) => s.roster);
  const hubs = useChat((s) => s.hubs);
  // A group's boss conversation is had with the agent of the DM beside it.
  const { agent: base, boss: overGroup } = splitKey(activeAgent ?? "");
  const agent = roster.find((a) => agentKey(a) === base);
  const groupName = useGroupName(overGroup?.group ?? "");
  const person = useChat((s) => (agent ? (s.me[agent.hubId]?.name ?? null) : null));
  const convo = useChat((s) => (activeAgent ? s.conversations[activeAgent] : undefined));
  const history = useChat((s) => (activeAgent ? s.histories[activeAgent] : undefined));
  const besideThread = useUi((u) => (activeAgent ? u.dmThreads[activeAgent] : undefined));
  const viewedThread = useThreads(parentOpenIn(activeAgent ?? ""));
  const openedThread = besideThread ?? viewedThread;
  const helpers = useThreadsAreHelpers(activeAgent ?? "");
  const children = useChat((s) => (helpers && activeAgent ? (s.channels[activeAgent] ?? NO_CHILDREN) : NO_CHILDREN));
  const { send, loadHistory, loadEarlier, watchDm, answerPrompt } = useChat(
    useShallow((s) => ({
      send: s.send,
      loadHistory: s.loadHistory,
      loadEarlier: s.loadEarlier,
      watchDm: s.watchDm,
      answerPrompt: s.answerPrompt,
    })),
  );
  const hub = hubs.find((h) => h.id === agent?.hubId);
  const local = hub?.local ?? false;
  // Its notifications and reminders have a tab where its hub keeps them.
  const notifies = useChat((s) => !!agent && !!s.hubFeatures[agent.hubId]?.has(NOTICES_FEATURE));
  const hubOffers = useChat((s) => (agent ? s.hubFeatures[agent.hubId] : undefined));
  const desk = useDesk((s) => s.hub);
  const drafts = useDrafts((s) => s.drafts);
  const { brain, provider } = useAgentBrain(agent, local);
  const fallback = useProviders((s) => s.fallback);
  const manager = useOverview((s) => s.manager);
  // The sessions overseen, counted: what each is doing isn't shown here.
  const trackedOverview = useOverview((s) => (s.overview ? s.overview.items.filter((i) => i.kind === "session").length : null));
  const trackedSessions = useDesk((s) => Object.values(localSessions(s.sessions)).filter((x) => x.state !== "closed").length);
  // Each agent's tab, kept while you visit others (and across launches).
  const tabs = useUi((u) => u.agentTabs);
  const setAgentTab = useUi((u) => u.setAgentTab);
  const rosterRead = useChat((s) => s.rosterRead);
  const rosterErrors = useChat((s) => s.rosterErrors);
  const [leaving, setLeaving] = useState<Tab | null>(null);
  const files = usePendingFiles();
  const drop = useFileDrop(files.add, files.setProblem);
  // Held here, not in the composer, so a message still uploading while
  // another tab is open is still sending when you come back.
  const [sending, setSending] = useState(false);
  const root = useRef<HTMLElement | null>(null);
  // Where "talk here" finds this DM, and lets its microphone go when it goes.
  useDmPresence(agent ? (activeAgent ?? null) : null, root);
  const scroller = useRef<HTMLDivElement | null>(null);
  const settled = !history || history.state === "ready" || history.state === "absent";
  const read = history?.state === "ready" || history?.state === "absent" || history?.state === "failed";
  const around = useChat((s) => (activeAgent ? s.around[activeAgent] : undefined));
  // Where you're reading stays put; at the newest message, it follows,
  // unless what's shown is the stretch around a search match.
  const stay = useStayPut(activeAgent ? `dm:${activeAgent}` : null, read, !around);
  // How far the DM was read when it opened, once that's known (null: not
  // at all), and the message its New line goes before once the
  // conversation is read (null: none).
  const readsLoaded = useReads((s) => s.loaded);
  const readAtOpen = useRef<ReadPoint | null | undefined>(undefined);
  if (readAtOpen.current === undefined && readsLoaded && activeAgent) readAtOpen.current = useReads.getState().dms[activeAgent] ?? null;
  const newLine = useRef<string | null | undefined>(undefined);
  // The newest message's time when you last were at the end: Jump to
  // latest counts what the agent said after it.
  const leftAt = useRef(0);
  // What an edit set aside, hidden at once; your latest message being
  // edited, and why it can't be when it can't.
  const aside = useChat((s) => (activeAgent ? s.setAside[activeAgent] : undefined));
  const queuedCount = useChat((s) => (activeAgent ? (s.queues[activeAgent]?.items.length ?? 0) : 0));
  const editLast = useChat((s) => s.editLast);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [editNote, setEditNote] = useState<string | null>(null);
  // Your message whose Delete is being confirmed, in place; the answers to
  // ones you deleted, until the hub says so itself.
  const [deleting, setDeleting] = useState<string | null>(null);
  const orphans = useChat((s) => (activeAgent ? s.orphans[activeAgent] : undefined));
  useEffect(() => {
    if (!editNote) return;
    const t = setTimeout(() => setEditNote(null), NOTE_MS);
    return () => clearTimeout(t);
  }, [editNote]);
  const seenThen = useRef<Set<string>>(new Set());
  // ⌘F: the search, the stretch of the chat shown around a match not
  // loaded, and the match to show once it's rendered.
  const [searching, setSearching] = useState(false);
  // Which Updates control takes focus once the other is pressed.
  const updatesFocus = useRef<UpdatesFocus>(null);
  // The threads on this DM's messages, and the one open beside it.
  const threads = useDmThreads(activeAgent ?? null);
  const openThread = useUi((u) => u.setDmThread);
  // Always replying in a thread: each new message starts one, and the chat
  // reads as the list of them. Only where a thread can show beside it.
  const always = useRepliesInThreads(activeAgent);
  const detached = useDesk((s) => s.detached);
  const starting = useChat((s) => (activeAgent ? s.starting[activeAgent] : undefined));
  const search = useDmSearch(hub, agent?.id ?? "");
  const showAround = useChat((s) => s.showAround);
  const leaveAround = useChat((s) => s.leaveAround);
  const toShowAt = useRef<string | null>(null);
  // What's shown, worked out again only when a message it's made of
  // changes: not on each of a turn's beats, steps and progress.
  const liveShown = useChat(useShallow((s) => liveShownOf(activeAgent ? s.conversations[activeAgent] : undefined)));
  const byClientIds = !!convo?.features?.has(FEATURES.clientIds);
  const timeline = useMemo(
    () => timelineOf({ kept: history?.messages ?? [], loadedAt: history?.loadedAt ?? null, live: liveShown, around, byClientIds, starting, aside }),
    [history?.messages, history?.loadedAt, liveShown, around, byClientIds, starting, aside],
  );
  const formsDone = useMemo(() => formsAnswered(timeline.shown), [timeline.shown]);
  const drawer = useStepsDrawer();
  const slot = useTurnSlot(isRunning(convo) && !answeringIn(convo), timeline.shown.findLast((m) => m.role === "user")?.id ?? null, stay);
  const [paneEl, setPaneEl] = useState<HTMLDivElement | null>(null);
  const scrollerRef = useCallback(
    (el: HTMLDivElement | null) => {
      scroller.current = el;
      setPaneEl(el);
      stay.pane(el);
    },
    [stay.pane],
  );
  const chosen = search.current >= 0 ? (search.matches[search.current]?.id ?? null) : null;
  useSearchMarks(paneEl, searching ? termsOf(search.q) : [], chosen, `${history?.messages.length}:${convo?.messages.length}:${around?.around}`);
  /** The newest message, leaving a stretch shown around a match. */
  const latest = useCallback(() => {
    if (activeAgent) leaveAround(activeAgent);
    stay.toLatest();
  }, [activeAgent, leaveAround, stay.toLatest]);
  const picked: Tab = inPane || overGroup ? "chat" : (activeAgent && tabs[activeAgent]) || "chat";
  const tab: Tab = picked === "notices" && !notifies ? "chat" : picked;
  // The conversation is read while it's on screen, wherever this shows:
  // through the newest of the hub's copies of what the agent said, or the
  // newest its hub counts unread, whichever is later.
  const outOfSight = useOutOfSight();
  const counted = useUnread((s) => (activeAgent ? s.dms[activeAgent]?.last : undefined));
  const newest = useMemo(() => {
    const said = (history?.messages ?? []).findLast((m) => m.role !== "user");
    const mine = said ? { at: said.at, message: said.id } : null;
    if (!counted) return mine;
    return mine && !after({ createdAt: counted.at }, mine.at) ? mine : { at: counted.at, message: counted.message_id };
  }, [history?.messages, counted]);
  // A boss conversation isn't the DM: what it says leaves the DM's reads be.
  useOnScreen(agent && !overGroup ? { kind: "dm", hub: agent.hubId, agent: agent.id } : null, scroller, newest, {
    enabled: tab === "chat" && !outOfSight,
  });
  // Where a boss's conversation stands, read again as its turns and
  // messages come and go.
  const bossState = useBossState(activeAgent, hub, agent?.id, tab === "chat" && !outOfSight, `${isRunning(convo)}:${history?.messages.length}`);
  const conversation = conversing(bossState);
  const standing = shownStanding(bossState);
  const overseeing = local && agent && manager?.agentId === agent.id && manager.level ? manager.level : null;
  // A boss that runs as one conversation has its updates only where its
  // hub answers for them; which of its working notes show follows them,
  // wherever its conversation shows.
  const bossUpdates = useBossUpdates(conversation ? activeAgent : null, hub, agent?.id, tab === "chat" && !outOfSight);
  const updatesHere = !conversation || !!bossUpdates;
  const threadsOf = new Map(threads.map((t) => [t.parent, t]));
  const helperOf = useMemo(() => helpersByAnchor(children), [children]);
  // A helper's answers, by the row it is on, and the rows they answer.
  const answered = useMemo(() => {
    const by = answersByAnchor(timeline.shown);
    return {
      on: new Map(timeline.shown.filter((m) => helperOf.has(m.id)).map((m) => [m.id, answersTo(by, m)])),
      asked: new Map(timeline.shown.flatMap((m) => (m.clientId ? [[m.id, m] as const, [m.clientId, m] as const] : [[m.id, m] as const]))),
    };
  }, [timeline.shown, helperOf]);
  const helpersSaid = helpersLine(children);
  // What your setting hides, in runs; never what search or a link shows,
  // nor a note your thread is on.
  const notes = useWorkingNotes(timeline.shown, {
    chat: activeAgent ?? "",
    conversation,
    updates: bossUpdates,
    live: (m) => !around && !timeline.keptIds.has(m.id),
    keeps: (m) => m.id === chosen || m.id === toShowAt.current || !!m.startsThread || threadsOf.has(m.id) || m.id === openedThread || helperOf.has(m.id),
  });
  const known = !!inPane && roster.some((a) => agentKey(a) === splitKey(inPane).agent);
  useEffect(() => {
    if (inPane && known) watchDm(inPane);
  }, [inPane, known, watchDm]);

  // Every render may change what's shown: kept where it was, or at the end.
  useLayoutEffect(() => {
    slot.fit();
    const match = toShowAt.current;
    if (match && paneEl?.querySelector(`[data-message-id="${CSS.escape(match)}"]`)) {
      toShowAt.current = null;
      stay.showAt(match, Math.round((paneEl.clientHeight ?? 0) / 3));
    } else stay.keep();
  });

  const earlier = useCallback(() => {
    if (!activeAgent || !history?.more || history.earlier === "loading") return;
    void loadEarlier(activeAgent);
  }, [activeAgent, history?.more, history?.earlier, loadEarlier]);

  const submitForm = useCallback(
    (summary: string, values: Record<string, unknown>) =>
      !!activeAgent && (sayInTalk(activeAgent, formAnswer(summary, values), summary) || send(activeAgent, formAnswer(summary, values))),
    [activeAgent, send],
  );
  const retrySend = useChat((s) => s.retry);
  const discardSend = useChat((s) => s.discard);
  const retry = useCallback((id: string) => void (activeAgent && retrySend(activeAgent, id)), [activeAgent, retrySend]);
  const discard = useCallback((id: string) => activeAgent && discardSend(activeAgent, id), [activeAgent, discardSend]);

  // What every message is shown with, kept the same while it is, so a
  // message renders again only when it changes.
  const hubId = agent?.hubId ?? null;
  const agentId = agent?.id ?? null;
  const origin = useMemo(() => (hubId && agentId ? { hub: hubId, agent: agentId } : undefined), [hubId, agentId]);
  // Who sent a message on is the hub's to say; where it doesn't, its
  // wording tells, on this computer, where the overseer is (under the name it
  // had then).
  const overseerId = local ? (manager?.agentId ?? null) : null;
  const sentOn = useMemo(() => {
    const crew = local ? roster.filter((a) => a.hubId === hubId).flatMap((a) => [a.name, a.id]) : [];
    const overseer = overseerId ? (roster.find((a) => a.hubId === hubId && a.id === overseerId)?.name ?? null) : null;
    return { local, crew, overseer, person };
  }, [local, roster, hubId, overseerId, person]);

  // What the composer is handed, the same function across renders: a turn's
  // frames draw the conversation again, never what you're typing in.
  const editLastSent = useStable(() => startEdit());
  const editGivenBack = useStable((why: string, restored: boolean) =>
    setEditNote(`${agent?.name}’s hub didn’t take your edit${why ? ` (${why})` : ""}.${restored ? " Your words are back in the box." : ""}`),
  );
  const threadStarted = useStable((id: string) => {
    latest();
    // Beside the DM in Rooms; a pane or the side panel stays as it is, its
    // chip saying the reply is coming.
    if (!inPane && activeAgent) openThread(activeAgent, id);
  });

  if (inPane && (!agent || !convo)) {
    return (
      <div className="pane-note">
        <p className="muted small">{agent ? "Connecting…" : "This agent isn’t on any hub Desk is paired with right now."}</p>
      </div>
    );
  }
  if (!agent || !activeAgent || !convo) {
    // The DM put back on launch, until its hub's roster is read.
    const hubId = activeAgent?.split("/")[0] ?? "";
    if (activeAgent && (!rosterRead || hubId in rosterErrors || (agent && !convo))) return <Waiting />;
    return (
      <main className="room room-empty" aria-label="Rooms">
        <h1 className="display-lg">Rooms</h1>
        <p className="muted">
          Pick a room, or someone from Crew to talk to them directly. Local agents and agents on every paired hub are listed
          there.
        </p>
      </main>
    );
  }

  const unsaved = dirtyFiles(drafts, activeAgent);
  const go = (next: Tab) => setAgentTab(activeAgent, next);
  const choose = (next: Tab) => (tab === "files" && next !== "files" && unsaved.length > 0 ? setLeaving(next) : go(next));
  const shownTabs = overGroup
    ? []
    : TABS.filter((t) => (local || (t.id !== "files" && t.id !== "access" && t.id !== "connectors")) && (notifies || t.id !== "notices"));
  // What the hub reports stands in until the providers list says more; your
  // own route, where your turns take it, is what they run on.
  const brainSubtitle =
    local && brain && provider && !fallback && !yourRoute(agent)
      ? [hub?.label ?? "This computer", brainLine(brain, provider)].join(" · ")
      : describeAgent(agent, hub?.label ?? agent.hubId);
  // The overseer's line says its brain too, as every other agent's does.
  const brainShown = local && brain && provider && !fallback ? brainLine(brain, provider) : "";
  const subtitle = overGroup
    ? `Boss of ${groupName ?? "a group"} · on ${hub?.label ?? agent.hubId}`
    : overseeing && tab === "chat"
      ? [overseeingLine(roster, agent, trackedOverview ?? trackedSessions, overseeing), brainShown].filter(Boolean).join(" · ")
      : brainSubtitle;
  const Root = inPane ? "div" : "main";
  // Working, or a streamed turn not yet said to have ended (for a grace).
  const busy = isRunning(convo);
  const pending = workingRowOf(convo);
  const answering = answeringOf(convo);
  // A boss's own turn answering you in a thread works there, its live notes
  // with it: here only a pointer to it, and nothing you send waits on it.
  const answersIn = answeringIn(convo);
  const { shown, reactionsOn, cards, keptIds } = timeline;
  // An exercise you've written since is done: it stays locked, so a reload
  // never sends its results again.
  const lastYours = shown.findLastIndex((m) => m.role === "user");
  // Your latest message, what ↑ and Edit replace: one you typed, not one
  // the overseer sent on, a command, or one that never got there.
  const mineAt = shown.findLastIndex((m) => m.role === "user" && !m.undelivered && !m.command && !m.moved && !relayedOf(m, sentOn));
  const mine = mineAt >= 0 ? shown[mineAt] : undefined;
  // Around a search match, the chat is a stretch of its past: nothing is
  // edited or deleted from there. And only where the hub says which kept
  // row each live message became: what's set aside is then known by id.
  const editable = !around && !!convo.features?.has(FEATURES.edit) && !!convo.features?.has(FEATURES.clientIds);
  const whyNot = !mine
    ? null
    : mine.startsThread
      ? "A message that started a thread can’t be edited. Reply in its thread instead."
      : busy
      ? `You can edit your last message once ${agent.name} has finished replying.`
      : queuedCount > 0
        ? "You can edit your last message once your queued messages have gone."
        : !(history?.messages ?? []).some((k) => k.id === mine.id)
          ? `You can edit your last message once ${agent.name}’s hub has saved it.`
          : mine.attachments?.length
            ? "A message with files can’t be edited. Send a new one instead."
            : null;
  const deletable = !around && !!convo.features?.has(FEATURES.delete);
  // What its hub offers, as the chat's own connection said, else as the hub
  // said elsewhere while this chat connects.
  const offered = convo.features ?? hubOffers;
  // A group's boss conversation has no threads: its hub keeps them on the DM.
  const threadable = !around && !overGroup && !!offered?.has(FEATURES.dmThreads);
  // A boss with work channels gives each piece of work its own already.
  const canThread = !overGroup && canStartThreads(offered) && !channelsOn(bossUpdates, offered);
  const noThreads = hub ? whyNoThreads(hub, agent.name, offered, overGroup ? (groupName ?? "the group") : undefined) : null;
  // Beside the DM in Rooms; from a pane or the side panel a thread opens
  // there. A grid in a window of its own has no Rooms to open it in.
  const threading = always && canThread && !around && !detached;
  const yours = (m: ChatMessage) =>
    m.role === "user" && (!m.author || m.author.kind === "you") && !m.undelivered && !m.command && !m.moved && !relayedOf(m, sentOn);
  // A line pointing to a work channel, or your words moved to one, is no
  // message to start a thread on.
  const threadsFrom = (m: ChatMessage) => threadable && keptIds.has(m.id) && !m.command && !m.startsThread && !m.moved && !m.pointer;
  const startDelete = (m: ChatMessage) => {
    // Its turn may still be reading it; and the hub knows it only once kept.
    if (busy) return setEditNote(`You can delete a message once ${agent.name} has finished replying.`);
    if (!keptIds.has(m.id)) return setEditNote(`You can delete it once ${agent.name}’s hub has saved it.`);
    setEditing(null);
    setDeleting(m.id);
  };
  const orphanSet = new Set(orphans ?? []);
  /** Shows match `i` in place: at once when it's shown, else once the
   *  stretch around it is read. */
  const pick = (i: number) => {
    const m = search.matches[i];
    if (!m) return;
    search.setCurrent(i);
    toShowAt.current = m.id;
    if (shown.some((x) => x.id === m.id)) return stay.keep();
    showAround(activeAgent, m.id).catch((e: unknown) => {
      if (toShowAt.current === m.id) toShowAt.current = null;
      setEditNote(e instanceof Error ? e.message : String(e));
    });
  };
  const step = (by: 1 | -1) => {
    const n = search.matches.length;
    if (!n) return;
    pick(Math.min(n - 1, Math.max(0, search.current + by)));
  };
  const closeSearch = () => {
    toShowAt.current = null;
    setSearching(false);
    search.setQ("");
  };
  const startEdit = () => {
    if (!mine || !editable) return;
    if (whyNot) return setEditNote(whyNot);
    setDeleting(null);
    const after = shown.slice(mineAt);
    setEditing({
      id: mine.id,
      text: mine.content,
      aside: after.flatMap((m) => (m.clientId ? [m.id, m.clientId] : [m.id])),
      did: after.slice(1).flatMap((m) => m.steps ?? []),
    });
  };
  if (newLine.current === undefined && read && readAtOpen.current !== undefined) {
    const r = readAtOpen.current;
    const unread = r ? shown.filter((m) => ms(m.at) > ms(r.at)) : [];
    // A plain notice is for you unless its DM is a boss's conversation: it
    // waits until that's known.
    if (bossState !== undefined || !unread.some((m) => m.delivery === "notice" && !m.notice))
      newLine.current = unread.find((m) => forYou(m, conversation))?.id ?? null;
  }
  // Only while following the newest: held with the end in sight, what
  // arrives next may land out of sight before the pill is measured.
  if (stay.following()) {
    leftAt.current = shown.reduce((t, m) => Math.max(t, ms(m.at)), 0);
    // By id and by what it says: a kept copy that takes a live message's
    // place (another id, the hub's time) isn't new.
    seenThen.current = new Set(shown.flatMap((m) => [m.id, saidKey(m)]));
  }
  // Only what the agent said counts: not what you sent, nor your queue
  // going as a message, nor a boss's working notes and notices.
  const arrived = stay.away ? shown.filter((m) => forYou(m, conversation) && !seenThen.current.has(m.id) && !seenThen.current.has(saidKey(m)) && ms(m.at) >= leftAt.current).length : 0;

  const chat = tab !== "settings" && tab !== "notices" && !((tab === "files" || tab === "access" || tab === "connectors") && local);
  return (
    <Root
      ref={(el: HTMLElement | null) => {
        root.current = el;
      }}
      className={`${inPane ? "room room-in-pane" : "room"} drop-target`}
      aria-label={overGroup ? `${agent.name}, boss of ${groupName ?? "a group"}` : `Conversation with ${agent.name}`}
      {...(chat ? drop.handlers : {})}
      onKeyDown={(e) => {
        if (searching && e.key === "Escape" && !e.defaultPrevented) {
          e.preventDefault();
          closeSearch();
          return;
        }
        // ⌘F searches the chat's whole history, on a hub that can.
        if (tab === "chat" && (e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "f" && convo.features?.has(FEATURES.search)) {
          e.preventDefault();
          setSearching(true);
          return;
        }
        // End goes to the newest message: not from a field (where it moves
        // the caret), but from the composer when nothing's typed in it.
        if (tab !== "chat" || e.key !== "End" || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
        const t = e.target;
        const field = t instanceof Element && t.closest("input, textarea, select, [contenteditable]:not([contenteditable='false'])");
        if (field && !(t instanceof HTMLTextAreaElement && t.closest("[data-composer]") && t.value === "")) return;
        e.preventDefault();
        latest();
      }}
    >
      {!inPane && (
        <header className="room-head">
          <AgentMark agent={agentKey(agent)} name={agent.name} size="lg" />
          <span className="room-title">
            <span className="room-title-name">
              <h1 className="display-lg">{agent.name}</h1>
              {overGroup ? <BossedGroupChip group={overGroup.group} boss={agent.name} /> : <GroupChip item={agentItem(agent)} />}
              <AgentChip chatKey={activeAgent} convo={convo} />
            </span>
            <span className="faint small">
              {subtitle}
              {helpers ? (helpersSaid ? ` · ${helpersSaid}` : "") : threadsWorking(threads) ? ` · ${threadsWorking(threads)}` : ""}
              {convo.connected ? "" : " · reconnecting…"}
            </span>
          </span>
          {shownTabs.length > 0 && (
            <div className="tabs agent-tabs" role="tablist" aria-label={agent.name}>
              {shownTabs.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  id={`agent-tab-${t.id}`}
                  aria-selected={tab === t.id}
                  aria-controls="agent-tab-panel"
                  onClick={() => choose(t.id)}
                >
                  {t.label}
                </button>
              ))}
            </div>
          )}
          {overseeing && updatesHere && tab === "chat" && !searching && <ShowUpdates agent={agentKey(agent)} focus={updatesFocus} />}
        </header>
      )}
      {tab === "notices" ? (
        <div className="agent-panel" role="tabpanel" id="agent-tab-panel" aria-labelledby="agent-tab-notices">
          <AgentHistory agent={agent} />
        </div>
      ) : tab === "settings" ? (
        <div className="agent-panel" role="tabpanel" id="agent-tab-panel" aria-labelledby="agent-tab-settings">
          <AgentSettings agent={agent} hub={hub} onOpenFiles={() => go("files")} />
        </div>
      ) : tab === "access" && local ? (
        <div className="agent-panel" role="tabpanel" id="agent-tab-panel" aria-labelledby="agent-tab-access">
          <AgentAccess agent={agent} />
        </div>
      ) : tab === "connectors" && local ? (
        <div className="agent-panel" role="tabpanel" id="agent-tab-panel" aria-labelledby="agent-tab-connectors">
          <AgentConnectors key={agentKey(agent)} agent={agent} />
        </div>
      ) : tab === "files" && local ? (
        <div className="agent-panel" role="tabpanel" id="agent-tab-panel" aria-labelledby="agent-tab-files">
          <AgentFiles agent={agent} />
        </div>
      ) : (
        <>
          {standing && hub && <BossBanner key={`${activeAgent}:${standing.paused?.at ?? ""}`} chatKey={activeAgent} hub={hub} agent={agent.id} name={agent.name} standing={standing} />}
          {conversation && hub && <BossConversationWork chatKey={activeAgent} hub={hub} boss={agent} shown={!outOfSight} />}
          {searching && <SearchBar s={search} name={agent.name} onStep={step} onClose={closeSearch} />}
          <div className={searching ? "dm-body dm-body-searching" : "dm-body"}>
          <div className="timeline">
            <div
              ref={scrollerRef}
              className="room-scroll dm-scroll"
              role={inPane || overGroup ? undefined : "tabpanel"}
              id={inPane || overGroup ? undefined : "agent-tab-panel"}
              aria-labelledby={inPane || overGroup ? undefined : "agent-tab-chat"}
              onScroll={(e) => {
                if (e.currentTarget.scrollTop < 80 && history?.earlier === "idle") earlier();
              }}
            >
              <div ref={slot.list} className="dm-list">
                {noThreads && (
                  <div className="history-note" role="note">
                    <span className="faint small">{noThreads}</span>
                  </div>
                )}
                {history?.more && (
                  <div className="history-note">
                    {history.earlier === "failed" ? (
                      <span className="faint small">
                        Couldn’t load earlier messages.{" "}
                        <button type="button" className="link small" onClick={earlier}>
                          Try again
                        </button>
                      </span>
                    ) : (
                      <button type="button" className="link small" disabled={history.earlier === "loading"} onClick={earlier}>
                        {history.earlier === "loading" ? "Loading earlier messages…" : "Load earlier messages"}
                      </button>
                    )}
                  </div>
                )}
                {history?.state === "failed" && (
                  <div className="history-note">
                    <span className="faint small">
                      Couldn’t load your earlier conversation.{" "}
                      <button type="button" className="link small" onClick={() => void loadHistory(activeAgent)}>
                        Try again
                      </button>
                    </span>
                  </div>
                )}
                {history?.state === "loading" && shown.length === 0 && (
                  <div className="history-note">
                    <span className="faint small">Loading your conversation…</span>
                  </div>
                )}
                {settled && shown.length === 0 && !convo.working && (
                  <div className="history-note">
                    <span className="faint small">This is the start of your conversation with {agent.name}.</span>
                  </div>
                )}
                {shown.map((m, i) =>
                  notes.away.has(m.id) ? (
                    <HiddenNotes key={m.id} run={notes.runs.get(m.id)} onShow={notes.open} />
                  ) : (
                    <Fragment key={m.id}>
                      {m.id === newLine.current && (
                        <div className="new-divider" role="separator" aria-label="New messages">
                          <span>New</span>
                        </div>
                      )}
                      <div
                        className={`room-msg${editing && editing.id !== m.id && editing.aside.includes(m.id) ? " msg-dim" : ""}${openedThread === m.id ? " thread-open" : ""}${m.startsThread ? " thread-start" : ""}`}
                        // A conversation of its own: opened by a click anywhere on it
                        // (not a link, a button or a selection).
                        onClick={
                          m.startsThread && !overGroup
                            ? (e) => {
                                const t = e.target;
                                if (t instanceof Element && t.closest("a, button, input, textarea, select, summary, [role='button'], .msg-confirm")) return;
                                if (window.getSelection()?.toString()) return;
                                openDmThread(activeAgent, m.id, !!inPane);
                              }
                            : undefined
                        }
                      >
                        {helpers && isAnswerRow(m) && <AnswerQuote agent={activeAgent} message={m} asked={answered.asked.get(m.replyTo!)} inPane={!!inPane} />}
                        <DmMessage
                          message={m}
                          author={agent.name}
                          authorKey={agentKey(agent)}
                          youOn={agent.hubId}
                          home={hub?.label}
                          sentOn={sentOn}
                          origin={origin}
                          onSubmitForm={submitForm}
                          onRetry={retry}
                          onRemove={discard}
                          orphan={!!m.answeredDeleted || orphanSet.has(m.id)}
                          answered={exerciseAnswered(m, i, lastYours) || !!formsDone.get(m.id)?.every(Boolean)}
                          {...notes.shownWith(m)}
                          {...cards.get(m.id)}
                        />
                        <Reactions emoji={reactionsOn.get(m.id)} />
                        {m.role === "assistant" && (
                          <TurnOutcome
                            chatKey={activeAgent}
                            message={m}
                            asked={askedBy(shown, m, i)}
                            done={convo.done?.[m.id]}
                            latest={i === shown.length - 1 && !convo.working}
                            stepsOpen={drawer.shows === m.id}
                            onSteps={drawer.openMessage}
                          />
                        )}
                        {!editing &&
                          deleting !== m.id &&
                          (helperOf.has(m.id) ? (
                            <HelperChip agent={activeAgent} message={m} helper={helperOf.get(m.id)!} thread={threadsOf.get(m.id)} answers={answered.on.get(m.id) ?? NO_ANSWERS} inPane={!!inPane} />
                          ) : m.startsThread ? (
                            !overGroup && <StartedChip agent={activeAgent} hub={agent.hubId} name={agent.name} parent={m.id} thread={threadsOf.get(m.id)} inPane={!!inPane} />
                          ) : (
                            threadsOf.has(m.id) && <ThreadChip agent={activeAgent} hub={agent.hubId} name={agent.name} thread={threadsOf.get(m.id)!} inPane={!!inPane} />
                          ))}
                        {!editing && deleting !== m.id && ((editable && m === mine && !m.startsThread) || (deletable && yours(m)) || threadsFrom(m)) && (
                          <span className="msg-actions" role="toolbar" aria-label="Message actions">
                            {threadsFrom(m) && (
                              <button type="button" className="msg-action" title="Reply in thread" onClick={() => openDmThread(activeAgent, m.id, !!inPane)}>
                                Reply in thread
                              </button>
                            )}
                            {editable && m === mine && !m.startsThread && (
                              <button type="button" className="msg-action" title={whyNot ?? "Edit (↑)"} onClick={startEdit}>
                                Edit
                              </button>
                            )}
                            {deletable && yours(m) && (
                              <button type="button" className="msg-action msg-action-danger" onClick={() => startDelete(m)}>
                                Delete
                              </button>
                            )}
                          </span>
                        )}
                        {deleting === m.id && hub && (
                          <DeleteConfirm
                            hub={hub}
                            agentKey={activeAgent}
                            agentId={agent.id}
                            name={agent.name}
                            message={m}
                            replies={repliesTo(shown, m)}
                            onClose={() => setDeleting(null)}
                          />
                        )}
                      </div>
                    </Fragment>
                  ),
                )}
                {/* Desk's own agent says the setup in its DM while it's open. */}
                <SetupInDm agent={agent} />
                {convo.prompts.map((p) => (
                  <PromptCard
                    key={p.requestId}
                    prompt={p}
                    agent={activeAgent}
                    onAnswer={(choice) => answerPrompt(activeAgent, p.requestId, choice)}
                  />
                ))}
                {answersIn ? (
                  <ThreadWorking agent={activeAgent} name={agent.name} parent={answersIn} inPane={!!inPane} />
                ) : (
                  <AgentTurn chatKey={activeAgent} agent={agentKey(agent)} name={agent.name} convo={convo} answering={answering} tools={pending?.tools}>
                    <PendingSetups origin={origin} message={pending} before={shown.findLast((m) => m.role === "user")?.at} />
                  </AgentTurn>
                )}
                {slot.held && <div ref={slot.spacer} className="turn-slot" aria-hidden="true" />}
              </div>
            </div>
            {around && (
              <div className="history-note timeline-older" role="status">
                <span className="faint small">Viewing older messages · </span>
                <button type="button" className="link small" onClick={latest}>
                  Jump to latest
                </button>
              </div>
            )}
            {(stay.away || around) && <JumpPill arrived={arrived} endKey onClick={latest} />}
            {drawer.target && (
              <StepsDrawer
                chatKey={activeAgent}
                name={agent.name}
                target={drawer.target}
                opened={drawer.opened}
                convo={convo}
                tools={pending?.tools}
                shown={shown}
                onTarget={drawer.setTarget}
                onClose={drawer.close}
              />
            )}
          </div>
          {searching && <SearchResults s={search} name={agent.name} onPick={pick} />}
          {/* How the boss tells you things, beside its chat. */}
          {overseeing && updatesHere && !searching && !inPane && (
            <UpdatesBeside agent={agent} boss={conversation ? (activeAgent ?? undefined) : undefined} focus={updatesFocus} />
          )}
          </div>
          <ActivityLine
            turnKey={activeAgent}
            queueKey={activeAgent}
            name={agent.name}
            convo={convo}
            tools={pending?.tools}
            connected={convo.connected}
            elsewhere={answersIn}
            last={lastTurn(shown, convo.done)}
            open={drawer.target?.kind === "live"}
            shows={drawer.shows}
            onOpen={drawer.open}
          />
          {editNote && (
            <p className="composer-note small" role="status">
              {editNote}
            </p>
          )}
          {editing ? (
            <EditLast
              name={agent.name}
              editing={editing}
              onCancel={() => setEditing(null)}
              onSave={(text) => {
                const why = editLast(activeAgent, editing.id, editing.aside, text);
                if (why)
                  return setEditNote(
                    why === "busy"
                      ? `You can edit your last message once ${agent.name} has finished replying.`
                      : why === "queued"
                        ? "You can edit your last message once your queued messages have gone."
                        : unreachable(agent.name),
                  );
                setEditing(null);
                latest();
              }}
            />
          ) : (
          <DmComposer
            onEditLast={editLastSent}
            onEditBack={editGivenBack}
            to={activeAgent}
            agent={agent}
            hub={hub}
            busy={busy}
            followsUp={conversation}
            inThread={!!answersIn}
            connected={convo.connected}
            overseeing={!!overseeing}
            onThisComputer={!!local}
            inPane={!!inPane}
            files={files}
            sending={sending}
            setSending={setSending}
            onSent={latest}
            away={stay.away}
            threading={threading}
            canThread={canThread && !detached}
            onThreadStarted={threadStarted}
          />
          )}
          {drop.dragging && <DropOverlay to={agent.name} />}
        </>
      )}
      {leaving && (
        <LeaveFiles
          files={unsaved}
          onKeep={() => setLeaving(null)}
          onDiscard={() => {
            discardDrafts(agent);
            go(leaving);
            setLeaving(null);
          }}
          onSave={async () => {
            if (!desk) return;
            for (const f of unsaved) await saveDraft(desk, agent, f);
            go(leaving);
            setLeaving(null);
          }}
        />
      )}
      <CopyOnSelect el={paneEl} />
    </Root>
  );
}

/** A message in a DM, rendered again only when it, or how it's shown,
 *  changes: not while you type, nor as another message streams in. */
export const DmMessage = memo(function DmMessage({
  message,
  sentOn,
  orphan,
  conversation,
  ...shown
}: Omit<ComponentProps<typeof Message>, "relayed" | "chips"> & {
  message: ChatMessage;
  sentOn: Parameters<typeof relayedOf>[1];
  /** It answered a message you deleted since. */
  orphan?: boolean;
  /** The DM is a boss's one conversation: the hub's plain notices in it
   *  are compact rows, as its conversation's notices always are. */
  conversation?: boolean;
}) {
  const relayed = useMemo(() => relayedOf(message, sentOn), [message, sentOn]);
  const chips = useMemo(() => (orphan ? <span className="faint small msg-note msg-orphan">Answered a deleted message</span> : undefined), [orphan]);
  const said = useMemo(() => (message.told ? { ...message, delivery: undefined } : message), [message]);
  if (message.pointer) return <PointerRow message={message} />;
  if (message.moved) return <MovedRow message={message} />;
  if (message.slackDraft && shown.youOn) return <SlackDraftCard hubId={shown.youOn} id={message.slackDraft} agent={shown.author} />;
  if (message.desk?.item && offersMove(message.desk.item)) return <MoveOffer message={message} item={message.desk.item} boss={shown.author} hubId={shown.youOn ?? null} />;
  if (message.talk && shown.origin) return <TalkRow message={message} talk={message.talk} hubId={shown.origin.hub} again={!!shown.talkAgain} />;
  if (noticeRow(message, !!conversation)) return <NoticeRow message={message} />;
  return <Message message={said} relayed={relayed} steps={message.steps} stepsInChip chips={chips} {...shown} />;
});

/** The answers to your message `m` in `shown`: those its turn said, by its
 *  client id, else what follows it until your next message. */
const repliesTo = (shown: readonly ChatMessage[], m: ChatMessage): string[] => {
  // A message that started a thread was answered there, and the thread goes with it.
  if (m.startsThread) return [];
  const said = m.clientId ? shown.filter((x) => x.role === "assistant" && x.replyTo === m.clientId) : [];
  if (said.length) return said.map((x) => x.id);
  // Not said: what the agent said after it, until your next message, that
  // answers nothing else. The hub's next read says for sure.
  const from = shown.indexOf(m) + 1;
  const next = shown.findIndex((x, i) => i >= from && x.role === "user");
  return shown
    .slice(from, next < 0 ? undefined : next)
    .filter((x) => x.role === "assistant" && !x.replyTo)
    .map((x) => x.id);
};

/** Deleting your message, confirmed in place: what the agent saved from it,
 *  to forget too (ticked), and Delete. */
function DeleteConfirm({
  hub,
  agentKey: key,
  agentId,
  name,
  message,
  replies,
  onClose,
}: {
  hub: HubAccount;
  agentKey: string;
  agentId: string;
  name: string;
  message: ChatMessage;
  replies: string[];
  onClose: () => void;
}) {
  const deleteMine = useChat((s) => s.deleteMine);
  const [memories, setMemories] = useState<SavedMemory[] | null>(null);
  const [unchecked, setUnchecked] = useState(false);
  const [forget, setForget] = useState(true);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    memoriesFrom(hub, agentId, message.id).then(
      (m) => live && setMemories(m),
      // Not known: nothing to offer forgetting, said so, and the message
      // may still go.
      () => {
        if (!live) return;
        setMemories([]);
        setUnchecked(true);
      },
    );
    return () => {
      live = false;
    };
  }, [hub, agentId, message.id]);
  const remove = () => {
    setBusy(true);
    setProblem(null);
    const ids = message.clientId ? [message.id, message.clientId] : [message.id];
    deleteMine(key, message.id, ids, replies, forget && memories ? memories.map((m) => m.id) : []).then(onClose, (e: unknown) => {
      setProblem(e instanceof Error ? e.message : String(e));
      setBusy(false);
    });
  };
  const n = memories?.length ?? 0;
  return (
    <div
      className="msg-confirm"
      role="group"
      aria-label="Delete this message?"
      onKeyDown={(e) => {
        if (e.key !== "Escape" || busy) return;
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }}
    >
      <div>
        <b>Delete this message?</b> <span className="faint small">It leaves this chat and everything {name} sees from now on.</span>
      </div>
      {memories === null ? (
        <span className="faint small">Checking what {name} saved from it…</span>
      ) : (
        n > 0 && (
          <label className="msg-confirm-forget">
            <input type="checkbox" checked={forget} onChange={(e) => setForget(e.target.checked)} />
            <span>
              Also forget what {name} saved from it. {name} saved {n === 1 ? "1 memory" : `${n} memories`} from this message:{" "}
              {memories.map((m, i) => (
                <Fragment key={m.id}>
                  {i > 0 && "; "}
                  <i>“{m.text}”</i>
                </Fragment>
              ))}
              .
            </span>
          </label>
        )
      )}
      {unchecked && (
        <span className="faint small">
          Couldn’t check what {name} saved from it, so nothing {name} saved will be forgotten.
        </span>
      )}
      {problem && <span className="small state-blocked">{problem}</span>}
      <div className="msg-confirm-row">
        <button type="button" className="btn btn-ghost" autoFocus onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="btn btn-danger" disabled={busy || memories === null} onClick={remove}>
          {busy ? "Deleting…" : "Delete"}
        </button>
      </div>
    </div>
  );
}

/** How long a note on why you can't edit stays. */
const NOTE_MS = 6000;

/** Your latest sent message, being edited: its kept id and text, what
 *  saving sets aside (it and what followed, by id and client id), and what
 *  the reply being set aside did. */
interface Editing {
  id: string;
  text: string;
  aside: string[];
  did: Step[];
}

/** The composer while you edit your latest message: the new version, what
 *  the reply to the old one already did, and Save and ask again. */
function EditLast({ name, editing, onCancel, onSave }: { name: string; editing: Editing; onCancel: () => void; onSave: (text: string) => void }) {
  const [text, setText] = useState(editing.text);
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  const save = () => {
    if (!text.trim()) return;
    if (text.trim() === editing.text.trim()) return onCancel();
    onSave(text);
  };
  const n = editing.did.length;
  return (
    <form
      className="composer composer-edit"
      data-composer=""
      aria-label="Editing your last message"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <span className="composer-edit-label">Editing your last message</span>
      <textarea
        ref={box}
        rows={1}
        value={text}
        aria-label="Your last message"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            save();
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onCancel();
          }
        }}
      />
      {n > 0 && (
        <div className="composer-edit-did" role="note">
          <b>
            {name}’s reply to it already did {n === 1 ? "1 thing" : `${n} things`}:
          </b>
          <ul>
            {editing.did.map((d, i) => (
              <li key={i}>
                <span className="mono">{d.tool}</span>
                {d.ok ? "" : " (failed)"}
              </li>
            ))}
          </ul>
          <span>
            Editing won’t undo {n === 1 ? "it" : "them"}. {name} answers the new version knowing {n === 1 ? "it" : "they"} happened, so it
            can put {n === 1 ? "it" : "them"} right itself.
          </span>
        </div>
      )}
      <div className="composer-edit-row">
        <span className="composer-hint">
          <kbd>Esc</kbd> cancel
        </span>
        <button type="button" className="btn btn-ghost" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="btn btn-signal" disabled={!text.trim()}>
          Save and ask again
        </button>
      </div>
    </form>
  );
}

/** Files dropped anywhere on the conversation go with its next message. */
type Files = ReturnType<typeof usePendingFiles>;

/** Whether what you send an agent waits in its queue: behind what's queued
 *  already, and otherwise never just because it works. Its running turn
 *  takes your words in and answers them as it goes, never stopping. A
 *  command still waits for it, as the hub runs one as a turn of its own, and
 *  so do files, which only a boss that runs its DM as one conversation
 *  (`followsUp`) takes in mid-turn. */
export const waitsInQueue = ({
  busy,
  waiting,
  followsUp,
  command,
  files,
}: {
  busy: boolean;
  waiting: boolean;
  followsUp: boolean;
  command: boolean;
  files: boolean;
}): boolean => waiting || (busy && (command || (files && !followsUp)));

/** What you type to an agent: on its own, so a keystroke renders the box
 *  and not the conversation above it, and what the conversation is sent
 *  renders it and not the box. */
const DmComposer = memo(function DmComposer({
  to,
  agent,
  hub,
  busy,
  followsUp,
  inThread,
  connected,
  overseeing,
  onThisComputer,
  inPane,
  files,
  sending,
  setSending,
  onSent,
  away,
  onEditLast,
  onEditBack,
  threading,
  canThread,
  onThreadStarted,
}: {
  /** The agent's key. */
  to: string;
  agent: Agent;
  hub: HubAccount | undefined;
  busy: boolean;
  /** A boss that runs its DM as one conversation: its running turn takes
   *  what you send in, or its next does, so nothing waits here for it. */
  followsUp: boolean;
  /** Its running turn answers you in a thread, and is stopped from there. */
  inThread: boolean;
  connected: boolean;
  overseeing: boolean;
  /** An agent on this computer: what it would post on its own (a boss's
   *  updates, what your monitors saw) waits while you type to it. */
  onThisComputer: boolean;
  /** In a grid's pane: its placeholder is short, as a room's is there. */
  inPane: boolean;
  files: Files;
  sending: boolean;
  setSending: (sending: boolean) => void;
  /** Something you sent went: the chat goes to it. Not a queued one. */
  onSent: () => void;
  /** Scrolled up from the newest message: End takes you back. */
  away: boolean;
  /** ↑ with nothing queued to edit: edits your latest sent message, or
   *  says why it can't be. */
  onEditLast: () => void;
  /** An edit the hub didn't take: why, and whether its words went back
   *  into the box. */
  onEditBack: (why: string, restored: boolean) => void;
  /** Always replying in a thread: each new message starts one on itself,
   *  sent at once whatever the DM is doing, and opened beside it. */
  threading: boolean;
  /** "Always reply in a thread" can be turned on here: the hub starts them. */
  canThread: boolean;
  /** A message started thread `id`. */
  onThreadStarted: (id: string) => void;
}) {
  const send = useChat((s) => s.send);
  const enqueue = useChat((s) => s.enqueue);
  // A queue that's waiting to go keeps what you send behind it, and Stop
  // beside it, whatever the agent is doing.
  const waiting = useChat((s) => !!s.queues[to]?.items.length && !s.queues[to]!.paused);
  const holding = (busy && !inThread) || waiting;
  const cancel = useChat((s) => s.cancel);
  const startThread = useChat((s) => s.startThread);
  // What's typed to each agent, kept until it's sent (and through a crash).
  const [draft, setDraft] = useDraft(draftKey.dm(to));
  // An edit the hub didn't take: its words come back here, if the box is
  // empty, and you're told.
  const editBack = useChat((s) => s.editBack[to]);
  useEffect(() => {
    if (!editBack) return;
    const restored = !draft.trim();
    if (restored) setDraft(editBack.text);
    useChat.getState().tookEditBack(to);
    onEditBack(editBack.why, restored);
    // Once per edit given back.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editBack]);
  const composer = useRef<HTMLTextAreaElement>(null);
  // What's handed to this DM to say (a plan asked for from the board): put
  // after anything typed already, for the person to read over and send.
  useFocusRequest(`agent:${to}`, composer, (text) => {
    const next = draft.trim() ? `${draft.trimEnd()}\n\n${text}` : text;
    setDraft(next);
    requestAnimationFrame(() => composer.current?.setSelectionRange(next.length, next.length));
  });
  // Typing to an agent on this computer: its own posts wait for your pause.
  const pingBoss = useMemo(() => typingPinger((id) => void useDesk.getState().hub?.dmTyping?.(id), DM_TYPING_EVERY_MS), []);
  const emoji = useEmojiInput({
    field: composer,
    value: draft,
    setValue: setDraft,
  });
  const hubCommands = useHubCommands(hub);
  const commands = useCommandMenu({
    field: composer,
    value: draft,
    setValue: setDraft,
    commands: hubCommands,
  });
  const listing = commands.open ? commands : emoji.open ? emoji : null;
  const waits = (text: string, files: boolean) => waitsInQueue({ busy, waiting, followsUp, command: isCommand(text, hubCommands), files });
  // A new thread runs beside whatever the DM is doing: it never waits for it.
  const queues = (!threading || isCommand(draft, hubCommands)) && waits(draft, !!files.pending.length);
  const voiceEntries = useDmVoiceEntries(to, agent.name);
  const always = useRepliesInThreads(to);
  const threadEntries: MenuEntry[] = canThread
    ? [
        {
          kind: "item",
          label: "Always reply in a thread",
          detail: `Each new message starts its own thread, where ${agent.name} answers`,
          checked: always,
          onSelect: () => setRepliesInThreads(to, !always),
        },
      ]
    : [];

  /** Sends `text` as the start of a thread on itself, with the files
   *  picked (uploaded to that thread first); what was typed comes back if
   *  it couldn't go. */
  const startOne = (text: string, picked: File[]) => {
    const id = crypto.randomUUID();
    const failed = (why: string) => {
      files.setProblem(why);
      // What was typed comes back, before anything typed since.
      const now = typedNow();
      setDraft(now ? `${text}\n${now}` : text);
    };
    setDraft("");
    if (!picked.length) {
      void startThread(to, text, { message: id }).then((ok) => (ok ? onThreadStarted(ok) : failed(unreachable(agent.name))));
      return;
    }
    if (!hub) return failed(unreachable(agent.name));
    setSending(true);
    uploadAll(hub, agent.id, threadChannel(id), picked)
      .then(async (attachments) => {
        const ok = await startThread(to, text, { message: id, attachments });
        if (!ok) throw new Error(unreachable(agent.name));
        files.sent(picked);
        onThreadStarted(ok);
      })
      .catch((err: unknown) => failed(err instanceof Error ? err.message : String(err)))
      .finally(() => setSending(false));
  };
  const typedNow = () => composer.current?.value.trim() ?? "";

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const picked = files.files;
    if (sending || (!draft.trim() && !picked.length)) return;
    const text = emoji.settle(draft);
    // Always in a thread: a new message starts its own. A command acts on
    // the chat it's typed in, so stays in the DM.
    if (threading && !isCommand(text, hubCommands)) return startOne(text, picked);
    // While the agent works, what you send joins its turn, which answers it
    // and carries on: only Stop (or Esc) stops it.
    if (!picked.length) {
      if (waits(text, false)) {
        enqueue(to, text);
        setDraft("");
      } else if (send(to, text)) {
        setDraft("");
        onSent();
      }
      return;
    }
    if (!hub) return;
    setSending(true);
    // Still working once the files are up: they wait with the rest.
    sendWithFiles({ hub, agent: agent.id, name: agent.name, to, channel: DESK_DM, text, picked, waits: (now) => waitsInQueue({ ...now, followsUp, command: isCommand(text, hubCommands), files: true }) })
      .then((sent) => {
        if (sent) onSent();
        setDraft("");
        files.sent(picked);
      })
      .catch((err: unknown) => files.setProblem(err instanceof Error ? err.message : String(err)))
      .finally(() => setSending(false));
  };
  return (
    <>
      <DmVoiceBar agent={to} name={agent.name} />
      <form className="composer composer-files" onSubmit={submit} data-composer="">
        <PendingFiles pending={files.pending} problem={files.problem} onRemove={files.remove} />
        {commands.menu}
        {emoji.menu}
        <AttachButton onFiles={files.add} disabled={sending} />
        <textarea
          ref={composer}
          rows={1}
          value={draft}
          placeholder={
            threading
              ? `Start a thread with ${agent.name}`
              : overseeing && !inPane
                ? `Ask ${agent.name}, or tell it what to do — “restart anything stuck”`
                : `Message ${agent.name}`
          }
          {...(listing
            ? { role: "combobox", "aria-autocomplete": "list", "aria-expanded": true, "aria-controls": listing.listId, "aria-activedescendant": listing.activeId }
            : {})}
          onChange={(e) => {
            setDraft(e.target.value);
            emoji.onChange(e);
            if (onThisComputer) pingBoss(agent.id, e.target.value);
          }}
          onSelect={emoji.onSelect}
          onFocus={emoji.onFocus}
          onPaste={pasteFiles(files.add)}
          onKeyDown={(e) => {
            // Keys that pick or end an IME composition are the input method's.
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (commands.onKeyDown(e)) return;
            if (emoji.onKeyDown(e)) return;
            if (e.key === "Enter" && !e.shiftKey) submit(e);
            // ↑ in an empty composer edits your last message: the last one
            // still waiting in the queue (not yet sent, so nothing is asked
            // again), else the last one sent.
            else if (e.key === "ArrowUp" && !draft && !files.pending.length && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey) {
              e.preventDefault();
              const last = useChat.getState().queues[to]?.items.filter((i) => !i.sending).at(-1);
              if (last) useChat.getState().editingQueued(to, last.id);
              else onEditLast();
            }
            // Esc stops the agent, as Stop does; with nothing running it's
            // left to close what it always closed.
            else if (e.key === "Escape" && holding && !e.shiftKey) {
              e.preventDefault();
              e.stopPropagation();
              cancel(to);
            }
          }}
        />
        <EmojiButton onPick={emoji.insert} disabled={sending} />
        <DmVoiceControls agent={to} name={agent.name} />
        <ComposerMore label={`More for ${agent.name}`} onEmoji={emoji.insert} more={voiceEntries} kept={threadEntries} disabled={sending} />
        {away && !draft && (
          <span className="composer-hint" aria-hidden="true">
            <kbd>End</kbd> jumps to latest
          </span>
        )}
        <button
          type="submit"
          className="btn btn-signal composer-send"
          title={queues ? `Sends when ${agent.name}’s done` : undefined}
          disabled={sending || (!draft.trim() && !files.pending.length) || (!queues && !connected)}
        >
          {sending ? "Sending…" : queues ? "Queue" : "Send"}
        </button>
      </form>
    </>
  );
});

/** Asked when leaving Files with changes not saved. */
function LeaveFiles({
  files,
  onKeep,
  onDiscard,
  onSave,
}: {
  files: string[];
  onKeep: () => void;
  onDiscard: () => void;
  onSave: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const list = files.length === 1 ? files[0] : `${files.slice(0, -1).join(", ")} and ${files.at(-1)}`;
  return (
    <Dialog
      onClose={onKeep}
      title={(id) => (
        <header className="dialog-head">
          <span className="dialog-title">
            <h1 id={id} className="display-md">
              Save your changes?
            </h1>
            <p>
              {list} {files.length === 1 ? "has" : "have"} changes you haven’t saved.
            </p>
          </span>
          <CloseButton onClose={onKeep} />
        </header>
      )}
    >
      <footer className="dialog-foot">
        <span className="dialog-foot-note state-blocked">{problem}</span>
        <button type="button" className="btn btn-ghost" data-autofocus onClick={onKeep}>
          Keep editing
        </button>
        <button type="button" className="btn btn-danger" onClick={onDiscard}>
          Discard
        </button>
        <button
          type="button"
          className="btn btn-signal"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            onSave().catch((e: unknown) => {
              setProblem(e instanceof Error ? e.message : String(e));
              setBusy(false);
            });
          }}
        >
          {busy ? "Saving…" : "Save"}
        </button>
      </footer>
    </Dialog>
  );
}
