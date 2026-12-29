import { headsUp } from "../alarms/alarm";
import { raiseLive, takeDown } from "../alarms/store";
import { useChat } from "../chat/store";
import { hubShown, sender, type DeliveryKind } from "../chat/types";
import { shownState, waitsOnYou } from "../floor/background";
import { sessionName } from "../groups/names";
import { useDesk, type EngineEvent } from "../hub/store";
import type { PendingApproval, Room, RoomMessage, Session, SessionState, Urgency } from "../hub/types";
import { isCliDialog, isQuestion, terminalAsk, TRUST_TOOL } from "../session/pending";
import { firstLine } from "../ui/plain";
import { onceMuteKnown } from "../notices/mutes";
import type { MessageAt, Place } from "./places";
import { levelOf, type NotifyLevel } from "./prefs";
import { laterPoint, pointOf } from "./reads";
import { keyOf, LOCAL, machineOf } from "../hub/machines";
import { bossDriving, bossHolds } from "./bossHeld";
import { wroteTo } from "./wrote";

// One gate for every heads-up Desk pops up of its own: a session, a DM, a
// room. Each place's level says what may interrupt you; the main window
// alone pops them up, only while Desk isn't in front, each item once, and
// never one a read point already covers (another Desk of yours read it
// first). Each opens the place it is about.

export interface Notice {
  place: Place;
  urgency: Urgency;
  /** What it's about, sent once. */
  id: string;
  /** Who it is from, by name. */
  from: string;
  /** The key of the agent it is of, where its place doesn't say. */
  by?: string;
  title: string;
  body: string;
  /** An answer to an ask that took under a minute: you were likely watching. */
  quick?: boolean;
  /** A job's, workflow's or check-in's delivery: for you, but not worth
   *  interrupting you for unless you asked for everything. */
  quiet?: boolean;
  /** When what it's about happened, on its hub's clock. */
  at?: string;
  /** The message it is about. */
  message?: MessageAt;
}

/** An answer to your ask quicker than this doesn't interrupt you. */
export const QUICK_MS = 60_000;

/** Deliveries that badge as for you but interrupt only at All. */
export const QUIET: ReadonlySet<DeliveryKind> = new Set<DeliveryKind>(["job", "workflow", "check_in", "update", "away"]);

/** Whether `n` interrupts at `level`: Off never; Only things for me for
 *  needs and for-you items that are neither quick nor quiet; All always. */
export const interrupts = (n: Notice, level: NotifyLevel): boolean =>
  level === "all" || (level === "mine" && n.urgency !== "new" && !n.quick && !n.quiet);

const sent = new Set<string>();

/** Pops up `n` if it may interrupt you, from the main window, once, while
 *  Desk isn't in front, and once Desk knows whether its agent is muted. */
export function notifyPlace(n: Notice): void {
  const of = n.place.kind === "dm" ? `${n.place.hub}/${n.place.agent}` : n.place.kind === "session" ? bossDriving(n.place.session) : n.by;
  if (!of) return pop(n);
  const at = of.indexOf("/");
  onceMuteKnown(of.slice(0, at), of.slice(at + 1), () => pop(n));
}

const pop = (n: Notice): void => {
  if (useDesk.getState().detached || sent.has(n.id)) return;
  if (!interrupts(n, levelOf(n.place))) return;
  const read = pointOf(n.place);
  if (n.at && read && !laterPoint({ at: n.at, message: null }, read)) return;
  sent.add(n.id);
  if (!document.hasFocus()) raiseLive(headsUp({ ...n, asks: n.urgency === "needs" || n.place.kind === "session" }, Date.now()));
};

/** The states in which a session waits on you. */
const WAITING: ReadonlySet<SessionState> = new Set<SessionState>(["blocked", "asking"]);

/** What tells you a session waits on its CLI's own dialog before it starts:
 *  "infra-fix is waiting for you to trust ~/dev/infra". */
const dialogNotification = (name: string, p: PendingApproval): { title: string; body: string } =>
  p.tool === TRUST_TOOL
    ? { title: `${name} is waiting for you to trust ${p.detail}`, body: "Open it to answer in its terminal." }
    : { title: `${name} is waiting for you in its terminal`, body: p.detail };

/** What a state change tells you, if anything: a session that starts
 *  needing you, while you're looking elsewhere. `before` is the state it
 *  showed. What it finished is in its own row, and pops up nothing. */
export const notificationFor = (before: SessionState | undefined, s: Session, key: string = s.id): { from: string; title: string; body: string } | null => {
  const state = shownState(s);
  if (before === undefined || before === state) return null;
  // What its boss has is the boss's to deal with: nothing tells the person.
  if (!waitsOnYou(s) || !WAITING.has(state)) return null;
  const from = sessionName(key, s.name, s);
  if (state === "blocked" && s.pending && isCliDialog(s.pending)) return { from, ...dialogNotification(from, s.pending) };
  if (state === "blocked")
    return {
      from,
      title: `${from} needs you`,
      body: !s.pending ? "Waiting for an answer" : isQuestion(s.pending) ? terminalAsk(s.pending) : `${s.pending.tool} ${s.pending.detail}`.trim(),
    };
  return before === "blocked" ? null : { from, title: `${from} needs you`, body: s.asked?.ask ?? "Asked you something" };
};

/** What a delivery is called when you're told of it. */
export const DELIVERY_LABEL: Partial<Record<DeliveryKind, string>> = {
  reminder: "Reminder",
  job: "Scheduled job",
  workflow: "Workflow",
  approval: "Needs your approval",
  check_in: "Check-in",
  question: "Needs you",
  update: "Update",
  away: "While you were away",
  monitor: "Monitor",
  notification: "Notification",
  quick_reply: "Quick reply",
};

/** A delivery kept in one of your rooms. */
const delivered = (room: Room | undefined, m: RoomMessage) => {
  if (!room || !m.delivery) return;
  const [hub, agent] = m.author.split("/");
  const { roster, hubs } = useChat.getState();
  const named = roster.find((a) => a.hubId === hub && a.id === agent)?.name ?? agent ?? m.author;
  const who = hub ? sender(named, hubShown(hubs, hub)) : named;
  notifyPlace({
    place: m.threadId ? { kind: "thread", room: room.id, thread: m.threadId } : { kind: "room", room: room.id },
    urgency: m.delivery === "notice" ? "new" : "forYou",
    quiet: QUIET.has(m.delivery),
    id: `room:${m.id}`,
    from: who,
    ...(hub && agent ? { by: `${hub}/${agent}` } : {}),
    at: m.createdAt,
    message: { id: m.id },
    title: `${who} · ${DELIVERY_LABEL[m.delivery] ?? "Message"} · ${room.name}`,
    body: firstLine(m.content),
  });
};

/** The sessions that wait on you now, by key. */
const waitingNow = new Set<string>();

/** Notes whether session `key` waits on you now, as `s` shows it (gone
 *  when none): what popped up of it waiting comes down once it doesn't. */
const follow = (key: string, s: Session | null): void => {
  if (s && waitsOnYou(s) && WAITING.has(shownState(s))) return void waitingNow.add(key);
  waitingNow.delete(key);
  takeDown((r) => r.place?.kind === "session" && r.place.session === key);
};

/** What each session showed last, to tell a change from a repeat. */
const shownBefore = new Map<string, SessionState>();

/** The last prompt each session was given, to tell a new one. */
const promptBefore = new Map<string, string | null>();

/** Notes a session given a new prompt in a terminal outside Desk as written
 *  to by you: Desk doesn't see you type there, and can't type there. */
const notePrompt = (key: string, s: Session, first: boolean): void => {
  const was = promptBefore.get(key);
  promptBefore.set(key, s.lastPrompt);
  if (!first && was !== undefined && s.lastPrompt && was !== s.lastPrompt && s.origin === "external") wroteTo(key);
};

/** An events socket's part: a session that starts needing you, on any
 *  engine (by its key, see `keyOf`), unless the boss that
 *  runs it holds that for its roundup; and a delivery into one of your
 *  rooms (this computer's). */
export function noticesFrom(e: EngineEvent): void {
  const machine = machineOf(e);
  if (e.type === "snapshot")
    for (const s of e.sessions) {
      const key = keyOf(machine, s.id);
      shownBefore.set(key, shownState(s));
      notePrompt(key, s, true);
      follow(key, s);
    }
  if (e.type === "session") {
    const key = keyOf(machine, e.session.id);
    const state = shownState(e.session);
    const n = notificationFor(shownBefore.get(key), e.session, key);
    shownBefore.set(key, state);
    notePrompt(key, e.session, false);
    follow(key, e.session);
    if (n) {
      const notice: Notice = {
        ...n,
        place: { kind: "session", session: key },
        urgency: state === "blocked" ? "needs" : "forYou",
        id: `session:${key}:${state}:${e.session.updatedAt}`,
      };
      // Its CLI's own dialog is only the person's to answer, and holds up its start: never kept for a roundup.
      const dialog = !!e.session.pending && isCliDialog(e.session.pending);
      const holding = dialog ? null : bossHolds(key, "needs_you");
      if (holding) void holding.then((held) => held || !waitingNow.has(key) || notifyPlace(notice));
      else notifyPlace(notice);
    }
  }
  if (e.type === "removed") {
    shownBefore.delete(keyOf(machine, e.id));
    promptBefore.delete(keyOf(machine, e.id));
    follow(keyOf(machine, e.id), null);
  }
  if (machine === LOCAL && e.type === "roomMessage" && e.message.delivery) delivered(useDesk.getState().rooms[e.message.roomId], e.message);
}

/** For a test: forget what was sent. */
export const resetSent = (): void => {
  sent.clear();
  waitingNow.clear();
};
