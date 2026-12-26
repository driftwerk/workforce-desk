import { create } from "zustand";
import { HubError, type DeskHub } from "../../src/hub/client";
import type { LineMessage, Need, Session } from "../../src/hub/types";
import { lineOf, merged } from "../../src/line/rows";
import { isCliDialog } from "../../src/session/pending";
import { computerOf, isOnline } from "./computers";
import { said, unanswered } from "./errors";
import { keyOf, partsOf, without as butFor, withoutPlace } from "./keys";
import { decide, deskAt, useLive } from "./live";
import type { Computer } from "./native";
import { changed, isTheirs, nextOf, outgoing, reopened, without, type Outbox, type Outgoing } from "./outbox";
import { hubOf } from "./places";
import { restore, save } from "./saved";
import { readTalk } from "./talk";
import { takingTurns } from "./turns";
import { asksInTerminal } from "./waiting";

/** What the person writes to sessions, each session by its key. */
interface Tells {
  /** What they are writing, to a session or in answer to a question. */
  drafts: Record<string, string>;
  /** What their computers don't have for sure yet, by computer. */
  boxes: Record<string, Outbox>;
  /** What a session's computer has of the person's own to it. */
  had: Record<string, readonly LineMessage[]>;
  /** Of those, what was sent from here and is still to be seen in the
   *  conversation. */
  sent: Record<string, readonly string[]>;
  /** The questions sessions asked more about than their headline. */
  longer: Record<string, readonly string[]>;
  /** What sessions asked that was answered from here. */
  answered: Readonly<Record<string, true>>;
  problems: Record<string, string>;
}

const NOTHING: Tells = { drafts: {}, boxes: {}, had: {}, sent: {}, longer: {}, answered: {}, problems: {} };

export const useTells = create<Tells>(() => NOTHING);

const NONE: Outbox = [];
const NO_ROWS: readonly LineMessage[] = [];
const NO_IDS: readonly string[] = [];

/** How long after an answer was lost its computer is asked what it has: the
 *  message may still be on its way. */
const ARRIVES_MS = 5_000;
const RETRY_MS = 5_000;
const BUSY_MS = 15_000;
/** How long a message that went in is shown apart from a conversation that
 *  doesn't show it. */
const SHOWN_MS = 20_000;

const NOT_THERE = "Your computer doesn’t have it.";
const TOO_OLD = "Update Desk on your computer to write to a session from here.";
const GONE = "This session is gone.";
const NOT_SAVED = "This phone couldn’t save your message. Keep the app open until it’s sent.";

export const mayNotRun = (computer: string): string => `This phone may not run things on ${computer}, so it can’t write to its sessions. Turn that on in Desk there: Settings, then Phones.`;

const sending = new Set<string>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();

const isOpen = (place: string): boolean => place in useTells.getState().boxes;

/** The computer of what is at `key`, while it can be reached. */
const reached = (key: string): Computer | null => {
  const { place } = partsOf(key);
  return isOnline(place) ? computerOf(place)! : null;
};

const typed = (text: string): string => text.replace(/[^\P{Cc}\n\t]/gu, "").trim();

const patch = <K extends "had" | "sent" | "longer" | "problems">(what: K, key: string, value: Tells[K][string]): void => {
  if (isOpen(partsOf(key).place)) useTells.setState((s) => ({ [what]: { ...s[what], [key]: value } }) as unknown as Partial<Tells>);
};

const clearProblem = (key: string): void => useTells.setState(({ problems }) => ({ problems: butFor(problems, (k) => k === key) }));

/** What isn't settled of what the person wrote to the session at `key`. */
export const boxFor = (boxes: Tells["boxes"], key: string): Outbox => {
  const { place, id } = partsOf(key);
  return (boxes[place] ?? NONE).filter((m) => m.agent === id);
};

const boxAt = (key: string): Outbox => boxFor(useTells.getState().boxes, key);

/** Changes what is still to go to a session, and keeps it so before anything
 *  else is done of it. */
const patchBox = async (key: string, change: (box: Outbox) => Outbox): Promise<void> => {
  const { place, id } = partsOf(key);
  if (!isOpen(place)) return;
  const others = useTells.getState().boxes[place]!.filter((m) => m.agent !== id);
  const box = [...others, ...change(boxAt(key))];
  useTells.setState(({ boxes }) => ({ boxes: { ...boxes, [place]: box } }));
  await save(place, "line", box).catch((e: unknown) => {
    console.warn("the messages still to go to sessions weren’t kept:", e);
    patch("problems", key, NOT_SAVED);
  });
};

const isOwn = (m: LineMessage, session: string): boolean => m.from.kind === "you" && m.to.kind === "session" && m.to.id === session;

const isLonger = (m: LineMessage): boolean => m.kind === "ask" && !!(m.question?.details ?? m.details);

const readOwn = async (key: string, computer: Computer): Promise<readonly LineMessage[]> => {
  const { id } = partsOf(key);
  const rows = await deskAt(hubOf(computer)).lineThread(id);
  const own = rows.filter((m) => isOwn(m, id));
  patch("had", key, own);
  patch("longer", key, rows.filter(isLonger).map((m) => m.id));
  return own;
};

/** Reads what a session's computer has of the person's to it. */
export const readLine = takingTurns(async (key: string): Promise<void> => {
  const computer = reached(key);
  if (!computer) return;
  await readOwn(key, computer).catch((e: unknown) => console.warn("a session’s messages couldn’t be read:", e));
});

const WAITS: ReadonlySet<LineMessage["delivery"]> = new Set(["queued", "handed", "held"]);

/** Whether `m` still waits to go into its session. */
export const isWaiting = (m: LineMessage): boolean => WAITS.has(m.delivery);

/** Lets go of a message once the conversation had the time to show it. */
const leaveSoon = (key: string, id: string): void => {
  void readTalk(key);
  setTimeout(() => {
    void readTalk(key);
    patch("sent", key, (useTells.getState().sent[key] ?? NO_IDS).filter((s) => s !== id));
  }, SHOWN_MS);
};

const hold = (key: string, m: LineMessage, removed = false): void => {
  const { had, sent } = useTells.getState();
  const was = had[key]?.find((o) => o.id === m.id);
  patch("had", key, merged(had[key] ?? NO_ROWS, m, removed));
  if (m.delivery === "delivered" && was?.delivery !== "delivered" && sent[key]?.includes(m.id)) leaveSoon(key, m.id);
};

/** A computer says how a message of the person's to a session stands. */
export const heardLine = (place: string, m: LineMessage, removed = false): void => {
  if (m.to.kind === "session" && isOwn(m, m.to.id)) hold(keyOf(place, m.to.id), m, removed);
};

/** `had` as the session's page shows it apart from the conversation, whose
 *  words of the person's are `there`: what still waits, and what was sent
 *  from here until it is seen to have gone in. */
export const shownRows = (had: readonly LineMessage[] = NO_ROWS, sent: readonly string[] = NO_IDS, there: ReadonlySet<string>): LineMessage[] =>
  had.filter((m) => isWaiting(m) || (sent.includes(m.id) && !(m.delivery === "delivered" && there.has(typed(m.text)))));

/** What the person said in the conversation that was read at `key`. */
export const theirWords = (messages: readonly { role: string; text: string }[]): ReadonlySet<string> =>
  new Set(messages.filter((m) => m.role === "person").map((m) => typed(m.text)));

const arrived = async (key: string, m: Outgoing, row: LineMessage): Promise<void> => {
  patch("sent", key, [...(useTells.getState().sent[key] ?? NO_IDS), row.id]);
  if (m.answers) useTells.setState(({ answered }) => ({ answered: { ...answered, [m.answers!]: true } }));
  hold(key, row);
  if (row.delivery === "delivered") leaveSoon(key, row.id);
  await patchBox(key, (box) => without(box, m.id));
};

/** Whether asking again later may be answered otherwise. */
const mayPass = (e: unknown): boolean => unanswered(e) || (e as HubError).status >= 500 || [401, 408, 429].includes((e as HubError).status);

const whyRefused = (e: unknown): string => {
  const { code, status } = e as HubError;
  if (code === "phone_not_allowed") return TOO_OLD;
  return status === 404 ? GONE : said(e);
};

/** What `m` became among what its computer `had`: a message in the same words
 *  that wasn't there before `m` was sent. */
const foundIn = (had: readonly LineMessage[], m: Outgoing): LineMessage | undefined =>
  m.before && had.find((o) => o.kind === "tell" && typed(o.text) === typed(m.text) && !m.before!.includes(o.id));

/** What of `box` its computer isn't seen to have. */
export const unfound = (box: Outbox, had: readonly LineMessage[] = NO_ROWS): Outbox => box.filter((m) => !foundIn(had, m));

/** How long until a message whose answer was lost would have arrived. */
const arrivesIn = ({ triedAt }: Outgoing): number => {
  const since = Date.now() - Date.parse(triedAt ?? "");
  return since >= 0 && since < ARRIVES_MS ? ARRIVES_MS - since : 0;
};

/** Sends `m`; how long until it's worth trying again, or null once nothing
 *  more is to be done of it. What a computer makes of it has no mark of the
 *  phone's, so it is told by its words, and by what was there before: one
 *  that may have arrived is looked for, and goes again only as the person
 *  says so. */
const sendOne = async (key: string, computer: Computer, m: Outgoing): Promise<number | null> => {
  const now = (change: Partial<Outgoing>) => patchBox(key, (box) => changed(box, m.id, change));
  const refuse = async (why: string): Promise<null> => {
    await now({ state: "refused", why });
    return null;
  };
  let own: readonly LineMessage[];
  try {
    own = await readOwn(key, computer);
  } catch (e) {
    return mayPass(e) ? RETRY_MS : refuse(whyRefused(e));
  }
  const there = foundIn(own, m);
  if (there) {
    await arrived(key, m, there);
    return null;
  }
  if (m.tried) return arrivesIn(m) || refuse(NOT_THERE);
  if (computerOf(computer.id)?.mayRun === false) return refuse(mayNotRun(computer.name));
  // It may have been taken back while all that was asked.
  if (nextOf(boxAt(key))?.id !== m.id) return null;
  const before = m.before ?? own.filter((o) => typed(o.text) === typed(m.text)).map((o) => o.id);
  await now({ state: "sending", tried: true, triedAt: new Date().toISOString(), before, why: undefined });
  try {
    await arrived(key, m, await deskAt(hubOf(computer)).postLine(m.agent, m.text, "queue"));
    return null;
  } catch (e) {
    if (!mayPass(e)) return refuse(whyRefused(e));
    const isTurnedAway = !unanswered(e) && (e as HubError).status < 500;
    await now({ state: "waiting", tried: !isTurnedAway });
    return isTurnedAway ? BUSY_MS : ARRIVES_MS;
  }
};

/** Sends what waits for one session, in order, while its computer can be
 *  reached. */
const sendWaiting = async (key: string): Promise<void> => {
  if (sending.has(key)) return;
  clearTimeout(timers.get(key));
  timers.delete(key);
  sending.add(key);
  try {
    for (;;) {
      const [computer, m] = [reached(key), nextOf(boxAt(key))];
      if (!computer || !m) return;
      const wait = await sendOne(key, computer, m);
      if (wait === null) continue;
      if (isOpen(computer.id)) timers.set(key, setTimeout(() => void sendWaiting(key), wait));
      return;
    }
  } finally {
    sending.delete(key);
  }
};

export const draftTell = (at: string, text: string): void => {
  if (isOpen(partsOf(at).place)) useTells.setState(({ drafts }) => ({ drafts: { ...drafts, [at]: text } }));
};

/** One thing a session asked, by when it did: it may ask by one id again. */
export const askedRef = (place: string, need: Pick<Need, "id" | "since">): string => keyOf(place, `${need.id}@${need.since}`);

/** Whether what a session asked was answered from here, or is being. */
export const isAnswered = ({ boxes, answered }: Pick<Tells, "boxes" | "answered">, ref: string): boolean =>
  ref in answered || (boxes[partsOf(ref).place] ?? NONE).some((m) => m.answers === ref);

/** Writes `text` to the session at `key`, in answer to what it asked as
 *  `answers`, once. */
export const tell = async (key: string, text: string, answers?: string): Promise<void> => {
  const { place, id } = partsOf(key);
  const words = typed(text);
  if (!words || !isOpen(place) || (answers && isAnswered(useTells.getState(), answers))) return;
  clearProblem(key);
  const message = outgoing(id, words, crypto.randomUUID(), new Date().toISOString());
  await patchBox(key, (box) => [...box, answers ? { ...message, answers } : message]);
  await sendWaiting(key);
};

export const tellAgain = async (key: string, message: string): Promise<void> => {
  await patchBox(key, (box) => box.map((m) => (m.id === message && isTheirs(m) ? { ...m, state: "waiting", tried: false, why: undefined } : m)));
  await sendWaiting(key);
};

export const leaveTell = async (key: string, message: string): Promise<void> => {
  await patchBox(key, (box) => without(box, message));
  await sendWaiting(key);
};

/** Has something asked of the session at `key`; whether it was done. Why it
 *  wasn't shows on its page. */
const asking = async (key: string, ask: (desk: DeskHub, session: string) => Promise<unknown>): Promise<boolean> => {
  const computer = reached(key);
  if (!computer) return false;
  clearProblem(key);
  try {
    await ask(deskAt(hubOf(computer)), partsOf(key).id);
    return true;
  } catch (e) {
    patch("problems", key, said(e));
    return false;
  }
};

/** Has a message that waits for its session's turn to end go into it now. */
export const tellNow = async (key: string, message: string): Promise<void> => {
  await asking(key, async (desk) => hold(key, await desk.sendLineNow(message)));
  await readLine(key);
};

export const startAgain = (key: string): Promise<boolean> => asking(key, (desk, id) => desk.resume(id));

/** The states of a session whose terminal isn't running it. */
const ENDED: ReadonlySet<Session["state"]> = new Set(["stopped", "interrupted"]);

/** Whether Stop ends something `s` does now: a turn, or a question that is
 *  answered in words. A request to allow has answers of its own. */
export const canStop = (s: Session, need: Need | undefined): boolean => {
  if (s.caps?.interrupt === "none" || !s.live) return false;
  if (s.state === "working") return true;
  return s.state === "blocked" && !!s.pending && !isCliDialog(s.pending) && (!s.pending.answerable || (!!need && asksInTerminal(need)));
};

/** Whether `s` runs nowhere, and has a conversation to go on with. */
export const canStartAgain = (s: Session): boolean => !s.live && (!s.terminalId || ENDED.has(s.state)) && !!s.cliSessionId && s.caps?.resume !== "none";

/** Ends what the session at `key` does now, or what it asks in its terminal:
 *  a question still held for an answer is handed to the terminal first, as
 *  nothing ends it before. */
export const stopSession = async (key: string, need: Need | undefined): Promise<void> => {
  const { place, id } = partsOf(key);
  const pending = useLive.getState().desks[place]?.sessions?.[id]?.pending;
  if (pending?.answerable && need && asksInTerminal(need) && need.answer.kind === "decide") await decide(place, `floor/${need.id}`, need.answer.at, "deny");
  await asking(key, (desk) => desk.interrupt(id));
};

/** Why the person can't write to `s` from here, or null when they can. */
export const whyNotTold = (s: Session, computer: Computer): string | null => {
  if (s.state === "closed") return "This session has ended.";
  if (s.origin === "external") return `This session runs in another terminal on ${computer.name}, so Desk can’t write to it.`;
  if (!lineOf(s).on) return "Desk can’t write to this kind of session.";
  return computer.mayRun === false ? mayNotRun(computer.name) : null;
};

export const restoreTells = async (place: string): Promise<void> => {
  if (!computerOf(place)) return;
  const box = await restore<Outbox>(place, "line");
  if (computerOf(place)) useTells.setState(({ boxes }) => ({ boxes: { ...boxes, [place]: reopened(box ?? NONE) } }));
};

/** Sends what waits for the sessions of a computer that was reached. */
export const resumeTells = (place: string): void =>
  new Set((useTells.getState().boxes[place] ?? NONE).map((m) => m.agent)).forEach((id) => void sendWaiting(keyOf(place, id)));

export const forgetTells = (place: string): void => {
  [...timers].filter(([key]) => partsOf(key).place === place).forEach(([key, timer]) => {
    clearTimeout(timer);
    timers.delete(key);
  });
  useTells.setState(({ boxes: { [place]: _box, ...boxes }, answered, ...rest }) => ({
    boxes,
    answered: butFor(answered as Record<string, true>, (key) => partsOf(key).place === place),
    drafts: withoutPlace(rest.drafts, place),
    had: withoutPlace(rest.had, place),
    sent: withoutPlace(rest.sent, place),
    longer: withoutPlace(rest.longer, place),
    problems: withoutPlace(rest.problems, place),
  }));
};
