import { useEffect } from "react";
import { fromHub, textOf, type HubMessage } from "../chat/history";
import { isWorkingNote } from "../chat/notes";
import { heardLive, ringsAloud } from "../alarms/store";
import { useChat } from "../chat/store";
import { BOSS_CHANNEL, splitKey, threadKey } from "../chat/thread";
import { agentKey, DESK_DM, FEATURES, hubShown, sender, threadParent, type Agent, type HubAccount } from "../chat/types";
import { floorHeard, floorUnheard, ask as readFloor } from "../floor/store";
import { deskState } from "../restore/boot";
import { NOTICES_FEATURE } from "../notices/api";
import { agentOff, followMutes, mutesKnown } from "../notices/mutes";
import { followSessionMutes } from "../session/muted";
import { noticesMoved } from "../notices/sync";
import { NEEDS_FEATURE } from "../needs/api";
import { needsMoved } from "../needs/store";
import { CALENDARS_FEATURE } from "../calendars/api";
import { calendarsMoved } from "../calendars/store";
import { LIBRARY_FEATURE } from "../library/api";
import { feedsBack, feedsGone, feedsUnreachable, readMoved, readWatched } from "../library/feeds";
import { readShownOn, shownGone } from "../library/shown";
import { libraryGone, readLibrary } from "../library/store";
import { dashboardsMoved } from "../dashboards/store";
import { TALKS_FEATURE } from "../talks/api";
import { keysMoved } from "../talks/keys";
import { talksMoved } from "../talks/store";
import { drainer } from "../rooms/engine";
import { themeUnwanted, themeWanted } from "../theme/handOver";
import { DELIVERY_LABEL, notifyPlace, QUIET, type Notice } from "../unread/notices";
import { firstLine } from "../ui/plain";
import { cachedDms, dmsFrom, hubBack, refreshDms } from "../unread/summary";
import { announceElsewhere, bossTold, quickTold, readAloud, readUpdate } from "../voice/useVoice";
import { DRAIN_PREFIX, sourceKey } from "./drain";
import type { HubRef } from "../hub/net";
import type { MessageAt } from "../unread/places";
import { useDesk } from "../hub/store";
import { HubLink, type Changed, type ChangedIn, type Delivered } from "./link";
import { probeLink } from "./probe";
import { activeConversations } from "./surface";
import { draftsMoved } from "../rooms/SlackDraft";
import { threadsMoved } from "../threads/store";

// Desk's links to its hubs: one per paired hub, from the main window only.
// On every `hello` (a link opened, or opened again) each conversation that
// changed since Desk last looked is drained, and the floor read; on every
// delivery, its own conversation is, and you're told of it as its kind
// deserves; on every floor or usage signal, the hub's floor is read; on
// every Library signal, its Library and the feeds on screen are.

/** How far before Desk last looked it looks again: the hub's clock and
 *  this computer's need not agree. */
export const SINCE_MARGIN_MS = 5 * 60_000;

const seenKey = (hubId: string) => `${DRAIN_PREFIX}${hubId}.seen`;

/** The `since` to drain a hub from, as Desk last looked at it. */
export const sinceOf = (seen: unknown): string | null => {
  const at = typeof seen === "string" ? Date.parse(seen) : NaN;
  return Number.isNaN(at) ? null : new Date(at - SINCE_MARGIN_MS).toISOString();
};

/** How long a catch-up that left something undrained waits to try again,
 *  at first; each try after waits twice as long, up to `CATCH_UP_MAX_MS`. */
export const CATCH_UP_RETRY_MS = 30_000;
const CATCH_UP_MAX_MS = 10 * 60_000;

/** Catch-ups waiting to try again, by hub. */
const retries = new Map<string, ReturnType<typeof setTimeout>>();

const stopRetrying = (hubId: string) => {
  clearTimeout(retries.get(hubId));
  retries.delete(hubId);
};

/** How long after its notices move a hub's Needs you list is read again:
 *  however many move in that while, as when many are set aside at once, it
 *  is read once. */
const NEEDS_SETTLE_MS = 400;

/** Needs you reads waiting for a hub's notices to settle, by hub. */
const needsAfter = new Map<string, ReturnType<typeof setTimeout>>();

const needsSettled = (hub: HubAccount) => {
  if (needsAfter.has(hub.id)) return;
  needsAfter.set(
    hub.id,
    setTimeout(() => {
      needsAfter.delete(hub.id);
      void needsMoved(hub);
    }, NEEDS_SETTLE_MS),
  );
};

const needsUnsettled = (hubId: string) => {
  clearTimeout(needsAfter.get(hubId));
  needsAfter.delete(hubId);
};

/** Drains whatever changed on `hub` since Desk last looked; tried again
 *  later, for as long as its link stays, until all of it is placed. */
async function catchUp(hub: HubAccount, link: HubLink, wait = CATCH_UP_RETRY_MS) {
  stopRetrying(hub.id);
  const started = new Date().toISOString();
  let done = false;
  try {
    const active = await activeConversations(hub, sinceOf(deskState.get(seenKey(hub.id))));
    if (active) dmsFrom(hub, active);
    const drained = await Promise.allSettled((active ?? []).map((c) => drainer.drain(hub, c.agent_id, c.channel)));
    done = drained.every((d) => d.status === "fulfilled" && d.value);
  } catch (e) {
    console.warn(`couldn't catch up with ${hub.label}:`, e);
  }
  if (links.get(hub.id) !== link) return;
  if (done) deskState.set(seenKey(hub.id), started);
  else retries.set(hub.id, setTimeout(() => void catchUp(hub, link, Math.min(CATCH_UP_MAX_MS, wait * 2)), wait));
}

/** The key of the group's boss conversation of agent `agent` over `scope`
 *  this Desk has read, if it has. */
const bossConversation = (agent: string, scope: string): string | undefined => {
  const { histories, conversations } = useChat.getState();
  return [...Object.keys(histories), ...Object.keys(conversations)].find((key) => {
    const at = splitKey(key);
    return at.agent === agent && at.boss?.scope === scope && at.parent === undefined;
  });
};

/** Where in `hub`'s conversation it was delivered to message `d` is, for
 *  its Open: none in a group's boss conversation this Desk hasn't read. */
const messageAt = (hub: HubRef, d: Delivered): MessageAt | null => {
  const thread = threadParent(d.channel);
  if (d.channel === DESK_DM || thread) return { id: d.messageId, ...(thread ? { thread } : {}) };
  const conversation = d.channel.startsWith(BOSS_CHANNEL) ? bossConversation(agentKey({ hubId: hub.id, id: d.agentId }), d.channel.slice(BOSS_CHANNEL.length)) : undefined;
  return conversation ? { id: d.messageId, conversation } : null;
};

/** What you're told of `d`, delivered into your DM with `name` on `hub`
 *  and kept there as `said`: a boss's own words to you are a message, as
 *  any is, and what your update settings say notifies is for you. */
export function dmNotice(hub: HubRef, d: Delivered, said: HubMessage | undefined, name: string): Notice {
  const told = !!said?.mark?.told;
  const notify = said?.mark?.notify;
  const message = messageAt(hub, d);
  return {
    place: { kind: "dm", hub: hub.id, agent: d.agentId },
    urgency: d.kind === "notice" && !notify ? "new" : "forYou",
    quiet: !(notify ?? told) && QUIET.has(d.kind),
    id: `dm:${hub.id}/${d.agentId}/${d.messageId}`,
    from: name,
    ...(message ? { message } : {}),
    title: `${name} · ${(!told && DELIVERY_LABEL[d.kind]) || "Message"}`,
    body: firstLine(said ? textOf(said) : ""),
  };
}

/** What you're told of `d`, delivered into one of your conversations with
 *  `name` on `hub` and kept there as `said`: in your DM, all of it as its
 *  kind deserves but a boss's reaction, which shows on your message; in a
 *  thread of it or a group's boss conversation, only the boss's own words
 *  to you and the cards it puts before you, as in its DM. Nothing your
 *  update settings say not to notify of, nor a boss's working note. A
 *  room's is told of once it's kept in the room. */
export function deliveryNotice(hub: HubRef, d: Delivered, said: HubMessage | undefined, name: string): Notice | null {
  const notify = said?.mark?.notify;
  if (notify === false || (said && isWorkingNote(fromHub(said)))) return null;
  const forYou = notify ?? (!!said?.mark?.told || !!said?.desk?.suggestions?.length);
  const told =
    (d.channel === DESK_DM && !said?.mark?.reacts_to) || ((d.channel.startsWith(BOSS_CHANNEL) || !!threadParent(d.channel)) && forYou);
  return told ? dmNotice(hub, d, said, name) : null;
}

/** Reads `said`, delivered as `d` by `agent` on `hub`, aloud: a boss's own
 *  words to you in its DM, or a thread of it, as its answer to what you
 *  said to it aloud there, and a quick reply as said ahead of it; announced, while you talk with the boss in
 *  another of its conversations; else what the hub says is to be heard,
 *  else as an update, when you hear `agent`'s. A boss's working note is
 *  never read. */
export function readDelivered(hub: HubRef, agent: Agent, d: Delivered, said: HubMessage | undefined) {
  const text = said ? textOf(said) : "";
  if (!said || !text || isWorkingNote(fromHub(said))) return;
  const parent = threadParent(d.channel);
  const key = d.channel === DESK_DM ? agentKey(agent) : parent ? threadKey(agentKey(agent), parent) : null;
  if (key && said.mark?.told && bossTold(key, d.messageId, text)) return;
  if (key && d.kind === "quick_reply" && quickTold(key, d.messageId, text)) return;
  // Off, it answers what you say to it aloud, and says nothing else.
  if (agentOff(agentKey(agent))) return;
  // What a session asked while you had it muted is there to read once the
  // mute is over, and isn't said.
  if (said.mark?.said === "muted") return;
  if (key && announceElsewhere(agent, key, d.kind, said, text)) return;
  if (d.spoken) readAloud(agent, text);
  else readUpdate(hub, agent, d.kind, said, text);
}

/** A message was delivered into one of your conversations on `hub`. */
async function arrived(hub: HubAccount, d: Delivered) {
  heardLive(sourceKey(hub.id, d.agentId, d.messageId));
  await drainer.drain(hub, d.agentId, d.channel).catch(() => false);
  const said = drainer.said(hub.id, d.agentId, d.messageId);
  const { roster, hubs } = useChat.getState();
  const agent = roster.find((a) => a.hubId === hub.id && a.id === d.agentId);
  if (d.channel === DESK_DM) void refreshDms(hub);
  threadsMoved(hub.id, d.agentId);
  const parent = threadParent(d.channel);
  if (parent && agent) threadAnswered(agentKey(agent), parent);
  const key = sourceKey(hub.id, d.agentId, d.messageId);
  const notice = deliveryNotice(hub, d, said, sender(agent?.name ?? d.agentId, hubShown(hubs, hub.id)));
  // What you asked aloud is answered at once, by what its hub last said.
  if (!d.spoken) await mutesKnown([{ hubId: hub.id, agentId: d.agentId }]);
  // What rings, or notifies, on its own has its pop-up from `alarmsFrom`.
  if (notice && !said?.mark?.alarm && !said?.mark?.notification && d.kind !== "notification") notifyPlace(notice);
  if (d.kind === "notification" || ringsAloud(key)) return;
  if (agent) readDelivered(hub, agent, d, said);
}

/** `d` handled as it `arrived`; what went wrong in it is logged and shown
 *  as Desk's problems are, never left unhandled. */
export const handled = (hub: HubAccount, d: Delivered): Promise<void> =>
  arrived(hub, d).catch((e: unknown) => {
    console.warn(`couldn't take in what ${d.agentId} sent on ${hub.label}:`, e);
    useDesk.getState().fail(e, { what: "taking in a new message" });
  });

/** A thread of DM `base` on `parent` was posted in with no turn of its own
 *  running there (a boss's answer): its count, and its replies when read,
 *  are read again. */
function threadAnswered(base: string, parent: string) {
  const chat = useChat.getState();
  void chat.loadThreads(base);
  const key = threadKey(base, parent);
  if (chat.histories[key]) void chat.refreshHistory(key);
}

/** The conversations on `hub` whose work channels Desk keeps, of agent
 *  `agentId` alone when given: a boss's DM and its groups' conversations. */
const keptChannels = (hub: HubAccount, agentId?: string): string[] =>
  Object.keys(useChat.getState().channels).filter((key) =>
    agentId === undefined ? key.startsWith(`${hub.id}/`) : splitKey(key).agent === agentKey({ hubId: hub.id, id: agentId }),
  );

/** Every boss's work channels on `hub` that Desk keeps, read again: what
 *  the link didn't hear while it was down. */
const channelsAgain = (hub: HubAccount) => {
  for (const key of keptChannels(hub)) void useChat.getState().loadChannels(key);
};

/** `hub` says `what` changed, in the conversation `at` when it names one:
 *  a thread read elsewhere reads its boss's channels again, and a channel
 *  turning on its own reads them and that thread too. What the floor, plans,
 *  pipelines or calendars show also reads again the built-in feeds that
 *  show it. */
function changedOn(hub: HubAccount, what: Changed, at: ChangedIn | null) {
  const parent = at ? threadParent(at.channel) : undefined;
  if (what === "threads") threadsMoved(hub.id, at?.agentId);
  else if (what === "reads") {
    if (!at || !parent) return void refreshDms(hub);
    threadsMoved(hub.id, at.agentId);
    for (const key of keptChannels(hub, at.agentId)) void useChat.getState().loadChannels(key);
  } else if (what === "channels") {
    if (!at) return;
    threadsMoved(hub.id, at.agentId);
    const chat = useChat.getState();
    const agent = chat.roster.find((a) => a.hubId === hub.id && a.id === at.agentId);
    const dm = agent && agentKey(agent);
    if (dm && parent) threadAnswered(dm, parent);
    for (const key of keptChannels(hub, at.agentId)) {
      if (parent && key === dm) continue;
      void chat.loadChannels(key);
      if (parent && chat.histories[threadKey(key, parent)]) void chat.refreshHistory(threadKey(key, parent));
    }
  } else if (what === "notices") {
    noticesMoved(hub);
    needsSettled(hub);
  } else if (what === "calendars") {
    void calendarsMoved(hub);
    void readMoved(hub.id, what);
  } else if (what === "talks") void talksMoved(hub);
  else if (what === "drafts") draftsMoved(hub.id);
  else if (what === "library") {
    void readLibrary(hub);
    void readWatched(hub.id);
    void dashboardsMoved(hub);
    void readShownOn(hub.id);
  } else if (what !== "appearance") {
    if (what !== "pipelines") readFloor([hub.id]);
    void readMoved(hub.id, what);
  }
}

const links = new Map<string, HubLink>();
/** Hubs without a link for Desk, by the token they had, until they're
 *  paired again. */
const unlinked = new Map<string, string>();

const unfollow = (id: string) => {
  links.get(id)?.close();
  links.delete(id);
  stopRetrying(id);
  needsUnsettled(id);
  libraryGone(id);
  feedsGone(id);
  shownGone(id);
};

/** Keeps a link open to each of `hubs`, and none to any other. */
export function followHubs(hubs: readonly HubAccount[]) {
  for (const [id, link] of links) {
    const now = hubs.find((h) => h.id === id);
    if (now && now.revision === link.hub.revision && now.url === link.hub.url) continue;
    unfollow(id);
    if (link.hub.local) themeUnwanted();
    floorUnheard(id);
  }
  for (const hub of hubs) {
    if (links.has(hub.id) || unlinked.get(hub.id) === hub.revision) continue;
    unlinked.delete(hub.id);
    cachedDms(hub);
    const link: HubLink = new HubLink(
      hub,
      {
        hello: (features) => {
          floorHeard(hub.id, features);
          useChat.getState().learnFeatures(hub.id, features);
          void hubBack(hub);
          void catchUp(hub, link);
          if (features.has(NOTICES_FEATURE)) noticesMoved(hub);
          if (features.has(NEEDS_FEATURE)) void needsMoved(hub);
          if (features.has(CALENDARS_FEATURE)) void calendarsMoved(hub);
          if (features.has(TALKS_FEATURE)) void talksMoved(hub);
          void keysMoved(hub);
          if (features.has(FEATURES.channelsPushed)) channelsAgain(hub);
          threadsMoved(hub.id);
          if (hub.local && features.has(FEATURES.appearance)) themeWanted(hub);
          if (features.has(LIBRARY_FEATURE)) {
            void readLibrary(hub);
            void feedsBack(hub.id);
            void dashboardsMoved(hub);
            void readShownOn(hub.id);
          }
        },
        delivered: (d) => void handled(hub, d),
        changed: (what, at) => changedOn(hub, what, at),
        closed: () => {
          stopRetrying(hub.id);
          if (hub.local) themeUnwanted();
          floorUnheard(hub.id);
          feedsUnreachable(hub.id);
        },
        unavailable: () => {
          unfollow(hub.id);
          unlinked.set(hub.id, hub.revision);
        },
      },
      probeLink,
    );
    links.set(hub.id, link);
  }
}

/** The main window's links to its hubs. */
export function useHubLinks() {
  const hubs = useChat((s) => s.hubs);
  useEffect(() => followHubs(hubs), [hubs]);
  useEffect(() => () => followHubs([]), []);
  useEffect(() => followMutes(), []);
  useEffect(() => followSessionMutes(), []);
}
