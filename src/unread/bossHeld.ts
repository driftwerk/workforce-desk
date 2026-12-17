import { useChat } from "../chat/store";
import { splitKey as splitChatKey } from "../chat/thread";
import { agentKey, type HubAccount } from "../chat/types";
import { needsYouHeld } from "../crew/cadence";
import { talkKey } from "../groups/remoteBoss";
import { splitKey } from "../hub/machines";
import { hubOf } from "../hub/store";
import { readBossUpdates } from "../rooms/bossState";

// A session a boss runs tells you it needs you as that boss's update
// settings for you say: right away, or not at all (the hub counts it in
// the roundup). Sessions you run yourself, or drive, tell you as ever.

/** What a charge calls this computer's own hub, from a machine's engine
 *  (`home/<agent>`). */
const HOME = "home";

/** Where you talk with the boss a charge names, `boss` over `group`: this
 *  computer's own (`<agent>`, or `home/<agent>` from a machine) in its DM,
 *  or one a grant serves from another hub (`<hub>/<agent>`) in its group's
 *  conversation there; none where Desk doesn't know it. */
const conversationOf = async (boss: string, group: string | null): Promise<{ key: string; hub: HubAccount; agent: string } | null> => {
  const { hubs } = useChat.getState();
  const at = boss.indexOf("/");
  const [on, agent] = at < 0 ? [HOME, boss] : [boss.slice(0, at), boss.slice(at + 1)];
  const hub = hubs.find((h) => (on === HOME ? h.local : h.id === on));
  if (!hub) return null;
  const dm = agentKey({ hubId: hub.id, id: agent });
  if (on === HOME) return { key: dm, hub, agent };
  const key = group ? await talkKey(group, hubs).catch(() => null) : null;
  return key && splitChatKey(key).agent === dm ? { key, hub, agent } : null;
};

/** Whether the boss with the wheel of session `key` keeps its needing you
 *  from interrupting you, by its update settings for you as their hubs say
 *  now: not where no boss Desk knows has the wheel, nor where its hub has
 *  no such settings (a classic boss, an older hub). */
export const bossHeld = async (key: string): Promise<boolean> => {
  const { machine, id } = splitKey(key);
  const charge = (await hubOf(machine)?.charges().catch(() => null))?.find((c) => c.session === id && !c.releasedAt);
  if (!charge || charge.wheel !== "boss") return false;
  const talk = await conversationOf(charge.boss, charge.group);
  const updates = talk && (await readBossUpdates(talk.key, talk.hub, talk.agent));
  return !!updates && needsYouHeld(updates);
};
