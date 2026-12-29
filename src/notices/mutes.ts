import { useChat } from "../chat/store";
import { agentKey, type HubAccount } from "../chat/types";
import { useDesk } from "../hub/store";
import { dmOf, levelOf, noteMuted, ownLevelOf, setLevel, type NotifyLevel } from "../unread/prefs";
import { NOTICES_FEATURE, noticesOf, type NoticePrefs } from "./api";

// An agent's mute, which its hub keeps for every computer of yours ("Let X
// notify me" in its settings), and the sidebar's Notifications choice for
// it are one switch: this reads the mute, says it to ../unread/prefs.ts,
// which all that pops up asks, and sets it from the sidebar.

/** How long after a hub says your notifications moved its agents' mutes are
 *  read again: many may move together, and each agent's is its own read. */
export const MUTES_SETTLE_MS = 1_000;

/** The longest what an agent sent waits to hear whether it is muted; after
 *  that what its hub last said stands. */
export const MUTE_WAIT_MS = 3_000;

const hubOf = (hubId: string): HubAccount | undefined => useChat.getState().hubs.find((h) => h.id === hubId);

const keepsMutes = (hubId: string): boolean => !!useChat.getState().hubFeatures[hubId]?.has(NOTICES_FEATURE);

/** The agents whose mute is as their hub says now, by key. */
const fresh = new Set<string>();

/** The reads under way, by agent key. */
const reading = new Map<string, Promise<void>>();

/** How often each agent's mute was set from this window: a read asked for
 *  before one says nothing of it. */
const set = new Map<string, number>();

/** You muted the agent keyed `key`, or let it notify you again, here. */
export const muteSet = (key: string, muted: boolean): void => {
  set.set(key, (set.get(key) ?? 0) + 1);
  noteMuted(key, muted);
};

const timers = new Map<string, ReturnType<typeof setTimeout>>();

/** Reads whether you muted `agentId` on `hub`: one that can't be read
 *  leaves what the hub last said, to be asked again. */
const readMute = (hub: HubAccount, agentId: string): Promise<void> => {
  const key = agentKey({ hubId: hub.id, id: agentId });
  const under = reading.get(key);
  if (under) return under;
  fresh.add(key);
  const before = set.get(key);
  const read = noticesOf(hub)
    .prefs(agentId)
    .then(
      (prefs) => void (set.get(key) === before && noteMuted(key, prefs.muted)),
      (e: unknown) => {
        fresh.delete(key);
        console.warn(`couldn’t read whether you muted ${agentId} on ${hub.label}:`, e);
      },
    )
    .then(() => void reading.delete(key));
  reading.set(key, read);
  return read;
};

const readAll = (hubId: string): void => {
  const hub = hubOf(hubId);
  if (!hub || !keepsMutes(hubId) || useDesk.getState().detached) return;
  for (const a of useChat.getState().roster) if (a.hubId === hubId && !fresh.has(agentKey(a))) void readMute(hub, a.id);
};

/** Hub `hubId`'s link opened, or it says your notifications moved, as they
 *  do when you mute an agent on another computer: what it last said of its
 *  agents is asked again. */
export const mutesMoved = (hubId: string): void => {
  for (const key of fresh) if (key.startsWith(`${hubId}/`)) fresh.delete(key);
  readAllSoon(hubId);
};

const readAllSoon = (hubId: string): void => {
  if (timers.has(hubId)) return;
  timers.set(
    hubId,
    setTimeout(() => {
      timers.delete(hubId);
      readAll(hubId);
    }, MUTES_SETTLE_MS),
  );
};

/** Reads the mutes of agents as they come on your roster, until the answer
 *  is called. */
export const followMutes = (): (() => void) => {
  const stop = useChat.subscribe((s, was) => {
    if (s.roster === was.roster && s.hubFeatures === was.hubFeatures) return;
    for (const hub of s.hubs) if (keepsMutes(hub.id) && s.roster.some((a) => a.hubId === hub.id && !fresh.has(agentKey(a)))) readAllSoon(hub.id);
  });
  return () => {
    stop();
    timers.forEach(clearTimeout);
    timers.clear();
  };
};

/** Settles once Desk knows whether agent `agentId` of hub `hubId` is muted,
 *  as its hub says now; null when it does already, or its hub keeps no
 *  mutes. */
const muteKnown = (hubId: string, agentId: string): Promise<void> | null => {
  const key = agentKey({ hubId, id: agentId });
  const hub = hubOf(hubId);
  if (!hub || !keepsMutes(hubId) || (fresh.has(key) && !reading.has(key))) return null;
  return Promise.race([readMute(hub, agentId), new Promise<void>((r) => setTimeout(r, MUTE_WAIT_MS))]);
};

/** Does `f` once Desk knows whether agent `agentId` of hub `hubId` is
 *  muted: at once when it does already. */
export const onceMuteKnown = (hubId: string, agentId: string, f: () => void): void => {
  const known = muteKnown(hubId, agentId);
  if (known) void known.then(f);
  else f();
};

/** Settles once Desk knows whether each of `agents` is muted. */
export const mutesKnown = (agents: readonly { hubId: string; agentId: string }[]): Promise<unknown> =>
  Promise.all(agents.map(({ hubId, agentId }) => muteKnown(hubId, agentId)));

/** Whether nothing of the agent keyed `key` may pop up or sound: muted on
 *  its hub, or set to Off on this computer. */
export const agentOff = (key: string): boolean => levelOf(dmOf(key)) === "off";

/** Your choices for each agent's mute on their way, one at a time. */
const writes = new Map<string, Promise<unknown>>();

/** Says to `hub` whether you mute `agentId`, leaving the rest of how you
 *  want its notifications as it stands there. */
const sayMuted = async (hub: HubAccount, agentId: string, muted: boolean): Promise<void> => {
  const api = noticesOf(hub);
  const prefs: NoticePrefs = await api.prefs(agentId);
  const kept = prefs.muted === muted ? prefs : await api.setPrefs(agentId, { ...prefs, muted });
  muteSet(agentKey({ hubId: hub.id, id: agentId }), kept.muted);
};

/** Sets how much agent `agentId` of hub `hubId` may interrupt you, from the
 *  sidebar. Off is its settings' switch too: it holds here at once, and on
 *  your other computers once its hub has it. A hub that couldn't be told
 *  leaves it off here alone. */
export async function setAgentLevel(hubId: string, agentId: string, level: NotifyLevel): Promise<void> {
  const key = agentKey({ hubId, id: agentId });
  const place = dmOf(key);
  const was = ownLevelOf(place);
  setLevel(place, level);
  const hub = hubOf(hubId);
  if (!hub || !keepsMutes(hubId)) return;
  const write = (writes.get(key) ?? Promise.resolve()).then(async () => {
    await sayMuted(hub, agentId, level === "off");
    // The hub has it: what this computer had chosen is kept for when it is on again.
    if (level === "off" && was !== "off" && ownLevelOf(place) === "off") setLevel(place, was);
  });
  writes.set(key, write.catch(() => undefined));
  await write.catch((e: unknown) => useDesk.getState().fail(e, { what: level === "off" ? "turning an agent’s notifications off on its hub" : "turning an agent’s notifications on" }));
}

/** The settings' switch for the agent keyed `key` was turned on: an Off set
 *  on this computer alone goes too. */
export const turnedOn = (key: string): void => {
  if (ownLevelOf(dmOf(key)) === "off") setLevel(dmOf(key), "mine");
};

/** For a test: forget what was read. */
export const resetMutes = (): void => {
  fresh.clear();
  reading.clear();
  writes.clear();
  set.clear();
  timers.forEach(clearTimeout);
  timers.clear();
};
