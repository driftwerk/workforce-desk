import { create } from "zustand";
import { RECONNECT_GRACE_MS, UNCONFIRMED_MS } from "../../src/chat/conversation";
import type { ServerMessage } from "../../src/chat/types";
import { pairedHub } from "../../src/hub/net";
import { backoff, detach, keepAlive, OPEN } from "../../src/hub/socket";
import type { DeskSocket } from "../../src/hub/transport";
import { conversationOf, partsOf, withoutPlace } from "./keys";
import { begunOn, confirms, heardOn, isEnd, isForeignEnd, isPiece, isToRead, linePath, liveIn, lostLine, sentAs, settledLine, SILENT, withNothingAsked, withoutTurns, wordOf, type Line, type Sending, type Word } from "./line";
import { hubOf, placeOf } from "./places";

// The connections to workspaces, one to a conversation, each open for as
// long as something holds it: a screen, a message on its way, or a voice.

/** By `<workspace>/<agent>`, and a thread of it by `<workspace>/<agent>#<message>`. */
export const useLines = create<Record<string, Line>>(() => ({}));

export const lineOf = (key: string): Line => useLines.getState()[key] ?? SILENT;

/** How long a turn may say nothing before it's asked whether it still runs. */
const QUIET_MS = 120_000;

/** How long a turn is taken to run still while that is asked. */
const RENEWS_MS = 5_000;

/** How often what is being written is shown anew: a workspace says it in many
 *  small pieces. */
const PIECES_MS = 50;

interface Sent {
  isBegun: boolean;
  words: Word[];
  tell: (() => void) | null;
  /** Until when the workspace may say nothing of it. */
  timer: ReturnType<typeof setTimeout> | undefined;
}

/** Called when the conversation is to be read, and what waits be sent; the
 *  first alone when it `onlyReads`. */
type Moved = (onlyReads?: boolean) => void;

interface Wire {
  held: number;
  moved: Moved;
  ws: DeskSocket | null;
  alive: ReturnType<typeof keepAlive> | null;
  tries: number;
  again: ReturnType<typeof setTimeout> | undefined;
  settles: ReturnType<typeof setTimeout> | undefined;
  quiet: ReturnType<typeof setTimeout> | undefined;
  renews: ReturnType<typeof setTimeout> | undefined;
  sent: Map<string, Sent>;
  /** The turns nothing more is to be shown of. */
  let: Set<string>;
  /** Those of them the person stopped: what they still came to is read. */
  stopped: Set<string>;
  /** What was written since it was last shown, as one frame. */
  pieces: ServerMessage | null;
  shows: ReturnType<typeof setTimeout> | undefined;
}

const wires = new Map<string, Wire>();
/** The workspaces that can be reached. */
const awake = new Set<string>();

const put = (key: string, change: (was: Line) => Line): void => useLines.setState((all) => ({ [key]: change(all[key] ?? SILENT) }));

const told = (wire: Wire, ref: string, word: Word): void => {
  const sent = wire.sent.get(ref);
  if (!sent || (word.type === "begun" && sent.isBegun)) return;
  clearTimeout(sent.timer);
  sent.isBegun = true;
  sent.words.push(word);
  sent.tell?.();
  if (word.type !== "begun") wire.sent.delete(ref);
};

const allTold = (wire: Wire, word: Word): void => [...wire.sent.keys()].forEach((ref) => told(wire, ref, word));

/** Waits for a turn left running to say that it still is. */
const awaitTurns = (key: string, wire: Wire): void => {
  clearTimeout(wire.settles);
  wire.settles = setTimeout(() => {
    put(key, settledLine);
    wire.moved();
  }, RECONNECT_GRACE_MS);
};

const endRenewal = (key: string, wire: Wire): void => {
  clearTimeout(wire.renews);
  if (lineOf(key).isRenewing) put(key, (line) => ({ ...line, isRenewing: false }));
};

const cut = (key: string, wire: Wire): void => {
  showPieces(key, wire);
  endRenewal(key, wire);
  [wire.again, wire.settles, wire.quiet].forEach(clearTimeout);
  wire.alive?.stop();
  detach(wire.ws);
  wire.ws = null;
  // On the next connection only a turn that still runs is heard of.
  wire.let.clear();
  wire.stopped.clear();
  const { features, turns } = lineOf(key);
  if (features) put(key, (line) => lostLine(withoutTurns(line, [...wire.sent.keys()].filter((ref) => !turns[ref]?.isBegun))));
  allTold(wire, { type: "lost" });
};

const reopen = (key: string, wire: Wire): void => {
  cut(key, wire);
  open(key, wire);
};

/** Connects anew a line that wasn't lost. */
const renew = (key: string, wire: Wire): void => {
  reopen(key, wire);
  if (!wire.ws) return;
  put(key, (line) => ({ ...line, isRenewing: true }));
  wire.renews = setTimeout(() => endRenewal(key, wire), RENEWS_MS);
};

const awaitWords = (key: string, wire: Wire): void => {
  clearTimeout(wire.quiet);
  if (liveIn(lineOf(key)).length > 0) wire.quiet = setTimeout(() => renew(key, wire), QUIET_MS);
};

const take = (key: string, wire: Wire, said: ServerMessage): void => {
  const { turn_ref: ref } = said;
  const was = lineOf(key);
  const line = heardOn(was, said, Date.now());
  if (line !== was) put(key, () => line);
  if (said.type === "connected") wire.tries = 0;
  if (said.type === "connected" || said.type === "resync") awaitTurns(key, wire);
  const word = ref ? wordOf(said, line.turns[ref]?.text ?? "") : null;
  if (ref && word?.type === "busy") letGoOf(key, wire, [ref]);
  if (ref && word) told(wire, ref, word);
  // An answer to a ping says nothing of a turn.
  if (line !== was) awaitWords(key, wire);
  // One that wasn't taken changes nothing: it's tried again later. Nor does
  // someone else's: two that wait would have each other try without end.
  if (word?.type !== "busy" && isToRead(was, line, said)) wire.moved(isForeignEnd(was, said));
};

const showPieces = (key: string, wire: Wire): void => {
  const { pieces } = wire;
  if (!pieces) return;
  clearTimeout(wire.shows);
  wire.pieces = null;
  take(key, wire, pieces);
};

const hear = (key: string, wire: Wire, said: ServerMessage): void => {
  const { turn_ref: ref } = said;
  // One taken to be over that says how it stands runs still.
  if (ref && said.type === "turn_snapshot" && !wire.stopped.has(ref)) wire.let.delete(ref);
  if (ref && wire.let.has(ref)) {
    // Only read after one that wasn't stopped: one turned away ends so too.
    if (isEnd(said)) wire.moved(!wire.stopped.has(ref));
    return;
  }
  if (wire.pieces?.turn_ref !== ref || !isPiece(lineOf(key), said)) showPieces(key, wire);
  if (!isPiece(lineOf(key), said)) return take(key, wire, said);
  if (!wire.pieces) wire.shows = setTimeout(() => showPieces(key, wire), PIECES_MS);
  wire.pieces = { ...said, content: (wire.pieces?.content ?? "") + (said.content ?? "") };
};

const open = (key: string, wire: Wire): void => {
  const { place: id, agent, thread } = conversationOf(key);
  const place = placeOf(id);
  if (wire.ws || !place || !awake.has(id)) return;
  const ws = pairedHub(hubOf(place)).socket(linePath(agent, thread));
  wire.ws = ws;
  ws.onopen = () => {
    wire.alive = keepAlive(ws);
  };
  ws.onmessage = ({ data }) => {
    wire.alive?.heard();
    let said: ServerMessage;
    try {
      said = JSON.parse(data as string) as ServerMessage;
    } catch {
      return;
    }
    hear(key, wire, said);
  };
  ws.onclose = () => {
    cut(key, wire);
    wire.again = setTimeout(() => open(key, wire), backoff(wire.tries++));
  };
};

const letGoOf = (key: string, wire: Wire, refs: readonly string[]): void => {
  showPieces(key, wire);
  refs.forEach((ref) => ref && wire.let.add(ref));
  put(key, (line) => withoutTurns(line, refs));
};

/** Keeps the conversation `key` connected until the returned function is
 *  called; `moved`, each time it's to be read again. */
export const holdLine = (key: string, moved: Moved): (() => void) => {
  const wire: Wire = wires.get(key) ?? { held: 0, moved, ws: null, alive: null, tries: 0, again: undefined, settles: undefined, quiet: undefined, renews: undefined, sent: new Map(), let: new Set(), stopped: new Set(), pieces: null, shows: undefined };
  wires.set(key, wire);
  wire.held++;
  open(key, wire);
  let isHeld = true;
  return () => {
    if (!isHeld) return;
    isHeld = false;
    if (--wire.held > 0 || wires.get(key) !== wire) return;
    wires.delete(key);
    cut(key, wire);
    // What was asked still waits on the person when they come back.
    const { asked } = lineOf(key);
    useLines.setState(({ [key]: _gone, ...rest }) => (asked ? { ...rest, [key]: { ...SILENT, asked } } : rest), true);
  };
};

const linesOn = (place: string): [string, Wire][] => [...wires].filter(([key]) => partsOf(key).place === place);

/** The workspace can be reached: connects what is held of it, anew. */
export const wakeLines = (place: string): void => {
  awake.add(place);
  linesOn(place).forEach(([key, wire]) => {
    wire.tries = 0;
    reopen(key, wire);
  });
};

export const restLines = (place: string): void => {
  awake.delete(place);
  linesOn(place).forEach(([key, wire]) => cut(key, wire));
};

export const forgetLines = (place: string): void => {
  restLines(place);
  linesOn(place).forEach(([key]) => wires.delete(key));
  useLines.setState((all) => withoutPlace(all, place), true);
};

/** A message on its way: what comes of it, word by word. The last is any
 *  but `begun`. */
export interface OnItsWay {
  next: () => Promise<Word>;
}

const NOT_SENT: OnItsWay = { next: () => Promise.resolve({ type: "unsent" }) };

/** Sends `message`, once, on a line that is connected. */
export const sendOn = (key: string, message: Omit<Sending, "thread">): OnItsWay => {
  const wire = wires.get(key);
  const line = lineOf(key);
  if (!wire?.ws || wire.ws.readyState !== OPEN || !confirms(line)) return NOT_SENT;
  const ref = crypto.randomUUID();
  const sent: Sent = { isBegun: false, words: [], tell: null, timer: setTimeout(() => reopen(key, wire), UNCONFIRMED_MS) };
  wire.sent.set(ref, sent);
  put(key, (was) => begunOn(was, ref, Date.now()));
  try {
    const { agent, thread } = conversationOf(key);
    wire.ws.send(JSON.stringify(sentAs(line, agent, { ...message, thread, ref })));
  } catch (e) {
    console.warn("a message didn’t leave this phone:", e);
    letGoOf(key, wire, [ref]);
    told(wire, ref, { type: "unsent" });
  }
  awaitWords(key, wire);
  const next = async (): Promise<Word> => {
    while (sent.words.length === 0)
      await new Promise<void>((resolve) => {
        sent.tell = resolve;
      });
    return sent.words.shift()!;
  };
  return { next };
};

/** Resolves once `key` is connected, if it's being renewed, or that fails. */
const renewed = (key: string): Promise<void> =>
  new Promise((resolve) => {
    const isDone = (line = SILENT): boolean => !line.isRenewing || !!line.features;
    if (isDone(lineOf(key))) return resolve();
    const stop = useLines.subscribe((all) => {
      if (!isDone(all[key])) return;
      stop();
      resolve();
    });
  });

/** Asks for what runs in the conversation to be stopped; whether that could
 *  be asked. */
export const stopOn = async (key: string): Promise<boolean> => {
  await renewed(key);
  const wire = wires.get(key);
  const { features, session, turns } = lineOf(key);
  if (!wire?.ws || wire.ws.readyState !== OPEN || !features || !session) return false;
  try {
    wire.ws.send(JSON.stringify({ type: "cancel", session_id: session, agent_id: conversationOf(key).agent }));
  } catch (e) {
    console.warn("an agent couldn’t be asked to stop:", e);
    return false;
  }
  allTold(wire, { type: "stopped" });
  Object.keys(turns).forEach((ref) => wire.stopped.add(ref));
  letGoOf(key, wire, Object.keys(turns));
  awaitWords(key, wire);
  return true;
};

/** The person has gone on since the agent asked something of them. */
export const forgetAsked = (key: string): void => {
  if (lineOf(key).asked) put(key, withNothingAsked);
};

/** Connects a conversation anew: a workspace may have begun another under the
 *  same name, which the connection there is wouldn't hear. */
export const renewLine = (key: string): void => {
  const wire = wires.get(key);
  if (wire) renew(key, wire);
};

/** Connects a conversation that is held anew, to find out whether a turn runs
 *  in it: one is `atWork`, it's `idle`, or that couldn't be told. */
export const standsOn = (key: string): Promise<"atWork" | "idle" | null> =>
  new Promise((resolve) => {
    renewLine(key);
    const ends = (how: "atWork" | "idle" | null): void => {
      clearTimeout(timer);
      stop();
      resolve(how);
    };
    const timer = setTimeout(() => ends(null), UNCONFIRMED_MS);
    const stop = useLines.subscribe((all) => {
      const line = all[key];
      if (!line) ends(null);
      else if (liveIn(line).length > 0) ends("atWork");
      else if (line.isSettled) ends("idle");
    });
  });

/** Shows no more of the turns `refs`: the conversation shows what came of
 *  them. */
export const showNoMore = (key: string, refs: readonly string[]): void => {
  const wire = wires.get(key);
  if (wire && refs.length > 0) letGoOf(key, wire, refs);
};
