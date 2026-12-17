// Reading a group's boss on another hub and stopping it, for its Boss sheet
// and the boss's own settings alike. Apart from `./remoteBoss`, which the
// grant store's own imports reach.

import { useGrantBosses } from "../crew/grantBoss";
import { remoteBosses, type BossDone, type RemoteBoss } from "./remoteBoss";

const heard = (group: string, s: RemoteBoss | null): RemoteBoss | null => {
  useGrantBosses.getState().heard(group, s);
  return s;
};

const readOr = (group: string, unread: () => RemoteBoss | null): Promise<RemoteBoss | null> =>
  remoteBosses.status(group).then((s) => heard(group, s), unread);

/** `group`'s boss on another hub, read now and told to its sessions'
 *  menus; null when it has none or it couldn't be read. */
export const readBoss = (group: string): Promise<RemoteBoss | null> => readOr(group, () => null);

/** Stops `group`'s boss on another hub: its links and grants end on every
 *  engine and the group goes back to the main boss. What it did, and the
 *  boss as read after it: none once it stopped cleanly, read or not. */
export const stopBoss = async (group: string): Promise<{ done: BossDone; status: RemoteBoss | null }> => {
  const done = await remoteBosses.unlink(group);
  const status = await readOr(group, () => (done.cancelled || done.failed.length ? null : heard(group, null)));
  return { done, status };
};
