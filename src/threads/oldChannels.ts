import { useEffect } from "react";
import { create } from "zustand";
import { fetchChannels, type WorkChannel } from "../chat/channels";
import { useChat } from "../chat/store";
import { splitKey } from "../chat/thread";
import { agentKey, FEATURES } from "../chat/types";
import { BOSS_STATE_EVERY_MS, followMoves, keepRead } from "../rooms/bossState";
import { isWorkChannel, leftOf, workChannelOn } from "./channels";

// A boss's old work channels, kept read while Desk lists them as threads:
// the open and done ones as its children are read, again on a timer since
// a turn ending or a question waiting isn't always pushed, and the archived
// ones once, as its hub lists those only when asked.

/** How often a boss's channels are read again on a hub whose link says
 *  when one turns on its own. */
const CHANNELS_PUSHED_EVERY_MS = 60_000;

/** Each boss's archived work channels, by its DM's key, read once. */
export const useArchivedChannels = create<Record<string, readonly WorkChannel[]>>(() => ({}));

/** Whether a hub offering `features` on a boss's DM still runs work
 *  channels, so lists the archived ones when asked: one whose threads are
 *  helpers retired them. */
export const listsArchived = (features: ReadonlySet<string>): boolean => !features.has(FEATURES.threadsAreHelpers);

/** Whether each DM's archived channels were last asked for, by its key. */
const begun = new Map<string, boolean>();

/** How many reads of each DM's archived channels have begun: only the
 *  latest one's answer is kept. */
const reads = new Map<string, number>();

/** Reads DM `key`'s boss's archived work channels, once unless `again`,
 *  once its link says its hub still runs channels; those read go once it
 *  says it doesn't. */
const readArchived = async (key: string, again = false): Promise<void> => {
  const { roster, hubs } = useChat.getState();
  const agent = roster.find((a) => agentKey(a) === key);
  const hub = agent && hubs.find((h) => h.id === agent.hubId);
  const features = useChat.getState().conversations[key]?.features;
  if (!agent || !hub || !features) return;
  const lists = listsArchived(features);
  if (begun.get(key) === lists && !again) return;
  begun.set(key, lists);
  const read = (reads.get(key) ?? 0) + 1;
  reads.set(key, read);
  if (!lists) return void useArchivedChannels.setState({ [key]: [] });
  const all = await fetchChannels(hub, agent.id, { archived: true }).catch(() => null);
  if (reads.get(key) !== read) return;
  if (!all) return void begun.delete(key);
  useArchivedChannels.setState({ [key]: all.filter((c) => isWorkChannel(c) && c.state === "archived") });
};

/** DM `key`'s boss's work channels Desk has read: its children, then its
 *  archived ones. */
export const knownChannels = (key: string): readonly WorkChannel[] => [...(useChat.getState().channels[key] ?? []), ...(useArchivedChannels.getState()[key] ?? [])];

/** DM `key`'s boss's old work channel on `anchor`, archived or not. */
export const useChannelOn = (key: string, anchor: string): WorkChannel | undefined => {
  const listed = useChat((s) => workChannelOn(s.channels[key] ?? [], anchor));
  const archived = useArchivedChannels((s) => workChannelOn(s[key] ?? [], anchor));
  return listed ?? archived;
};

/** Forgets what was read, for a test. */
export const forgetArchived = (): void => {
  begun.clear();
  reads.clear();
  useArchivedChannels.setState({}, true);
};

/** The DMs whose boss's channels Desk keeps, as one string. */
const keptKeys = (s: ReturnType<typeof useChat.getState>): string =>
  Object.keys(s.channels)
    .filter((key) => splitKey(key).parent === undefined)
    .sort()
    .join("\n");

/** Keeps every boss's work channels Desk has read: again as its state
 *  moves and on a timer, its archived ones once, and again when its hub
 *  says otherwise of running channels or one leaves its children, as it
 *  does once archived. */
export function useKeptChannels(): void {
  const keys = useChat(keptKeys);
  const pushed = useChat((s) => Object.keys(s.hubFeatures).filter((h) => s.hubFeatures[h]?.has(FEATURES.channelsPushed)).sort().join(" "));
  useEffect(() => {
    const on = pushed.split(" ").filter(Boolean);
    const stops = keys
      .split("\n")
      .filter(Boolean)
      .map((key) => {
        void readArchived(key);
        const every = on.some((h) => key.startsWith(`${h}/`)) ? CHANNELS_PUSHED_EVERY_MS : BOSS_STATE_EVERY_MS;
        return keepRead(`channels:${key}:${every}`, () => void useChat.getState().loadChannels(key), followMoves(key), every);
      });
    return () => stops.forEach((stop) => stop());
  }, [keys, pushed]);
  useEffect(
    () =>
      useChat.subscribe((s, was) => {
        if (s.conversations !== was.conversations)
          for (const key of Object.keys(s.channels)) if (s.conversations[key]?.features !== was.conversations[key]?.features) void readArchived(key);
        if (s.channels === was.channels) return;
        for (const key of Object.keys(was.channels)) if (s.channels[key] && leftOf(was.channels[key]!, s.channels[key]!)) void readArchived(key, true);
      }),
    [],
  );
}
