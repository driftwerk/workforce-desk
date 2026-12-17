// Reading a group's boss on another hub and stopping it, for its Boss sheet
// and the boss's own settings alike. Apart from `./remoteBoss`, which the
// grant store's own imports reach.

import { useGrantBosses } from "../crew/grantBoss";
import { remoteBosses, type BossDone, type RemoteBoss } from "./remoteBoss";

/** `group`'s boss on another hub, read now and told to its sessions'
 *  menus; null when it has none or it couldn't be read. */
export const readBoss = (group: string): Promise<RemoteBoss | null> =>
  remoteBosses.status(group).then(
    (s) => {
      useGrantBosses.getState().heard(group, s);
      return s;
    },
    () => null,
  );

/** Stops `group`'s boss on another hub: its links and grants end on every
 *  engine and the group goes back to the main boss. What it did, and the
 *  boss as read after it. */
export const stopBoss = async (group: string): Promise<{ done: BossDone; status: RemoteBoss | null }> => {
  const done = await remoteBosses.unlink(group);
  return { done, status: await readBoss(group) };
};
