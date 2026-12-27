import { emit } from "@tauri-apps/api/event";
import { inApp, listen } from "../platform";
import { useSettings } from "../settings/store";
import { FEATURES, type HubAccount } from "./types";

// "Always reply in a thread", per agent: each new message you send in the
// agent's DM starts a thread on itself and the agent answers in it, as in
// Slack, so each conversation is a session of its own. Kept with Desk's
// settings on this computer, and told to its other windows as it changes.

const CHANGED = "desk-thread-replies";

/** Whether a hub can start a thread on a new DM message: it has DM threads,
 *  and keeps a message that starts one in the DM as its parent. */
export const canStartThreads = (features: ReadonlySet<string> | null | undefined): boolean =>
  !!features?.has(FEATURES.dmThreads) && !!features.has(FEATURES.threadStarts);

/** Why the chat with agent `name` on `hub`, whose DM is offered `features`,
 *  has no threads, said in it; null where it has them, or before the hub
 *  has said what it offers. `group` names the group whose boss conversation
 *  it is, which keeps none of its own. */
export const whyNoThreads = (
  hub: Pick<HubAccount, "label" | "machine" | "local">,
  name: string,
  features: ReadonlySet<string> | null | undefined,
  group?: string,
): string | null => {
  if (!features) return null;
  if (features.has(FEATURES.dmThreads)) return group === undefined ? null : `Threads with ${name} are kept in your own chat with ${name}, not in this conversation about ${group}.`;
  if (hub.machine) return `${hub.label} keeps no threads: Desk reaches it with this computer’s key, and a hub keeps threads only for a person signed in to it.`;
  if (hub.local) return "Agents on this computer can’t keep threads yet. Update Desk to have them here.";
  if (!features.has(FEATURES.deliveries)) return `${hub.label} can’t keep threads: they need a newer hub that keeps its conversations in Postgres, with you signed in to it.`;
  return `${hub.label} can’t keep threads yet: they come with a newer hub.`;
};

/** Whether agent `key` always replies in a thread (the setting alone). */
export const useRepliesInThreads = (key: string | null | undefined): boolean =>
  useSettings((s) => !!key && s.threadReplies.includes(key));

/** Turns "Always reply in a thread" on or off for agent `key`, here and in
 *  Desk's other windows. */
export const setRepliesInThreads = (key: string, on: boolean): void => {
  const { threadReplies, set } = useSettings.getState();
  const others = threadReplies.filter((k) => k !== key);
  const next = on ? [...others, key] : others;
  set({ threadReplies: next });
  if (inApp) void emit(CHANGED, next).catch(() => undefined);
};

/** Follows the setting as another window changes it, so this one never saves
 *  an older list over it. Mount once per window. */
export const followRepliesInThreads = () =>
  listen<unknown>(CHANGED, (e) => {
    const next = Array.isArray(e.payload) ? e.payload.filter((k): k is string => typeof k === "string") : null;
    if (next) useSettings.setState({ threadReplies: next });
  });

/** Whether `text` is a command for the hub (`/status`, `/model x`): one it
 *  answers itself, which acts on the conversation it's typed in, so in the
 *  DM it stays there rather than starting a thread. */
export const isCommand = (text: string, commands: readonly { name: string; aliases: readonly string[] }[]): boolean => {
  const word = /^\/([^\s/]+)/.exec(text.trimStart())?.[1]?.toLowerCase();
  if (!word) return false;
  // Before the hub's list is read, any `/word` is taken for one.
  if (!commands.length) return true;
  const bare = (n: string) => n.replace(/^\//, "").toLowerCase();
  return commands.some((c) => bare(c.name) === word || c.aliases.some((a) => bare(a) === word));
};
