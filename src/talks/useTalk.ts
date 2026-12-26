import { useEffect, useMemo } from "react";
import { useSyncHubs } from "../board/syncStore";
import { useChat } from "../chat/store";
import type { Talk, TalkMessage } from "./api";
import { talkKey, useTalks, watchTalk, type NotTaken, type TalkRef } from "./store";
import { namesOf, pairedFor, type Names } from "./words";

/** Talk `ref` as Desk knows it, followed while shown: the talk, its
 *  messages once read, how many it holds, and its names. */
export interface Shown {
  talk: Talk | undefined;
  messages: TalkMessage[] | null;
  count: number;
  last: TalkMessage | null;
  names: Names | null;
  /** Its hub's settings say to show talks in the chat. */
  inChat: boolean;
  /** Allowing it can reach the other agent: its hub is linked here, or
   *  Desk can link it through a hub it is paired to. */
  reachable: boolean;
  /** Your latest answer allowing it, when the other hub didn't take it. */
  notTaken: NotTaken | null;
}

export function useTalk({ hubId, id }: TalkRef): Shown {
  const key = talkKey({ hubId, id });
  useEffect(() => watchTalk({ hubId, id }), [hubId, id]);
  const thread = useTalks((s) => s.threads[key]);
  const listed = useTalks((s) => s.lists[hubId]?.find((t) => t.id === id));
  const inChat = useTalks((s) => s.settings[hubId]?.showInChat ?? true);
  const notTaken = useTalks((s) => s.notTaken[key] ?? null);
  const roster = useChat((s) => s.roster);
  const hubs = useChat((s) => s.hubs);
  const kept = useSyncHubs((s) => s.hubs);
  const talk = thread?.talk ?? listed;
  const names = useMemo(() => (talk ? namesOf(talk, hubId, roster, hubs, kept) : null), [talk, hubId, roster, hubs, kept]);
  const local = hubs.find((h) => h.id === hubId)?.local ?? false;
  const reachable = !talk || !local || kept === null || kept.some((k) => k.id === talk.hub && k.hasToken) || !!pairedFor(talk.hub, hubs);
  const messages = thread?.messages ?? null;
  return {
    talk,
    messages,
    count: messages?.length ?? listed?.messages ?? 0,
    last: messages?.at(-1) ?? listed?.last ?? null,
    names,
    inChat,
    reachable,
    notTaken,
  };
}
