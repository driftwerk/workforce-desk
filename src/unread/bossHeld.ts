import { useChat } from "../chat/store";
import { agentKey } from "../chat/types";
import { needsYouHeld } from "../crew/cadence";
import { LOCAL, splitKey } from "../hub/machines";
import { hubOf } from "../hub/store";
import { readBossUpdates } from "../rooms/bossState";

// A session a boss runs tells you it needs you as that boss's update
// settings for you say: right away, or not at all (the hub counts it in
// the roundup). Sessions you run yourself, or drive, tell you as ever.

/** Whether the boss with the wheel of session `key` keeps its needing you
 *  from interrupting you, by its update settings for you as their hubs say
 *  now: not where no boss Desk knows has the wheel, nor where its hub has
 *  no such settings (a classic boss, an older hub). */
export const bossHeld = async (key: string): Promise<boolean> => {
  const { machine, id } = splitKey(key);
  const charge = (await hubOf(machine)?.charges().catch(() => null))?.find((c) => c.session === id && !c.releasedAt);
  if (!charge || charge.wheel !== "boss") return false;
  const { hubs, roster } = useChat.getState();
  const boss = roster.find((a) => a.id === charge.boss && hubs.some((h) => h.id === a.hubId && (h.local || (machine !== LOCAL && h.machine === machine))));
  const hub = boss && hubs.find((h) => h.id === boss.hubId);
  if (!boss || !hub) return false;
  const updates = await readBossUpdates(agentKey(boss), hub, boss.id);
  return !!updates && needsYouHeld(updates);
};
