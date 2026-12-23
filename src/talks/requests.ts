import { useMemo } from "react";
import { useSyncHubs } from "../board/syncStore";
import { useChat } from "../chat/store";
import type { TalkView } from "./api";
import { askingTalks, keepsTalks, useTalks } from "./store";
import { namesOf } from "./words";

/** An agent's request to talk to another, waiting on your OK: Needs you
 *  lists it with what else waits on you. */
export interface TalkRequest {
  hubId: string;
  talk: TalkView;
  title: string;
}

/** Every request to talk waiting on you, across the hubs that keep talks. */
export function useTalkRequests(): TalkRequest[] {
  const lists = useTalks((s) => s.lists);
  const hubs = useChat((s) => s.hubs);
  const hubFeatures = useChat((s) => s.hubFeatures);
  const roster = useChat((s) => s.roster);
  const kept = useSyncHubs((s) => s.hubs);
  return useMemo(
    () =>
      askingTalks(
        lists,
        hubs.filter((h) => keepsTalks(hubFeatures, h.id)),
      ).map(({ hubId, talk }) => {
        const n = namesOf(talk, hubId, roster, hubs, kept);
        return { hubId, talk, title: `${n.agent} wants to talk to ${n.peer} on ${n.hub}` };
      }),
    [lists, hubs, hubFeatures, roster, kept],
  );
}
