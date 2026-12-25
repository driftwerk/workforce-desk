import { create } from "zustand";
import { startOfLocalDay } from "../../src/floor/time";
import { DeskHub, HubError, hubCall } from "../../src/hub/client";
import { floorOf } from "../../src/hub/floor";
import { pairedHub, type HubRef } from "../../src/hub/net";
import { apply } from "../../src/hub/sessions";
import type { Choice, DecideRef, FloorView, Session } from "../../src/hub/types";
import { HubLink } from "../../src/hubs/link";
import { needsOf, type Need as Item, type NeedAct } from "../../src/needs/api";
import { appearanceOf, HAS_APPEARANCE, type Appearance } from "./appearance";
import type { Listed } from "./agents";
import { forgetChats, restoreChat, resumeChats } from "./chat";
import { computerOf, hubOf, isOnline, paired, useComputers } from "./computers";
import { said, unanswered } from "./errors";
import type { Computer } from "./native";
import { leaveComputer } from "./nav";
import { forgetSaves, restore, saveSoon } from "./saved";
import { forgetTalks, HAS_CONVERSATIONS } from "./talk";
import { takingTurns } from "./turns";

/** What a computer last said of itself. */
export interface Desk {
  sessions?: Record<string, Session>;
  floor?: FloorView;
  items?: Item[];
  /** The agents the person may see there. */
  agents?: Listed[];
  /** The person's own agent, as an earlier version of the app kept it. */
  own?: string | null;
  appearance?: Appearance | null;
}

export type Reading = "unread" | "read" | "failed";

/** How much of a `Desk` is so now, rather than what was last known. */
export interface Fresh {
  /** Its sessions come in as they change. */
  sessions: boolean;
  /** How the last reading of what waits on the person went, since it
   *  connected. */
  needs: Reading;
  /** The same of its floor alone: its bosses, and what they are doing. */
  floor: Reading;
  /** The same of its agents. */
  agents: Reading;
  /** Whether its Desk has a session's conversation to read; null until it
   *  has said. */
  conversations: boolean | null;
}

export const STALE: Fresh = { sessions: false, needs: "unread", floor: "unread", agents: "unread", conversations: null };

/** How an answer the person gave stands: on its way, one only their
 *  computer can take, or not taken. */
export type Answered = { state: "sending" } | { state: "useComputer"; why: string } | { state: "failed"; why: string };

interface Live {
  desks: Record<string, Desk>;
  /** The computers whose last known things were read back, if any were kept. */
  restored: Record<string, true>;
  /** None for a computer that isn't online. */
  fresh: Record<string, Fresh>;
  /** By `<computer>/<need>`. */
  answers: Record<string, Answered>;
  /** What became of the last answer, when it isn't plain to see. */
  news: string | null;
}

const without = <T>(all: Record<string, T>, gone: (key: string) => boolean): Record<string, T> =>
  Object.fromEntries(Object.entries(all).filter(([k]) => !gone(k)));

export const useLive = create<Live>(() => ({ desks: {}, restored: {}, fresh: {}, answers: {}, news: null }));

const NEEDS_EVERY_MS = 60_000;

/** The computers followed, by id, and how to stop hearing each while it's
 *  online. */
const following = new Map<string, { stop: (() => void) | null }>();

const patch = (id: string, change: (was: Desk) => Desk): void => {
  if (!following.has(id)) return;
  useLive.setState(({ desks }) => ({ desks: { ...desks, [id]: { ...desks[id], ...change(desks[id] ?? {}) } } }));
  saveSoon(id, "desk", () => useLive.getState().desks[id] ?? {});
};

const freshen = (id: string, change: Partial<Fresh>): void => {
  if (!following.get(id)?.stop) return;
  useLive.setState(({ fresh }) => ({ fresh: { ...fresh, [id]: { ...(fresh[id] ?? STALE), ...change } } }));
};

/** Reads something of computer `id`; whether it could. */
const reading = (what: string, read: (hub: HubRef) => Promise<Partial<Desk>>): ((id: string) => Promise<boolean>) =>
  takingTurns(async (id) => {
    const computer = computerOf(id);
    if (!computer) return false;
    try {
      const change = await read(hubOf(computer));
      patch(id, () => change);
      return true;
    } catch (e) {
      console.warn(`${what} couldn’t be read:`, e);
      return false;
    }
  });

const readBosses = reading("the floor", async (hub) => ({ floor: await floorOf(hub).floor(startOfLocalDay()) }));

export const readFloor = async (id: string): Promise<boolean> => {
  const read = await readBosses(id);
  freshen(id, { floor: read ? "read" : "failed" });
  return read;
};

const readRoster = reading("the person’s agents", async (hub) => {
  const { agents } = await hubCall<{ agents: (Pick<Listed, "id" | "takesPhoneMessages"> & { name?: string | null; default?: boolean })[] }>(hub, "GET", "/api/agents");
  return { agents: agents.map((a) => ({ id: a.id, name: a.name || a.id, default: !!a.default, takesPhoneMessages: a.takesPhoneMessages })) };
});

export const readAgents = async (id: string): Promise<void> => freshen(id, { agents: (await readRoster(id)) ? "read" : "failed" });

const readItems = reading("what needs you", async (hub) => ({ items: await needsOf(hub).list() }));

const readNeeds = async (id: string, floor = readFloor(id)): Promise<void> => {
  const read = await Promise.all([floor, readItems(id)]);
  freshen(id, { needs: read.every(Boolean) ? "read" : "failed" });
};

const readAppearance = reading("how Desk looks", async (hub) => {
  const { appearance } = await hubCall<{ appearance: unknown }>(hub, "GET", "/api/desk/appearance");
  return { appearance: appearanceOf(appearance) };
});

const onEveryOnline = (read: (id: string) => Promise<void>) => async (): Promise<void> => {
  const online = paired(useComputers.getState().list).filter((c) => c.link === "online");
  await Promise.all(online.map((c) => read(c.id)));
};

/** Reads what waits on the person again, on every computer online. */
export const refreshNeeds = onEveryOnline((id) => readNeeds(id));

/** Reads who the person can talk to again, on every computer online. */
export const refreshAgents = onEveryOnline(async (id) => void (await Promise.all([readFloor(id), readAgents(id)])));

const hear = (computer: Computer): (() => void) => {
  const hub = hubOf(computer);
  const moved = () => {
    const floor = readFloor(computer.id);
    void floor.then(() => resumeChats(computer.id));
    void readNeeds(computer.id, floor);
  };
  const stopEvents = new DeskHub(pairedHub(hub)).events(
    (e) => patch(computer.id, ({ sessions }) => ({ sessions: apply(sessions ?? {}, e) })),
    (sessions) => freshen(computer.id, { sessions }),
  );
  const link = new HubLink(
    hub,
    {
      hello: (features) => {
        freshen(computer.id, { conversations: features.has(HAS_CONVERSATIONS) });
        moved();
        void readAgents(computer.id);
        if (features.has(HAS_APPEARANCE)) void readAppearance(computer.id);
      },
      changed: (what) => (what === "appearance" ? void readAppearance(computer.id) : moved()),
      delivered: moved,
      closed: () => undefined,
      unavailable: () => undefined,
    },
    async () => null,
  );
  const timer = setInterval(() => {
    moved();
    void readAgents(computer.id);
  }, NEEDS_EVERY_MS);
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
  useLive.setState(({ desks, restored }) => ({
    desks: kept ? { ...desks, [id]: { ...kept, ...desks[id] } } : desks,
    restored: { ...restored, [id]: true },
  }));
  await restoreChat(id, kept);
  resumeChats(id);
};

const forget = (id: string): void => {
  following.get(id)?.stop?.();
  following.delete(id);
  forgetSaves(id);
  forgetChats(id);
  forgetTalks(id);
  leaveComputer(id);
  useLive.setState(({ desks, restored, fresh, answers }) => ({
    desks: without(desks, (k) => k === id),
    restored: without(restored, (k) => k === id),
    fresh: without(fresh, (k) => k === id),
    answers: without(answers, (k) => k.startsWith(`${id}/`)),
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
    else if (entry.stop) {
      entry.stop();
      entry.stop = null;
      useLive.setState(({ fresh }) => ({ fresh: without(fresh, (k) => k === c.id) }));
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

const ONLY_THERE: ReadonlySet<string | undefined> = new Set(["phone_needs_face_id", "phone_request_not_shown"]);
const CHANGED: ReadonlySet<string | undefined> = new Set(["item_reworded", "phone_request_changed"]);

const answered = (id: string, key: string, how: Answered | null): void => {
  if (!following.has(id)) return;
  useLive.setState(({ answers }) => {
    const rest = without(answers, (k) => k === key);
    return { answers: how ? { ...rest, [key]: how } : rest };
  });
};

/** Gives an answer, then reads what still waits: whether it's settled. One
 *  answered elsewhere is news, not a failure. */
const giving = async (id: string, key: string, give: (computer: Computer) => Promise<unknown>): Promise<boolean> => {
  const computer = computerOf(id);
  const at = `${id}/${key}`;
  if (!computer || !isOnline(id) || useLive.getState().answers[at]?.state === "sending") return false;
  answered(id, at, { state: "sending" });
  try {
    await give(computer);
    await readNeeds(id);
    answered(id, at, null);
    return true;
  } catch (e) {
    if (e instanceof HubError && ONLY_THERE.has(e.code)) {
      answered(id, at, { state: "useComputer", why: e.message });
      return false;
    }
    await readNeeds(id);
    if (e instanceof HubError && CHANGED.has(e.code)) {
      const reread = useLive.getState().fresh[id]?.needs === "read";
      answered(id, at, reread ? null : { state: "failed", why: e.message });
      return false;
    }
    if (e instanceof HubError && (e.status === 409 || e.status === 404)) {
      answered(id, at, null);
      useLive.setState({ news: "That was already answered." });
      return true;
    }
    const why = unanswered(e) ? "Your computer didn’t say whether it got that. If this still waits, answer it again." : said(e);
    answered(id, at, { state: "failed", why });
    return false;
  }
};

export const decide = (id: string, key: string, at: DecideRef, choice: Choice): Promise<boolean> =>
  giving(id, key, (c) => floorOf(hubOf(c)).decide(at, choice));

export const actOn = (id: string, key: string, item: Item, act: NeedAct): Promise<boolean> =>
  giving(id, key, (c) => needsOf(hubOf(c)).act(item.id, { ...act, revision: item.revision }));

export const heardNews = (): void => useLive.setState({ news: null });
