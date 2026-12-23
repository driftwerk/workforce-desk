import { useChat } from "../chat/store";
import { localKey, openLocalDm } from "../overview/people";
import { deskState } from "../restore/boot";
import { draftKey, readDraft } from "../restore/drafts";
import { useOverview } from "../overview/store";
import type { Problem } from "./problem";
import { redact } from "./redact";

/** What Desk's agent is told when a problem is handed over: what happened,
 *  what Desk was doing, and the raw text it can act on. */
export const askText = (p: Problem): string =>
  redact(
    [
    "Something went wrong in Desk and I’d like you to fix it, or tell me exactly what to do.",
    "",
    `What I saw: ${p.plain}`,
    ...(p.what ? [`What I was doing: ${p.what}`] : []),
    ...(p.fix && !p.fix.ask ? [`The button Desk offered was: ${p.fix.label}`] : []),
    ...(p.details ? ["", "The raw error:", p.details] : []),
    ].join("\n"),
  );

/** Whether Desk's agent is there to ask. */
export const useCanAskDesk = (): boolean => useOverview((s) => !!s.manager?.agentId);

/** Opens Desk’s chat with the problem written in it. False when there's no
 *  Desk agent on this computer to ask. */
export function askDesk(p: Problem): boolean {
  const id = useOverview.getState().manager?.agentId;
  const key = id ? localKey(id) : null;
  if (!id || !key) return false;
  openLocalDm(id);
  const text = askText(p);
  // The conversation opens asynchronously; send once it is up.
  const attempt = (n: number) => {
    if (!useChat.getState().send(key, text) && n < 40) setTimeout(() => attempt(n + 1), 150);
  };
  attempt(0);
  return true;
}

/** Opens the DM of the agent `id` on this computer and sends it `text`.
 *  False when it isn't there to ask. */
export function askAgent(id: string, text: string): boolean {
  const key = localKey(id);
  if (!key) return false;
  openLocalDm(id);
  const attempt = (n: number) => {
    if (!useChat.getState().send(key, text) && n < 40) setTimeout(() => attempt(n + 1), 150);
  };
  attempt(0);
  return true;
}

/** Opens Desk's chat with `text` sent to its agent. False when there's no
 *  Desk agent on this computer to ask. */
export function askDeskTo(text: string): boolean {
  const id = useOverview.getState().manager?.agentId;
  return id ? askAgent(id, text) : false;
}

/** Opens Desk's chat with `text` written in its box after anything already
 *  there, to finish and send. False when there's no Desk agent on this
 *  computer to ask. */
export function writeToDesk(text: string): boolean {
  const id = useOverview.getState().manager?.agentId;
  const key = id ? localKey(id) : null;
  if (!id || !key) return false;
  const was = readDraft(draftKey.dm(key)).trimEnd();
  deskState.set(draftKey.dm(key), was ? `${was}\n\n${text}` : text);
  openLocalDm(id);
  return true;
}
