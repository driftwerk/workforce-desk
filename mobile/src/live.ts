import { create } from "zustand";
import { startOfLocalDay } from "../../src/floor/time";
import { DeskHub, HubError, hubCall } from "../../src/hub/client";
import { floorOf } from "../../src/hub/floor";
import { pairedHub, type HubRef } from "../../src/hub/net";
import { apply } from "../../src/hub/sessions";
import type { Choice, DecideRef, FloorView, Session } from "../../src/hub/types";
import { HubLink, lacksLink } from "../../src/hubs/link";
import { needsOf, type Need as Item, type NeedAct } from "../../src/needs/api";
import { appearanceOf, HAS_APPEARANCE, type Appearance } from "./appearance";
import type { Listed } from "./agents";
import { DESK_DM } from "../../src/chat/types";
import { backoff } from "../../src/hub/socket";
import { followingTalk, forgetChats, giveBackAllOld, readChat, readGivenUp, restoreChat, resumeChats, useChats } from "./chat";
import { computerOf, isOnline, paired, useComputers } from "./computers";
import { said, unanswered } from "./errors";
import { keyOf, without } from "./keys";
import { restLines, wakeLines } from "./lines";
import type { Computer, Workspace } from "./native";
import { leaveComputer } from "./nav";
import { hubOf, isReached, isWorkspace, placeOf, type Place } from "./places";
import { forgetSaves, restore, saveSoon } from "./saved";
import { forgetTalks, HAS_CONVERSATIONS } from "./talk";
import { takingTurns } from "./turns";
import { askWhereItStands, useWorkspaces } from "./workspaces";

/** What a place last said of itself: a workspace, only its agents. */
export interface Desk {
  isWorkspace?: boolean;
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
  /** The places whose last known things were read back, if any were kept. */
  restored: Record<string, true>;
  /** None for a place that can't be reached. */
  fresh: Record<string, Fresh>;
  /** By `<computer>/<need>`. */
  answers: Record<string, Answered>;
  /** What became of the last answer, when it isn't plain to see. */
  news: string | null;
}

export const useLive = create<Live>(() => ({ desks: {}, restored: {}, fresh: {}, answers: {}, news: null }));

const NEEDS_EVERY_MS = 60_000;

interface Followed {
  isWorkspace: boolean;
  /** Stops hearing it, while it can be reached. */
  stop: (() => void) | null;
  /** Until a workspace that can't be is asked again, and how often it was. */
  again: ReturnType<typeof setTimeout> | null;
  asked: number;
}

/** The places followed, by id. */
const following = new Map<string, Followed>();

const patch = (id: string, change: (was: Desk) => Desk): void => {
  if (!following.has(id)) return;
  useLive.setState(({ desks }) => ({ desks: { ...desks, [id]: { ...desks[id], ...change(desks[id] ?? {}) } } }));
  saveSoon(id, "desk", () => useLive.getState().desks[id] ?? {});
};

const freshen = (id: string, change: Partial<Fresh>): void => {
  if (!following.get(id)?.stop) return;
  useLive.setState(({ fresh }) => ({ fresh: { ...fresh, [id]: { ...(fresh[id] ?? STALE), ...change } } }));
};

/** Has workspace `id` asked where it stands, once something it was asked
 *  failed as `e` in a way that may be its own. */
export const doubt = (id: string, e: unknown): void => {
  const place = placeOf(id);
  if (!place || !isWorkspace(place) || (!unanswered(e) && ![401, 403].includes((e as HubError).status))) return;
  askWhereItStands(id, true);
};

/** Reads something of place `id`; whether it could. */
const reading = (what: string, read: (hub: HubRef) => Promise<Partial<Desk>>): ((id: string) => Promise<boolean>) =>
  takingTurns(async (id) => {
    const place = placeOf(id);
    if (!place) return false;
    try {
      const change = await read(hubOf(place));
      patch(id, () => change);
      return true;
    } catch (e) {
      console.warn(`${what} couldn’t be read:`, e);
      doubt(id, e);
      return false;
    }
  });

const readBosses = reading("what runs and waits on you", async (hub) => ({ floor: await floorOf(hub).floor(startOfLocalDay()) }));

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

export const readNeeds = async (id: string, floor = readFloor(id)): Promise<void> => {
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

const refreshBosses = onEveryOnline(async (id) => void (await Promise.all([readFloor(id), readAgents(id)])));

/** Reads who the person can talk to again, wherever that can be reached. */
export const refreshAgents = async (): Promise<void> => {
  const workspaces = (useWorkspaces.getState().all?.hubs ?? []).filter(isReached);
  await Promise.all([refreshBosses(), ...workspaces.map((w) => readAgents(w.id))]);
};

const hearComputer = (computer: Computer): (() => void) => {
  const hub = hubOf(computer);
  const moved = () => {
    const floor = readFloor(computer.id);
    void floor.then(() => resumeChats(computer.id));
    void readNeeds(computer.id, floor);
    void readAgents(computer.id);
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
        if (features.has(HAS_APPEARANCE)) void readAppearance(computer.id);
      },
      changed: (what) => (what === "appearance" ? void readAppearance(computer.id) : moved()),
      delivered: moved,
      closed: () => undefined,
      unavailable: () => undefined,
    },
    async () => null,
  );
  const timer = setInterval(moved, NEEDS_EVERY_MS);
  return () => {
    clearInterval(timer);
    stopEvents();
    link.close();
  };
};

/** How long the app may be out of sight before its connections are taken for
 *  dead: the iPhone suspends it. */
const AWAY_MS = 5_000;

/** Calls `back` when the app is in front again after a while. */
const onReturn = (back: () => void): (() => void) => {
  let left = Infinity;
  const turned = (): void => {
    if (document.visibilityState !== "visible") left = Math.min(left, Date.now());
    else {
      if (Date.now() - left >= AWAY_MS) back();
      left = Infinity;
    }
  };
  document.addEventListener("visibilitychange", turned);
  return () => document.removeEventListener("visibilitychange", turned);
};

/** How long a workspace that has no link isn't asked for one: it may only
 *  have had none as it was brought up to date. */
const NO_LINK_MS = 600_000;

/** Hears a workspace: who is there, and what is said in the conversations
 *  that aren't open. */
const hearWorkspace = ({ id }: Workspace): (() => void) => {
  let again: ReturnType<typeof setTimeout> | undefined;
  const link = (): HubLink =>
    new HubLink(
      hubOf(placeOf(id)!),
      {
        hello: () => {
          void readAgents(id);
          resumeChats(id);
        },
        changed: () => undefined,
        delivered: ({ agentId, channel }) => {
          const key = keyOf(id, agentId);
          if (channel === DESK_DM && useChats.getState().chats[key]?.read) void readChat(key);
        },
        closed: () => undefined,
        unavailable: () => {
          again = setTimeout(renew, NO_LINK_MS);
          resumeChats(id);
        },
      },
      async (hub) => {
        if ((await lacksLink(hub)) && (await readRoster(id))) return "legacy";
        doubt(id, null);
        return null;
      },
    );
  const renew = (): void => {
    clearTimeout(again);
    now.close();
    now = link();
  };
  let now = link();
  wakeLines(id);
  void readAgents(id);
  const timer = setInterval(() => void readAgents(id).then(() => readGivenUp(id)), NEEDS_EVERY_MS);
  const stopReturns = onReturn(() => {
    renew();
    wakeLines(id);
  });
  return () => {
    clearInterval(timer);
    clearTimeout(again);
    stopReturns();
    now.close();
    restLines(id);
  };
};

const hear = (place: Place): (() => void) => (isWorkspace(place) ? hearWorkspace(place) : hearComputer(place));

const MAY_COME_BACK: ReadonlySet<Workspace["state"]> = new Set(["offline", "unreachable", "unwell"]);

/** Asks a workspace that can't be reached where it stands, ever more slowly,
 *  while the app is in front: its own side says when the network changes, but
 *  not that the workspace is back. */
const askAgain = (id: string, entry: Followed): void => {
  entry.again = setTimeout(() => {
    entry.again = null;
    const place = placeOf(id);
    if (following.get(id) !== entry || !place || !isWorkspace(place) || !MAY_COME_BACK.has(place.state)) return;
    if (document.visibilityState === "visible") doubt(id, null);
    askAgain(id, entry);
  }, 2 * backoff(++entry.asked));
};

const begin = async (id: string, isWorkspace: boolean): Promise<void> => {
  const entry: Followed = { isWorkspace, stop: null, again: null, asked: 0 };
  following.set(id, entry);
  const kept = await restore<Desk>(id, "desk");
  if (following.get(id) !== entry) return;
  useLive.setState(({ desks, restored }) => ({
    desks: kept || isWorkspace ? { ...desks, [id]: { ...kept, ...desks[id], ...(isWorkspace ? { isWorkspace } : {}) } } : desks,
    restored: { ...restored, [id]: true },
  }));
  await restoreChat(id, kept);
  resumeChats(id);
};

const rest = (id: string, entry: Followed): void => {
  if (!entry.stop) return;
  entry.stop();
  entry.stop = null;
  useLive.setState(({ fresh }) => ({ fresh: without(fresh, (k) => k === id) }));
};

const forget = (id: string): void => {
  const entry = following.get(id);
  entry?.stop?.();
  if (entry?.again) clearTimeout(entry.again);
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

const followOne = (place: Place): void => {
  const { id } = place;
  if (!following.has(id)) void begin(id, isWorkspace(place));
  const entry = following.get(id)!;
  if (isReached(place)) {
    entry.asked = 0;
    entry.stop ??= hear(place);
    return;
  }
  rest(id, entry);
  if (isWorkspace(place) && MAY_COME_BACK.has(place.state) && !entry.again) askAgain(id, entry);
};

/** Hears each of `places` while it can be reached, and holds nothing of one
 *  that is gone: one of a kind that can't be read just now isn't. */
const follow = (computers: Computer[] | null, workspaces: Workspace[] | null): void => {
  const places = [...(computers ?? []), ...(workspaces ?? [])];
  [...following]
    .filter(([id, { isWorkspace }]) => (isWorkspace ? workspaces : computers) && !places.some((p) => p.id === id))
    .forEach(([id]) => forget(id));
  places.forEach(followOne);
};

/** Follows the computers and workspaces as they come and go, until the
 *  returned function is called. */
export const followDesks = (): (() => void) => {
  void followingTalk();
  const now = () => {
    const { list } = useComputers.getState();
    follow(list && paired(list), useWorkspaces.getState().all?.hubs ?? null);
  };
  const stops = [useComputers.subscribe(now), useWorkspaces.subscribe(now)];
  now();
  const timer = setInterval(giveBackAllOld, NEEDS_EVERY_MS);
  return () => {
    clearInterval(timer);
    stops.forEach((stop) => stop());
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
