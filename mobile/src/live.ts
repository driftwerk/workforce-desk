import { create } from "zustand";
import { startOfLocalDay } from "../../src/floor/time";
import { DeskHub, HubError } from "../../src/hub/client";
import { floorOf } from "../../src/hub/floor";
import { pairedHub } from "../../src/hub/net";
import { apply } from "../../src/hub/sessions";
import type { Choice, DecideRef, FloorView, Session } from "../../src/hub/types";
import { HubLink } from "../../src/hubs/link";
import { needsOf, type Need as Item, type NeedAct } from "../../src/needs/api";
import { forgetChat, restoreChat, resumeChat } from "./chat";
import { computerOf, hubOf, paired, useComputers } from "./computers";
import { said, unanswered } from "./errors";
import type { Computer } from "./native";
import { forgetSaves, restore, saveSoon } from "./saved";

/** What a computer last said of itself. */
export interface Desk {
  sessions?: Record<string, Session>;
  floor?: FloorView;
  items?: Item[];
}

/** How an answer the person gave stands: on its way, one only their
 *  computer can take, or not taken. */
export type Answered = { state: "sending" } | { state: "useComputer"; why: string } | { state: "failed"; why: string };

interface Live {
  desks: Record<string, Desk>;
  /** By `<computer>/<need>`. */
  answers: Record<string, Answered>;
  /** What became of the last answer, when it isn't plain to see. */
  news: string | null;
}

export const useLive = create<Live>(() => ({ desks: {}, answers: {}, news: null }));

const NEEDS_EVERY_MS = 60_000;

/** The computers followed, by id, and how to stop hearing each while it's
 *  online. */
const following = new Map<string, { stop: (() => void) | null }>();

const patch = (id: string, change: (was: Desk) => Desk): void => {
  if (!following.has(id)) return;
  useLive.setState(({ desks }) => ({ desks: { ...desks, [id]: { ...desks[id], ...change(desks[id] ?? {}) } } }));
  saveSoon(id, "desk", () => useLive.getState().desks[id] ?? {});
};

const quietly = (what: string, call: Promise<unknown>): Promise<void> =>
  call.then(
    () => undefined,
    (e: unknown) => console.warn(`${what} couldn’t be read:`, e),
  );

export const readFloor = (computer: Computer): Promise<void> =>
  quietly(
    "the floor",
    floorOf(hubOf(computer))
      .floor(startOfLocalDay())
      .then((floor) => patch(computer.id, () => ({ floor }))),
  );

const readItems = (computer: Computer): Promise<void> =>
  quietly(
    "what needs you",
    needsOf(hubOf(computer))
      .list()
      .then((items) => patch(computer.id, () => ({ items }))),
  );

const readNeeds = (computer: Computer): Promise<void> =>
  Promise.all([readFloor(computer), readItems(computer)]).then(() => undefined);

/** Reads what waits on the person again, on every computer online. */
export const refreshNeeds = (): Promise<void> =>
  Promise.all(
    paired(useComputers.getState().list)
      .filter((c) => c.link === "online")
      .map(readNeeds),
  ).then(() => undefined);

const hear = (computer: Computer): (() => void) => {
  const hub = hubOf(computer);
  const moved = () => void readNeeds(computer).then(() => resumeChat(computer.id));
  const stopEvents = new DeskHub(pairedHub(hub)).events(
    (e) => patch(computer.id, ({ sessions }) => ({ sessions: apply(sessions ?? {}, e) })),
    () => undefined,
  );
  const link = new HubLink(
    hub,
    { hello: moved, changed: moved, delivered: moved, closed: () => undefined, unavailable: () => undefined },
    async () => null,
  );
  const timer = setInterval(moved, NEEDS_EVERY_MS);
  return () => {
    clearInterval(timer);
    stopEvents();
    link.close();
  };
};

const begin = async (id: string): Promise<void> => {
  const entry = { stop: null };
  following.set(id, entry);
  const kept = await restore<Desk>(id, "desk");
  if (following.get(id) !== entry) return;
  if (kept) useLive.setState(({ desks }) => ({ desks: { ...desks, [id]: { ...kept, ...desks[id] } } }));
  await restoreChat(id);
  resumeChat(id);
};

const forget = (id: string): void => {
  following.get(id)?.stop?.();
  following.delete(id);
  forgetSaves(id);
  forgetChat(id);
  useLive.setState(({ desks, answers }) => ({
    desks: Object.fromEntries(Object.entries(desks).filter(([k]) => k !== id)),
    answers: Object.fromEntries(Object.entries(answers).filter(([k]) => !k.startsWith(`${id}/`))),
  }));
};

/** Hears each of `computers` while it's online, and holds nothing of one
 *  that is gone. */
const follow = (computers: Computer[]): void => {
  [...following.keys()].filter((id) => !computers.some((c) => c.id === id)).forEach(forget);
  computers.forEach((c) => {
    if (!following.has(c.id)) void begin(c.id);
    const entry = following.get(c.id)!;
    if (c.link === "online") entry.stop ??= hear(c);
    else {
      entry.stop?.();
      entry.stop = null;
    }
  });
};

/** Follows the computers as they come and go, until the returned function
 *  is called. */
export const followDesks = (): (() => void) => {
  const now = () => {
    const { list } = useComputers.getState();
    if (list) follow(paired(list));
  };
  const stop = useComputers.subscribe(now);
  now();
  return () => {
    stop();
    [...following.keys()].forEach(forget);
  };
};

const NEEDS_FACE_ID = "phone_needs_face_id";

const answered = (key: string, how: Answered | null): void =>
  useLive.setState(({ answers }) => {
    const { [key]: _was, ...rest } = answers;
    return { answers: how ? { ...rest, [key]: how } : rest };
  });

/** Gives an answer, then reads what still waits: whether it's settled. One
 *  answered elsewhere is news, not a failure. */
const giving = async (id: string, key: string, give: (computer: Computer) => Promise<unknown>): Promise<boolean> => {
  const computer = computerOf(id);
  const at = `${id}/${key}`;
  if (!computer || useLive.getState().answers[at]?.state === "sending") return false;
  answered(at, { state: "sending" });
  try {
    await give(computer);
    await readNeeds(computer);
    answered(at, null);
    return true;
  } catch (e) {
    if (e instanceof HubError && e.code === NEEDS_FACE_ID) {
      answered(at, { state: "useComputer", why: e.message });
      return false;
    }
    await readNeeds(computer);
    if (e instanceof HubError && (e.status === 409 || e.status === 404)) {
      answered(at, null);
      useLive.setState({ news: "That was already answered." });
      return true;
    }
    const why = unanswered(e) ? "Your computer didn’t say whether it got that. If this still waits, answer it again." : said(e);
    answered(at, { state: "failed", why });
    return false;
  }
};

export const decide = (id: string, key: string, at: DecideRef, choice: Choice): Promise<boolean> =>
  giving(id, key, (c) => floorOf(hubOf(c)).decide(at, choice));

export const actOn = (id: string, key: string, item: string, act: NeedAct): Promise<boolean> =>
  giving(id, key, (c) => needsOf(hubOf(c)).act(item, act));

export const heardNews = (): void => useLive.setState({ news: null });
