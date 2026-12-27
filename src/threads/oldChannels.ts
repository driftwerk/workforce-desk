import { useEffect } from "react";
import { create } from "zustand";
import { fetchChannels, type WorkChannel } from "../chat/channels";
import { useChat } from "../chat/store";
import { splitKey } from "../chat/thread";
import { agentKey, FEATURES } from "../chat/types";
import { BOSS_STATE_EVERY_MS, followMoves, keepRead } from "../rooms/bossState";
import { isWorkChannel } from "./channels";

// A boss's old work channels, kept read while Desk lists them as threads:
// the open and done ones as its children are read, again on a timer since
// a turn ending or a question waiting isn't always pushed, and the archived
// ones once, as its hub lists those only when asked.

/** How often a boss's channels are read again on a hub whose link says
 *  when one turns on its own. */
export const CHANNELS_PUSHED_EVERY_MS = 60_000;

/** Each boss's archived work channels, by its DM's key, read once. */
export const useArchivedChannels = create<Record<string, readonly WorkChannel[]>>(() => ({}));

const begun = new Set<string>();

/** Reads DM `key`'s boss's archived work channels, once; on a hub whose
 *  threads are helpers its children are read with them already. */
export const readArchived = async (key: string): Promise<void> => {
  const { roster, hubs, conversations } = useChat.getState();
  const agent = roster.find((a) => agentKey(a) === key);
  const hub = agent && hubs.find((h) => h.id === agent.hubId);
  if (!agent || !hub || begun.has(key) || conversations[key]?.features?.has(FEATURES.threadsAreHelpers)) return;
  begun.add(key);
  const all = await fetchChannels(hub, agent.id, { archived: true }).catch(() => (begun.delete(key), null));
  const archived = (all ?? []).filter((c) => isWorkChannel(c) && c.state === "archived");
  if (archived.length) useArchivedChannels.setState({ [key]: archived });
};

/** Forgets what was read, for a test. */
export const forgetArchived = (): void => {
  begun.clear();
  useArchivedChannels.setState({}, true);
};

/** The DMs whose boss's channels Desk keeps, as one string. */
const keptKeys = (s: ReturnType<typeof useChat.getState>): string =>
  Object.keys(s.channels)
    .filter((key) => splitKey(key).parent === undefined)
    .sort()
    .join("\n");

/** Keeps every boss's work channels Desk has read: again as its state
 *  moves and on a timer, its archived ones once. */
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
}
