import { create } from "zustand";
import { HubError, type DeskHub } from "../../src/hub/client";
import type { FloorNeed } from "../../src/floor/merge";
import { floorOf } from "../../src/hub/floor";
import type { LineMessage, Need, Session } from "../../src/hub/types";
import { lineOf, merged } from "../../src/line/rows";
import { computerOf, isOnline, mayRunOn } from "./computers";
import { said, unanswered } from "./errors";
import { keyOf, partsOf, without as butFor, withoutPlace } from "./keys";
import { deskAt, readFloor, readNeeds, useLive, type Desk } from "./live";
import type { Computer } from "./native";
import { changed, isTheirs, nextOf, outgoing, reopened, without, type Outbox, type Outgoing } from "./outbox";
import { hubOf } from "./places";
import { restore, save, saveSoon } from "./saved";
import { readTalk } from "./talk";
import { takingTurns } from "./turns";
import { askId, askOf, asksInTerminal, isStillAsked } from "./waiting";

/** What the person is writing, and what of a session's it was begun in answer
 *  to. */
interface Draft {
  text: string;
  answers?: string;
  /** Of words for a dialog that were sent: why they weren't given, or may not
   *  have been. */
  ungiven?: string | undefined;
}

/** What the person writes to sessions, each session by its key. */
interface Tells {
  /** What they are writing, to a session or in answer to a question. */
  drafts: Record<string, Draft>;
  /** What their computers don't have for sure yet, by computer. */
  boxes: Record<string, Outbox>;
  /** What a session's computer has of the person's own to it. */
  had: Record<string, readonly LineMessage[]>;
  /** Of those, what was sent from here and is still to be seen in the
   *  conversation. */
  sent: Record<string, readonly string[]>;
  /** The questions sessions asked more about than their headline. */
  longer: Record<string, readonly string[]>;
  /** What sessions asked that was answered from here, each with the message
   *  that did. */
  answered: Record<string, string>;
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
/** The longest that what was read may have been on its way to act on. */
const SLOW_MS = 2_000;
/** How long a message that went in is shown apart from a conversation that
 *  doesn't show it. */
const SHOWN_MS = 20_000;

/** The most of a session's messages its computer gives at once. */
const PAGE = 200;
/** How far off the time left on its computer may be, as the phone has it. */
const CLOCKS_MS = 1_000;
/** How many of the questions answered here are kept. */
const KEPT_ANSWERED = 50;

const NOT_THERE = "Your computer doesn’t have it.";
const TOO_OLD = "Update Desk on your computer to write to a session from here.";
const CANT_TELL = "This phone can’t tell whether your computer has it.";
const GONE = "This session is gone.";
export const NOT_ASKED = "It isn’t asking that any more.";
const MOVED_ON = "It went on to something else meanwhile, so it wasn’t stopped.";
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

const inPlace = <T>(all: Record<string, T>, place: string): [string, T][] =>
  Object.entries(all).flatMap(([key, one]) => (partsOf(key).place === place ? [[partsOf(key).id, one] as [string, T]] : []));

/** What is kept of what the person is writing to a computer's sessions, and
 *  of what they answered there. */
interface Kept {
  drafts: [string, Draft][];
  answered: [string, string][];
}

const keptOf = (place: string): Kept => {
  const { drafts, answered } = useTells.getState();
  return { drafts: inPlace(drafts, place).filter(([, d]) => d.text), answered: inPlace(answered, place).slice(-KEPT_ANSWERED) };
};

const keepDrafts = (place: string): void => saveSoon(place, "drafts", () => keptOf(place));

const WAITS: ReadonlySet<LineMessage["delivery"]> = new Set(["queued", "handed", "held"]);

/** Whether `m` still waits to go into its session. */
export const isWaiting = (m: LineMessage): boolean => WAITS.has(m.delivery);

/** Whether it will never go in, as far as its computer can tell. */
export const isFailed = (m: LineMessage): boolean => !isWaiting(m) && m.delivery !== "delivered";

/** Has what `rows` answered, and never went in, be asked again. */
const reopen = (place: string, rows: readonly LineMessage[]): void => {
  const failed = new Set(rows.filter(isFailed).map((m) => m.id));
  const { answered } = useTells.getState();
  const still = Object.fromEntries(Object.entries(answered).filter(([, id]) => !failed.has(id)));
  if (Object.keys(still).length === Object.keys(answered).length) return;
  useTells.setState({ answered: still });
  keepDrafts(place);
};

const isOwn = (m: LineMessage, session: string): boolean => m.from.kind === "you" && m.to.kind === "session" && m.to.id === session;

const isLonger = (m: LineMessage): boolean => m.kind === "ask" && !!(m.question?.details ?? m.details);

/** Reads what a session's computer has of the person's to it, and how far
 *  back that goes; null, when it is all there is. */
const readOwn = async (key: string, computer: Computer): Promise<{ own: readonly LineMessage[]; from: string | null }> => {
  const { place, id } = partsOf(key);
  const rows = await deskAt(hubOf(computer)).lineThread(id);
  const own = rows.filter((m) => isOwn(m, id));
  patch("had", key, own);
  patch("longer", key, rows.filter(isLonger).map((m) => m.id));
  reopen(place, own);
  return { own, from: rows.length < PAGE ? null : rows[0]!.at };
};

/** Reads what a session's computer has of the person's to it. */
export const readLine = takingTurns(async (key: string): Promise<void> => {
  const computer = reached(key);
  if (!computer) return;
  await readOwn(key, computer).catch((e: unknown) => console.warn("a session’s messages couldn’t be read:", e));
  letGo(key);
});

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
  reopen(partsOf(key).place, [m]);
  if (m.delivery === "delivered" && was?.delivery !== "delivered" && sent[key]?.includes(m.id)) leaveSoon(key, m.id);
};

/** A computer says how a message of the person's to a session stands. */
export const heardLine = (place: string, m: LineMessage, removed = false): void => {
  if (m.to.kind !== "session" || !isOwn(m, m.to.id)) return;
  const key = keyOf(place, m.to.id);
  hold(key, m, removed);
  letGo(key);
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
  if (m.answers) {
    useTells.setState(({ answered }) => ({ answered: { ...answered, [m.answers!]: row.id } }));
    keepDrafts(partsOf(key).place);
  }
  hold(key, row);
  if (row.delivery === "delivered") leaveSoon(key, row.id);
  await patchBox(key, (box) => without(box, m.id));
};

/** Whether asking again later may be answered otherwise. */
const mayPass = (e: unknown): boolean => unanswered(e) || (e as HubError).status >= 500 || [401, 408, 429].includes((e as HubError).status);

const whyRefused = (e: unknown): string => {
  const { code, status } = e as HubError;
  if (code === "phone_not_allowed") return TOO_OLD;
  if (code === "phone_request_changed") return NOT_ASKED;
  return status === 404 ? GONE : said(e);
};

/** When `m` can first have reached its computer, by that one's clock. */
const earliest = ({ left }: Outgoing): number => Date.parse(left ?? "") - CLOCKS_MS;

/** What of what a computer `had` is new there since `m` was to go, in the same
 *  words. */
const alikeIn = (had: readonly LineMessage[], m: Outgoing): LineMessage[] =>
  m.before ? had.filter((o) => o.kind === "tell" && typed(o.text) === typed(m.text) && !m.before!.includes(o.id)) : [];

/** What `m` became among what its computer `had`: the one of its id or, where
 *  it left without, one of those that wasn't written there before `m` was
 *  sent. */
const foundIn = (had: readonly LineMessage[], m: Outgoing): LineMessage | undefined =>
  had.find((o) => o.id === m.id) ?? (m.named ? undefined : alikeIn(had, m).find((o) => !(Date.parse(o.at) < earliest(m))));

/** Of a message its computer turned away: nothing there can be it. */
const NEVER_THERE = { before: undefined, left: undefined, named: undefined } as const;

/** Why a computer that has a message's id takes nothing more under it. */
const ID_IS_USED: ReadonlySet<string | undefined> = new Set(["line_took_back", "line_never_went_in", "line_id_taken"]);

/** What of `box` its computer isn't seen to have. */
export const unfound = (box: Outbox, had: readonly LineMessage[] = NO_ROWS): Outbox => box.filter((m) => !foundIn(had, m));

/** What was given back to the person and has come to its computer after all. */
const lateAt = (key: string): { m: Outgoing; row: LineMessage } | undefined => {
  const m = boxAt(key).find(isTheirs);
  const row = m && foundIn(useTells.getState().had[key] ?? NO_ROWS, m);
  return row && { m, row };
};

/** Has what waits behind a message go, should that one have come late. */
const letGo = (key: string): void => {
  if (lateAt(key)) void sendWaiting(key);
};

/** How long until a message whose answer was lost would have arrived. */
const arrivesIn = ({ triedAt }: Outgoing): number => {
  const since = Date.now() - Date.parse(triedAt ?? "");
  return since >= 0 && since < ARRIVES_MS ? ARRIVES_MS - since : 0;
};

/** Reads what a computer's sessions ask as it is about now: again, should that
 *  have taken long. */
const readFloorNow = async (place: string): Promise<boolean> => {
  const from = Date.now();
  const read = await readFloor(place);
  return read && Date.now() - from > SLOW_MS ? readFloor(place) : read;
};

/** Sends `m`; how long until it's worth trying again, or null once nothing
 *  more is to be done of it. A computer that keeps its id has it once,
 *  however often it goes. What an older one makes of it has no mark of the
 *  phone's, so it is told by its words, and by what was there before: one
 *  that may have arrived is looked for, and goes again only as the person
 *  says so. */
const sendOne = async (key: string, computer: Computer, m: Outgoing): Promise<number | null> => {
  const now = (change: Partial<Outgoing>) => patchBox(key, (box) => changed(box, m.id, change));
  const giveBack = async (state: "refused" | "unsure", why: string): Promise<null> => {
    await now({ state, why });
    return null;
  };
  const refuse = (why: string): Promise<null> => giveBack("refused", why);
  let own: readonly LineMessage[];
  let from: string | null;
  try {
    ({ own, from } = await readOwn(key, computer));
  } catch (e) {
    return mayPass(e) ? RETRY_MS : refuse(whyRefused(e));
  }
  const there = foundIn(own, m);
  if (there) {
    await arrived(key, m, there);
    return null;
  }
  const { lineIds = null, silent = false } = useLive.getState().fresh[computer.id] ?? {};
  if (lineIds === null && !silent) return RETRY_MS;
  // One that left with its id goes under it until its computer says otherwise.
  const named = lineIds ?? !!m.named;
  if (m.tried && !(m.named && named)) {
    // One alike that looks too early may be it after all, by a clock put right.
    const isKnown = (from === null || Date.parse(from) < earliest(m)) && (m.named || alikeIn(own, m).length === 0);
    return arrivesIn(m) || (isKnown ? refuse(NOT_THERE) : giveBack("unsure", CANT_TELL));
  }
  // One that left with its id may be there already, and is told so first.
  if (m.answers && !(m.named && named)) {
    if (!(await readFloorNow(computer.id))) return RETRY_MS;
    if (!isStillAsked(useLive.getState().desks[computer.id], partsOf(m.answers).id)) return refuse(NOT_ASKED);
  }
  if (!mayRunOn(computerOf(computer.id) ?? computer)) return refuse(mayNotRun(computer.name));
  // It may have been taken back while all that was asked.
  if (nextOf(boxAt(key))?.id !== m.id) return null;
  const before = m.before ?? own.filter((o) => typed(o.text) === typed(m.text)).map((o) => o.id);
  const ahead = useLive.getState().desks[computer.id]?.offset ?? 0;
  const left = m.left ?? new Date(Date.now() + ahead).toISOString();
  await now({ state: "sending", tried: true, triedAt: new Date().toISOString(), before, left, named, why: undefined });
  try {
    await arrived(key, m, await deskAt(hubOf(computer)).postLine(m.agent, m.text, "queue", named ? { id: m.id, ...(m.answers ? askOf(partsOf(m.answers).id) : {}) } : undefined));
    return null;
  } catch (e) {
    const { code, status } = e as HubError;
    const turnedAway = named && !ID_IS_USED.has(code) ? {} : NEVER_THERE;
    if (!mayPass(e)) {
      await now(turnedAway);
      return refuse(whyRefused(e));
    }
    const isTurnedAway = !unanswered(e) && status < 500;
    await now({ state: "waiting", tried: !isTurnedAway, ...(isTurnedAway ? turnedAway : {}) });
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
      const late = lateAt(key);
      if (late) await arrived(key, late.m, late.row);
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

const NO_DRAFT: Draft = { text: "" };

export const draftAt = (drafts: Tells["drafts"], at: string): Draft => drafts[at] ?? NO_DRAFT;

const setDraft = (at: string, draft: Draft): void => {
  const { place } = partsOf(at);
  if (!isOpen(place)) return;
  useTells.setState(({ drafts }) => ({ drafts: { ...drafts, [at]: draft } }));
  if (draft.text) return keepDrafts(place);
  save(place, "drafts", keptOf(place)).catch((e: unknown) => console.warn("what was sent is still kept as being written:", e));
};

/** The person writes `text` at `at`: begun now, it's in answer to what is
 *  asked as `answers`, and to nothing else later. */
export const draftTell = (at: string, text: string, answers?: string): void => {
  const was = draftAt(useTells.getState().drafts, at);
  setDraft(at, was.text ? { ...was, text } : { text, answers });
};

const WORDS = "words";

/** Where the person's own words for question `n` of the dialog `approval` of
 *  a session are kept while they're written. */
export const wordsAt = (place: string, session: string, approval: string, n: number): string => keyOf(place, [WORDS, session, approval, n].join(":"));

/** `drafts` with `words` after what is being written to `session`. */
const withWords = (drafts: Tells["drafts"], place: string, session: string, words: readonly string[]): Tells["drafts"] => {
  const at = keyOf(place, session);
  const was = draftAt(drafts, at);
  return { ...drafts, [at]: { ...(was.text.trim() ? was : NO_DRAFT), text: [was.text, ...words].filter((text) => text.trim()).join("\n\n") } };
};

const LEFT = "Your words are in the session’s message box, not sent.";

/** Leaves `words`, whose question is gone, for the person to send to
 *  `session` or not: what to tell them, `why` being why they weren't given. */
export const leaveWords = (place: string, session: string, words: readonly string[], why: string): string => {
  if (!words.some((text) => text.trim())) return why;
  useTells.setState(({ drafts }) => ({ drafts: withWords(drafts, place, session, words) }));
  keepDrafts(place);
  return `${why} ${LEFT}`;
};

/** Has `words`, for the questions of the dialog `approval` in their order, be
 *  ones that weren't given, as `ungiven` says, or are on their way. */
export const markWords = (place: string, session: string, approval: string, words: readonly string[], ungiven?: string): void =>
  words.forEach((text, n) => text.trim() && setDraft(wordsAt(place, session, approval, n), { text, ungiven }));

/** Whether a computer, by what it said last (`desk`), still has the dialog
 *  `approval` of `session`: something else may show in front of it. */
export const isDialogAsked = (desk: Desk | undefined, session: string, approval: string): boolean =>
  desk?.sessions?.[session]?.pending?.id === approval || !!desk?.floor?.needs.some((n) => n.id.endsWith(`:${approval}`));

/** Drops the words for dialogs that a computer, by what it said last (`desk`),
 *  no longer has. Those sent and not given are the person's to send, or not,
 *  from the session: what to tell them of it, if there are any. */
export const dropWords = (place: string, desk: Desk | undefined): string | null => {
  const isOver = (key: string): boolean => {
    const { place: at, id } = partsOf(key);
    const [kind, session, approval] = id.split(":");
    return at === place && kind === WORDS && !isDialogAsked(desk, session!, approval!);
  };
  const { drafts } = useTells.getState();
  const over = Object.keys(drafts).filter(isOver).sort();
  if (!over.length) return null;
  const ungiven = over.filter((key) => drafts[key]!.ungiven);
  const moved = ungiven.reduce((all, key) => withWords(all, place, partsOf(key).id.split(":")[1]!, [drafts[key]!.text]), drafts);
  useTells.setState({ drafts: butFor(moved, isOver) });
  keepDrafts(place);
  return ungiven[0] ? `${drafts[ungiven[0]]!.ungiven} ${LEFT}` : null;
};

/** Has what was begun at `at` be in answer to `answers` after all. */
export const keepDraft = (at: string, answers: string | undefined): void => setDraft(at, { ...draftAt(useTells.getState().drafts, at), answers });

/** What a session asked, by its computer and itself. */
export const askedRef = (place: string, need: FloorNeed): string => keyOf(place, askId(need));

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
  await patchBox(key, (box) => box.map((m) => (m.id === message && isTheirs(m) ? { ...m, id: m.named ? m.id : crypto.randomUUID(), state: "waiting", tried: false, why: undefined } : m)));
  await sendWaiting(key);
};

export const leaveTell = async (key: string, message: string): Promise<void> => {
  await patchBox(key, (box) => without(box, message));
  await sendWaiting(key);
};

/** Puts a message that wasn't sent back where it was written, after what is
 *  being written there now. */
export const rewrite = async (key: string, message: string): Promise<void> => {
  const m = boxAt(key).find((o) => o.id === message);
  if (m?.state !== "refused") return;
  const now = draftAt(useTells.getState().drafts, key);
  setDraft(key, now.text.trim() ? { ...now, text: `${now.text.trimEnd()}\n\n${m.text}` } : { text: m.text, answers: m.answers });
  await leaveTell(key, message);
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

/** What Stop ends that `s` does now: its turn, or the question `need` that
 *  its terminal shows. Null for nothing: a request to allow and a plan have
 *  answers of their own. */
export const stopsNow = (s: Session, need: Need | undefined): string | null => {
  if (s.caps?.interrupt === "none" || !s.live) return null;
  if (s.state === "working") return "turn";
  return s.state === "blocked" && need && asksInTerminal(need, s.pending) ? need.id : null;
};

/** Whether `s` runs nowhere, and has a conversation to go on with. */
export const canStartAgain = (s: Session): boolean => !s.live && (!s.terminalId || ENDED.has(s.state)) && !!s.cliSessionId && s.caps?.resume !== "none";

/** Ends what the session at `key` did when the person said so (`stops`), and
 *  nothing it went on to since. A question still held for an answer is handed
 *  to the terminal first, as nothing ends it before. */
export const stopSession = async (key: string, stops: string, need: Need | undefined): Promise<void> => {
  const { place, id } = partsOf(key);
  const now = useLive.getState().desks[place]?.sessions?.[id];
  if (!now || stopsNow(now, need) !== stops) return patch("problems", key, MOVED_ON);
  const asked = stops !== "turn" && now.pending?.answerable && need?.answer.kind === "decide" ? need.answer.at : null;
  await asking(key, async (desk) => {
    if (asked) await floorOf(hubOf(computerOf(place)!)).decide(asked, "deny");
    await desk.interrupt(id);
  });
  if (asked) await readNeeds(place);
};

/** Why the person can't write to `s` from here, or null when they can. */
export const whyNotTold = (s: Session, computer: Computer): string | null => {
  if (s.state === "closed") return "This session has ended.";
  if (s.origin === "external") return `This session runs in another terminal on ${computer.name}, so Desk can’t write to it.`;
  if (!lineOf(s).on) return "Desk can’t write to this kind of session.";
  return mayRunOn(computer) ? null : mayNotRun(computer.name);
};

export const restoreTells = async (place: string): Promise<void> => {
  if (!computerOf(place)) return;
  const [box, kept] = await Promise.all([restore<Outbox>(place, "line"), restore<Kept>(place, "drafts")]);
  if (!computerOf(place)) return;
  const ofPlace = <T>(all: [string, T][] = []): Record<string, T> => Object.fromEntries(all.map(([id, one]) => [keyOf(place, id), one]));
  useTells.setState(({ boxes, drafts, answered }) => ({
    boxes: { ...boxes, [place]: reopened(box ?? NONE) },
    drafts: { ...drafts, ...ofPlace(kept?.drafts) },
    answered: { ...answered, ...ofPlace(kept?.answered) },
  }));
};

/** Sends what waits for the sessions of a computer that was reached, and looks
 *  whether what was given back to the person came late. */
export const resumeTells = (place: string): void =>
  new Set((useTells.getState().boxes[place] ?? NONE).map((m) => m.agent)).forEach((id) => {
    const key = keyOf(place, id);
    void (boxAt(key).some(isTheirs) ? readLine(key) : sendWaiting(key));
  });

export const forgetTells = (place: string): void => {
  [...timers].filter(([key]) => partsOf(key).place === place).forEach(([key, timer]) => {
    clearTimeout(timer);
    timers.delete(key);
  });
  useTells.setState(({ boxes: { [place]: _box, ...boxes }, answered, ...rest }) => ({
    boxes,
    answered: withoutPlace(answered, place),
    drafts: withoutPlace(rest.drafts, place),
    had: withoutPlace(rest.had, place),
    sent: withoutPlace(rest.sent, place),
    longer: withoutPlace(rest.longer, place),
    problems: withoutPlace(rest.problems, place),
  }));
};
