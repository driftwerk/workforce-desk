import { create } from "zustand";
import { deskState } from "../restore/boot";
import { placeKey, type Place } from "./places";

// How much each place may interrupt you, kept per viewer as
// `notify.<place>`: everything, only what's for you (the default), or
// nothing. A thread follows its room; Activity and the update follow the app.
//
// An agent's Off is one switch with its settings' "Let X notify me", which
// its hub keeps for every computer (`muted`; ../notices/mutes.ts reads and
// sets it): what each hub last said is kept here too, so an agent is off
// from Desk's start, and while its hub can't be reached.

export type NotifyLevel = "all" | "mine" | "off";

export const NOTIFY_LEVELS: { id: NotifyLevel; label: string }[] = [
  { id: "all", label: "All answers" },
  { id: "mine", label: "Only things for me" },
  { id: "off", label: "Off" },
];

const LEVELS = "notify.";

/** Where the agents their hubs last said are muted are kept, by agent key. */
export const MUTED_KEY = `${LEVELS}muted`;

/** The DM of the agent keyed `key` (`hub/agent`). */
export const dmOf = (key: string): Place => {
  const at = key.indexOf("/");
  return { kind: "dm", hub: key.slice(0, at), agent: key.slice(at + 1) };
};

/** The key a place's level is kept under. */
export const prefKey = (place: Place): string => {
  if (place.kind === "thread") return `notify.room:${place.room}`;
  if (place.kind === "dm-thread") return `notify.${placeKey({ kind: "dm", hub: place.hub, agent: place.agent })}`;
  if (place.kind === "activity" || place.kind === "update") return "notify.app";
  return `notify.${placeKey(place)}`;
};

const isLevel = (v: unknown): v is NotifyLevel => v === "all" || v === "mine" || v === "off";

/** Levels set in this window, over what was kept. */
const usePrefs = create<Record<string, NotifyLevel | null>>(() => ({}));

/** The agents their hubs say are muted, by key, as last heard here; null
 *  until any was, or another window changed them. */
const useMuted = create<{ keys: readonly string[] | null }>(() => ({ keys: null }));

const mutedKeys = (): readonly string[] => {
  const heard = useMuted.getState().keys;
  if (heard) return heard;
  const kept = deskState.get(MUTED_KEY);
  return Array.isArray(kept) ? kept.filter((k): k is string => typeof k === "string") : [];
};

/** Whether the hub of the agent keyed `key` last said you muted it. */
export const mutedOnHub = (key: string): boolean => mutedKeys().includes(key);

/** The hub of the agent keyed `key` says whether you muted it. */
export const noteMuted = (key: string, muted: boolean): void => {
  const was = mutedKeys();
  if (was.includes(key) === muted) return;
  const keys = muted ? [...was, key] : was.filter((k) => k !== key);
  if (keys.length) deskState.set(MUTED_KEY, keys);
  else deskState.remove(MUTED_KEY);
  useMuted.setState({ keys });
};

/** Calls `f` each time any level, or any agent's mute, changes. */
export const onLevels = (f: () => void): (() => void) => {
  const stops = [usePrefs.subscribe(f), useMuted.subscribe(f)];
  return () => stops.forEach((stop) => stop());
};

/** Takes up what another window of Desk sets, until the answer is called. */
export const shareLevels = (): (() => void) =>
  deskState.subscribe(LEVELS, (key, value) => {
    if (key === MUTED_KEY) useMuted.setState({ keys: null });
    else if (usePrefs.getState()[key] !== (value ?? null)) usePrefs.setState({ [key]: isLevel(value) ? value : null });
  });

/** A place's level; absent is "mine". An agent muted on its hub is off. */
export const levelOf = (place: Place): NotifyLevel => {
  if ((place.kind === "dm" || place.kind === "dm-thread") && mutedOnHub(`${place.hub}/${place.agent}`)) return "off";
  return ownLevelOf(place);
};

/** A place's level as set on this computer alone, whatever its hub says. */
export const ownLevelOf = (place: Place): NotifyLevel => {
  const key = prefKey(place);
  const set = usePrefs.getState()[key];
  if (set !== undefined) return set ?? "mine";
  const kept = deskState.get(key);
  return isLevel(kept) ? kept : "mine";
};

export const setLevel = (place: Place, level: NotifyLevel): void => {
  const key = prefKey(place);
  if (level === "mine") deskState.remove(key);
  else deskState.set(key, level);
  usePrefs.setState({ [key]: level });
};

/** A room's level goes with it. */
export const forgetRoomLevel = (room: string): void => {
  const key = `notify.room:${room}`;
  deskState.remove(key);
  usePrefs.setState({ [key]: null });
};

/** For a test: forget what was set in this window. */
export const resetLevels = (): void => {
  usePrefs.setState({}, true);
  useMuted.setState({ keys: null });
};

/** `levelOf(place)`, kept current. */
export const useLevel = (place: Place): NotifyLevel => {
  usePrefs((s) => s[prefKey(place)]);
  useMuted((s) => s.keys);
  return levelOf(place);
};
