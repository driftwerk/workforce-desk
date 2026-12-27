import { create } from "zustand";
import { startOfLocalDay } from "../../src/floor/time";
import { DeskHub, HubError, hubCall } from "../../src/hub/client";
import type { FloorNeed } from "../../src/floor/merge";
import { floorOf } from "../../src/hub/floor";
import { pairedHub, type HubRef } from "../../src/hub/net";
import { apply } from "../../src/hub/sessions";
import type { Choice, DecideRef, DialogAnswer, DialogQuestion, FloorView, Need, Session } from "../../src/hub/types";
import { HubLink, lacksLink } from "../../src/hubs/link";
import { NEEDS_FEATURE, needsOf, type Need as Item, type NeedAct } from "../../src/needs/api";
import { appearanceOf, HAS_APPEARANCE, type Appearance } from "./appearance";
import { agentOn, type Listed } from "./agents";
import { DESK_DM, threadParent } from "../../src/chat/types";
import { backoff } from "../../src/hub/socket";
import { followingTalk, forgetChats, giveBackAllOld, readChat, readGivenUp, restoreChat, resumeChats, sendFiles, useChats } from "./chat";
import { computerOf, isOnline, paired, useComputers } from "./computers";
import { said, unanswered } from "./errors";
import { keyOf, without } from "./keys";
import { restLines, wakeLines } from "./lines";
import { reconnect, type Computer, type Workspace } from "./native";
import { leaveComputer, useNav } from "./nav";
import { goSoon } from "./parcels";
import { hubOf, isReached, isWorkspace, nameAmong, placeOf, placesNow, type Place } from "./places";
import { forgetSaves, restore, saveSoon } from "./saved";
import { forgetTalks, HAS_CONVERSATIONS } from "./talk";
import { dropWords, forgetTells, heardLine, isDialogAsked, leaveWords, markWords, restoreTells, resumeTells } from "./tell";
import { forgetThreads, threadsMoved } from "./threads";
import { takingTurns } from "./turns";
import { forgetVoices, hearVoices, MAKES_VOICES, OWN_AGENTS, placeAt, readVoices, restoreVoices, sendChoices, useVoices, type Refusal } from "./voices";
import { askId, asksInTerminal, isStillAsked, repliesTo } from "./waiting";
import { askWhereItStands, useWorkspaces } from "./workspaces";

/** What a place last said of itself: a workspace, only its agents and what
 *  waits on the person. */
export interface Desk {
  isWorkspace?: boolean;
  sessions?: Record<string, Session>;
  /** Of a workspace, only its needs. */
  floor?: FloorView;
  /** How far its clock was ahead of this phone's as it said its floor. */
  offset?: number;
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
  /** The same of whether it takes files from a phone, and gives those of its
   *  conversations. */
  files: boolean | null;
  /** Whether a message to a session goes there under its id, and once; null
   *  until it has said. */
  lineIds: boolean | null;
  /** Whether what a session's terminal asks is answered there; null until it
   *  has said. */
  questions: boolean | null;
  /** Whether it hasn't said what it can do in the time that takes. */
  silent: boolean;
  /** What it said it can do; null until it has. */
  features: ReadonlySet<string> | null;
}

export const STALE: Fresh = { sessions: false, needs: "unread", floor: "unread", agents: "unread", conversations: null, files: null, lineIds: null, questions: null, silent: false, features: null };

/** How an answer the person gave stands: on its way, with what its computer
 *  `was` known to have as they gave it; one only their computer can take; or
 *  not taken. */
export type Answered = { state: "sending"; was: Desk } | { state: "useComputer"; why: string } | { state: "failed"; why: string };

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

const TAKES_FILES = "desk.phone_files";

const takesFilesIn = ({ fresh }: Live, id: string): boolean | null => {
  const place = placeOf(id);
  return (!!place && isWorkspace(place)) || (fresh[id]?.files ?? null);
};

/** Whether files go to and come from the place `id`; null while a computer
 *  hasn't said. */
export const takesFiles = (id: string): boolean | null => takesFilesIn(useLive.getState(), id);

export const useTakesFiles = ({ id }: Place): boolean | null => useLive((s) => takesFilesIn(s, id));

const NEEDS_EVERY_MS = 60_000;

/** How long what waits for a computer to say what it can do waits for that. */
const SAYS_MS = 5_000;

const HAS_LINE_IDS = "desk.line.ids";
const HAS_QUESTIONS = "desk.questions";

/** The sessions' side of a computer's hub. */
export const deskAt = (hub: HubRef): DeskHub => new DeskHub(pairedHub(hub));

interface Followed {
  isWorkspace: boolean;
  /** Whether a workspace keeps a list of what needs its people; null until
   *  it has said. */
  keepsList: boolean | null;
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

const floorAt = async (hub: HubRef): Promise<{ floor: FloorView; offset: number }> => {
  const floor = await floorOf(hub).floor(startOfLocalDay());
  return { floor, offset: Date.parse(floor.asOf) - Date.now() };
};

const readBosses = reading("what runs and waits on you", floorAt);

const isRefusedAs = (e: unknown, ...statuses: number[]): boolean => e instanceof HubError && statuses.includes(e.status);

const NO_WORK = { working: [], done: [], lanes: [], counts: { working: 0, needsYou: 0, doneToday: 0 }, more: { done: 0, lanes: 0 } };

/** Reads what sessions and agents stopped on in a workspace, and nothing else
 *  of its floor: its agents are known by its own list. One without a floor
 *  has nothing waiting. */
const readStopped = reading("what waits on you in a workspace", async (hub) => {
  try {
    const { floor, offset } = await floorAt(hub);
    return { floor: { ...NO_WORK, asOf: floor.asOf, needs: floor.needs }, offset };
  } catch (e) {
    if (isRefusedAs(e, 404, 405)) return { floor: { ...NO_WORK, asOf: new Date().toISOString(), needs: [] }, offset: 0 };
    throw e;
  }
});

export const readFloor = async (id: string): Promise<boolean> => {
  const read = await (following.get(id)?.isWorkspace ? readStopped : readBosses)(id);
  freshen(id, { floor: read ? "read" : "failed" });
  return read;
};

const readRoster = reading("the person’s agents", async (hub) => {
  const { agents } = await hubCall<{ agents: (Pick<Listed, "id" | "takesPhoneMessages"> & { name?: string | null; default?: boolean })[] }>(hub, "GET", "/api/agents");
  return { agents: agents.map((a) => ({ id: a.id, name: a.name || a.id, default: !!a.default, takesPhoneMessages: a.takesPhoneMessages })) };
});

export const readAgents = async (id: string): Promise<boolean> => {
  const read = await readRoster(id);
  freshen(id, { agents: read ? "read" : "failed" });
  return read;
};

const readItems = reading("what needs you", async (hub) => {
  const { isWorkspace, keepsList } = following.get(hub.id) ?? {};
  if (isWorkspace && !keepsList) return keepsList === null ? {} : { items: [] };
  try {
    return { items: await needsOf(hub).list() };
  } catch (e) {
    // A workspace may keep its list from phones: then it has none for them.
    if (isWorkspace && isRefusedAs(e, 403)) return { items: [] };
    throw e;
  }
});

export const readNeeds = async (id: string, floor = readFloor(id)): Promise<boolean> => {
  const { isWorkspace, keepsList } = following.get(id) ?? {};
  const read = (await Promise.all([floor, readItems(id)])).every(Boolean);
  // Until a workspace has said whether it keeps a list, there may be more:
  // as it says so, it's read again.
  const isAllAsked = !isWorkspace || (keepsList !== null && following.get(id)?.keepsList === keepsList);
  freshen(id, { needs: !read ? "failed" : isAllAsked ? "read" : "unread" });
  return read;
};

/** Reads a computer's sessions, which come in by themselves too: what came
 *  in meanwhile is newer. */
const readSessions = reading("the sessions", async (hub) => {
  const known = () => useLive.getState().desks[hub.id]?.sessions;
  const before = known();
  const sessions = await deskAt(hub).sessions();
  return known() === before ? { sessions: apply({}, { type: "snapshot", sessions, restore: [], rooms: [] }) } : {};
});

const readAppearance = reading("how Desk looks", async (hub) => {
  const { appearance } = await hubCall<{ appearance: unknown }>(hub, "GET", "/api/desk/appearance");
  return { appearance: appearanceOf(appearance) };
});

const tryAgain = (place: Place): void => {
  if (isWorkspace(place)) return askWhereItStands(place.id);
  reconnect(place.id).catch((e: unknown) => console.warn("a computer wasn’t tried again:", e));
};

/** Reads something again wherever it can be; whether all of it was read. As
 *  the person `asked` for it, a place that isn't reached is tried again too,
 *  without waiting for it, and what couldn't be read is said. */
export type Refresh = (asked?: boolean) => Promise<boolean>;

const readingAgain =
  (read: (id: string) => Promise<boolean>, has: (place: Place) => boolean = () => true): Refresh =>
  async (asked = false) => {
    const places = placesNow().filter(has);
    if (asked) places.filter((p) => !isReached(p)).forEach(tryAgain);
    const went = await Promise.all(places.map((p) => isReached(p) && read(p.id)));
    const left = places.filter((p, i) => !went[i] && placeOf(p.id)).map((p) => nameAmong(p, places));
    if (asked && left.length > 0) useLive.setState({ news: left.length > 2 ? `${left.length} places couldn’t be read.` : `${left.join(" and ")} couldn’t be read.` });
    return left.length === 0;
  };

const both = async (...reads: Promise<boolean>[]): Promise<boolean> => (await Promise.all(reads)).every(Boolean);

/** Reads what waits on the person again. */
export const refreshNeeds = readingAgain((id) => readNeeds(id));

export const refreshSessions = readingAgain((id) => both(readSessions(id), readNeeds(id)), (place) => !isWorkspace(place));

/** Reads who the person can talk to again. */
export const refreshAgents = readingAgain((id) => (following.get(id)?.isWorkspace ? readAgents(id) : both(readFloor(id), readAgents(id))));

/** How long after the app is in front again a computer whose link stayed up
 *  is read: one made again has it read by then. */
const RETURNED_MS = 1_000;

const hearComputer = (computer: Computer): (() => void) => {
  const hub = hubOf(computer);
  let returned: ReturnType<typeof setTimeout> | undefined;
  const moved = () => {
    clearTimeout(returned);
    const floor = readFloor(computer.id);
    void floor.then((read) => {
      resumeChats(computer.id);
      const { fresh, desks } = useLive.getState();
      const news = read && fresh[computer.id]?.sessions ? dropWords(computer.id, desks[computer.id]) : null;
      if (news) useLive.setState({ news });
    });
    resumeTells(computer.id);
    void sendChoices(computer.id);
    if (useVoices.getState().unread[computer.id]) void readVoices(computer.id);
    void readNeeds(computer.id, floor);
    void readAgents(computer.id);
  };
  const stopEvents = deskAt(hub).events(
    (e) => {
      if (e.type === "line") heardLine(computer.id, e.message, e.removed);
      else patch(computer.id, ({ sessions }) => ({ sessions: apply(sessions ?? {}, e) }));
    },
    (sessions) => freshen(computer.id, { sessions }),
  );
  const link = new HubLink(
    hub,
    {
      hello: (features) => {
        freshen(computer.id, {
          conversations: features.has(HAS_CONVERSATIONS),
          files: features.has(TAKES_FILES),
          lineIds: features.has(HAS_LINE_IDS),
          questions: features.has(HAS_QUESTIONS),
          features,
        });
        void sendFiles(computer.id);
        hearVoices(computer.id, features.has(MAKES_VOICES));
        moved();
        threadsMoved(computer.id);
        if (features.has(HAS_APPEARANCE)) void readAppearance(computer.id);
      },
      changed: (what, at) => {
        if (what === "appearance") void readAppearance(computer.id);
        else if (what === "voices") void readVoices(computer.id);
        else if (what === "threads") threadsMoved(computer.id, at?.agentId);
        else moved();
      },
      delivered: moved,
      closed: () => undefined,
      unavailable: () => undefined,
    },
    async () => null,
  );
  const silent = setTimeout(() => {
    freshen(computer.id, { silent: true });
    resumeTells(computer.id);
  }, SAYS_MS);
  const timer = setInterval(moved, NEEDS_EVERY_MS);
  const stopReturns = onReturn(() => {
    clearTimeout(returned);
    returned = setTimeout(moved, RETURNED_MS);
  });
  return () => {
    clearInterval(timer);
    clearTimeout(silent);
    clearTimeout(returned);
    stopReturns();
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

/** Hears a workspace: who is there, what waits on the person, and what is said
 *  in the conversations that aren't open. */
const hearWorkspace = ({ id }: Workspace): (() => void) => {
  let again: ReturnType<typeof setTimeout> | undefined;
  const link = (): HubLink =>
    new HubLink(
      hubOf(placeOf(id)!),
      {
        hello: (features) => {
          following.get(id)!.keepsList = features.has(NEEDS_FEATURE);
          freshen(id, { features });
          threadsMoved(id);
          void readAgents(id);
          void readNeeds(id);
          resumeChats(id);
        },
        changed: (what, at) => {
          if (what === "floor" || what === "notices") void readNeeds(id);
          if (what === "threads") threadsMoved(id, at?.agentId);
        },
        delivered: ({ agentId, channel }) => {
          const key = keyOf(id, agentId);
          if (channel === DESK_DM && useChats.getState().chats[key]?.read) void readChat(key);
          if (threadParent(channel)) threadsMoved(id, agentId);
        },
        closed: () => undefined,
        unavailable: () => {
          again = setTimeout(renew, NO_LINK_MS);
          freshen(id, { features: new Set() });
          following.get(id)!.keepsList = false;
          void readNeeds(id);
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
  const timer = setInterval(() => {
    void readNeeds(id);
    void readAgents(id).then(() => readGivenUp(id));
  }, NEEDS_EVERY_MS);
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
  const entry: Followed = { isWorkspace, keepsList: null, stop: null, again: null, asked: 0 };
  following.set(id, entry);
  const kept = await restore<Desk>(id, "desk");
  if (following.get(id) !== entry) return;
  useLive.setState(({ desks, restored }) => ({
    desks: kept || isWorkspace ? { ...desks, [id]: { ...kept, ...desks[id], ...(isWorkspace ? { isWorkspace } : {}) } } : desks,
    restored: { ...restored, [id]: true },
  }));
  await Promise.all([restoreChat(id, kept), restoreTells(id), isWorkspace ? undefined : restoreVoices(id)]);
  resumeChats(id);
  resumeTells(id);
};

const rest = (id: string, entry: Followed): void => {
  if (!entry.stop) return;
  entry.stop();
  entry.stop = null;
  goSoon(id);
  useLive.setState(({ fresh }) => ({ fresh: without(fresh, (k) => k === id) }));
};

const forget = (id: string): void => {
  const entry = following.get(id);
  entry?.stop?.();
  if (entry?.again) clearTimeout(entry.again);
  following.delete(id);
  forgetSaves(id);
  forgetChats(id);
  forgetThreads(id);
  forgetTalks(id);
  forgetTells(id);
  forgetVoices(id);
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

/** Says that a voice the person chose, maybe long ago, isn't used after all,
 *  unless they are on the screen that says it. */
const tellRefusal = ({ computer, whose, why }: Refusal): void => {
  const workspaces = useWorkspaces.getState().all?.hubs ?? [];
  const at = whose?.place === OWN_AGENTS ? computer : workspaces.find((w) => placeAt(w.address) === whose?.place)?.id;
  const top = useNav.getState().over.at(-1);
  const isShown = whose ? top?.page === "sounds" && top.at === keyOf(at ?? "", whose.agent) : top?.page === "defaultVoice" && top.computer === computer;
  if (isShown) return;
  const name = whose && (agentOn(useLive.getState().desks[at ?? ""], whose.agent).name ?? "your agent");
  useLive.setState({ news: `${name ? `How ${name} sounds` : "The default voice"} wasn’t changed. ${why}` });
};

/** Follows the computers and workspaces as they come and go, until the
 *  returned function is called. */
export const followDesks = (): (() => void) => {
  void followingTalk();
  const now = () => {
    const { list } = useComputers.getState();
    follow(list && paired(list), useWorkspaces.getState().all?.hubs ?? null);
  };
  const refusals = useVoices.subscribe(({ refusal }, was) => refusal && refusal !== was.refusal && tellRefusal(refusal));
  const stops = [useComputers.subscribe(now), useWorkspaces.subscribe(now), refusals];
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

const CLOSED = "question_closed";

/** What a dialog's computer says of an answer it didn't give, while the
 *  dialog may still wait. */
const UNGIVEN: Readonly<Record<string, string>> = {
  question_still_open: "The question is still open in its terminal, so your answer wasn’t given. Send it again, or answer it there.",
  question_in_terminal: "Only its terminal takes an answer to this. Answer it on your computer.",
  session_not_running: "That session isn’t running any more, so your answer wasn’t given.",
};

/** No code: its computer never answered. */
const LOST = "lost";

/** The same, once the dialog is gone. */
const GONE: Readonly<Record<string, string>> = {
  [CLOSED]: "That question was closed in its terminal, so your answer wasn’t given.",
  question_still_open: "That question is over now, and your answer wasn’t given.",
  question_in_terminal: "That question is over now, and your answer wasn’t given.",
  session_not_running: UNGIVEN.session_not_running!,
  [LOST]: "The connection dropped, so it isn’t known whether your answer was given.",
};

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
  answered(id, at, { state: "sending", was: useLive.getState().desks[id] ?? {} });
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
    const ungiven = e instanceof HubError && UNGIVEN[e.code ?? ""];
    if (ungiven) {
      answered(id, at, { state: "failed", why: ungiven });
      return false;
    }
    if (e instanceof HubError && (e.status === 409 || e.status === 404)) {
      answered(id, at, null);
      useLive.setState({ news: e.code === CLOSED ? e.message : "That was already answered." });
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

/** Answers what a session asked on its line, the question `ask`: the first
 *  answer it gets is the one that counts. */
export const answerAsk = (id: string, key: string, ask: string, text: string): Promise<boolean> =>
  giving(id, key, (c) => deskAt(hubOf(c)).answerLine(ask, text));

/** The question that `need`'s session shows in its terminal, where its
 *  computer has it answered from here: null for none, and undefined until
 *  that is known. */
export const useDialogOf = (computer: string, need: Need | undefined): string | null | undefined =>
  useLive(({ desks, fresh }) => {
    const pending = need && desks[computer]?.sessions?.[need.who.id]?.pending;
    if (!pending || !asksInTerminal(need, pending)) return null;
    const isHere = fresh[computer]?.questions ?? undefined;
    return isHere === false ? null : isHere && pending.id;
  });

const dialogOf = (session: string, approval: string): string => `/api/desk/sessions/${encodeURIComponent(session)}/questions/${encodeURIComponent(approval)}`;

/** All that the dialog `approval` of `session` asks. */
export const readDialog = async (computer: Computer, session: string, approval: string): Promise<DialogQuestion[]> =>
  (await hubCall<{ questions: DialogQuestion[] }>(hubOf(computer), "GET", dialogOf(session, approval))).questions;

/** Answers all that the dialog `approval` of `session` asks, in its order:
 *  that one alone, so that it may be given again. Words that weren't given,
 *  or may not have been, outlast it: once it's gone they are left for its session. */
export const answerDialog = (id: string, key: string, session: string, approval: string, answers: readonly DialogAnswer[]): Promise<boolean> =>
  giving(id, key, async (c) => {
    const words = answers.map((a) => a.text);
    markWords(id, session, approval, words);
    try {
      await hubCall(hubOf(c), "POST", dialogOf(session, approval), { answers });
    } catch (e) {
      const code = unanswered(e) ? LOST : (e as HubError).code;
      const why = code && GONE[code];
      if (!why) throw e;
      if (code !== CLOSED && (!(await both(readSessions(id), readNeeds(id))) || isDialogAsked(useLive.getState().desks[id], session, approval))) {
        markWords(id, session, approval, words, why);
        throw e;
      }
      throw new HubError(409, leaveWords(id, session, words, why), CLOSED);
    }
  });

/** Leaves unanswered what a session asked on its line, or as its turn ended:
 *  what is dismissed there by the session alone is looked at first, as it may
 *  ask something newer. */
export const dismissAsk = (id: string, key: string, need: FloorNeed): Promise<boolean> =>
  giving(id, key, async (c) => {
    const to = repliesTo(need)!;
    const desk = deskAt(hubOf(c));
    if ("ask" in to) return desk.dismissLine(to.ask);
    if (!(await readFloor(id))) throw new HubError(503, "unavailable");
    if (!isStillAsked(useLive.getState().desks[id], askId(need))) throw new HubError(409, "already_answered");
    return desk.dismissAsked(to.session);
  });

export const heardNews = (): void => useLive.setState({ news: null });
