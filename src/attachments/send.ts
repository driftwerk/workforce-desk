import { isRunning, useChat } from "../chat/store";
import type { HubAccount } from "../chat/types";
import { uploadAll } from "./upload";

/** What a message to `name` that didn't go says. */
export const unreachable = (name: string): string => `Couldn’t reach ${name}. Try again in a moment.`;

/** Where conversation `to` stands as files picked for it finish going up:
 *  working, and with a queue that's waiting to go. */
export interface Standing {
  busy: boolean;
  waiting: boolean;
}

/** Sends `text` with the files `picked` to conversation `to` of `agent`
 *  (`name`) on `hub`, each uploaded to its `channel` first: queued once
 *  they're up if, as it stands then, what's sent `waits`, else sent. Says
 *  whether it went at once; throws, in plain words, what kept it. */
export const sendWithFiles = async ({
  hub,
  agent,
  name,
  to,
  channel,
  text,
  picked,
  waits,
}: {
  hub: HubAccount;
  agent: string;
  name: string;
  to: string;
  channel: string;
  text: string;
  picked: readonly File[];
  waits: (now: Standing) => boolean;
}): Promise<boolean> => {
  const attachments = await uploadAll(hub, agent, channel, picked);
  const s = useChat.getState();
  const q = s.queues[to];
  if (waits({ busy: isRunning(s.conversations[to]), waiting: !!q?.items.length && !q.paused })) {
    s.enqueue(to, text, attachments);
    return false;
  }
  if (!s.send(to, text, { attachments })) throw new Error(unreachable(name));
  return true;
};
