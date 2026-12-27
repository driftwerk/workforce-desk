import { useChat } from "../chat/store";
import { agentKey, type Agent } from "../chat/types";
import { useDesk } from "../hub/store";
import type { SearchHit } from "../hub/types";
import { authorOf } from "../rooms/names";
import { refKey, type ThreadRef } from "./list";
import { summaryOf } from "./summary";
import { afterOf, finder, hubPlan, joinPlans, kept, withDeadline, type FindAsk, type FindPlan, type FoundMatch, type FoundOwner, type FoundThread } from "./found";
import { readParents, useThreads } from "./store";

export * from "./found";

// Searching every thread (DW-1231): each agent hub with `desk.threads_search`
// searches its threads and the messages they hang on, this computer's hub
// its room threads, and an older hub each DM's own messages; the results,
// grouped by thread, are merged into one list, best match first.

/** How many room thread replies one ask of this computer's hub reads. */
export const ROOM_FOUND = 100;

/** Room hits grouped by the thread each is in, in the order the hub ranked
 *  them; a thread is named by `nameOf` and found where `roomName` says. */
export const roomFound = (hits: readonly SearchHit[], authorName: (key: string) => string, nameOf: (room: string, thread: string) => string | null, roomName: (room: string) => string): FoundThread[] => {
  const by = new Map<string, FoundThread>();
  for (const h of hits) {
    const thread = h.message.threadId;
    if (!thread) continue;
    const ref: ThreadRef = { kind: "room", room: h.roomId, thread };
    const key = refKey(ref);
    const match: FoundMatch = {
      id: h.message.id,
      who: authorName(h.message.author),
      mine: h.message.author === "you",
      at: h.message.createdAt,
      kind: "reply",
      excerpt: h.snippet || h.message.content,
    };
    const was = by.get(key);
    if (was) was.matches.push(match);
    else
      by.set(key, {
        key,
        target: { kind: "thread", ref },
        name: nameOf(h.roomId, thread),
        origin: "room",
        where: `Room ${roomName(h.roomId)}`,
        mark: null,
        listed: false,
        rank: null,
        at: match.at,
        matches: [match],
      });
  }
  return [...by.values()];
};

/** How long naming room threads may hold up their results. */
const NAMING_MS = 3_000;

const owned = (roster: readonly Agent[], hub: string): Map<string, FoundOwner> => new Map(roster.filter((a) => a.hubId === hub).map((a) => [a.id, { agent: a.id, name: a.name, main: a.isDefault }]));

/** Where `ask` is read: each agent hub, as its features let it, and this
 *  computer's rooms. Only the open thread's source with `within: "open"`. */
const planOf = (ask: FindAsk): FindPlan => {
  const { hubs, roster, hubFeatures, rosterErrors } = useChat.getState();
  const desk = useDesk.getState();
  const open = ask.filters.within === "open" ? ask.open : null;
  const after = afterOf(ask.filters.when, ask.now);
  const { reads, older } = joinPlans(hubs.map((hub) => hubPlan(hub, hubFeatures[hub.id], owned(roster, hub.id), rosterErrors[hub.id] !== undefined, ask)));
  const local = desk.hub;
  if (local && (!open || open.kind === "room")) {
    reads.push({
      key: "rooms",
      kind: "rooms",
      label: hubs.find((h) => h.local)?.label ?? "This computer",
      read: async () => {
        const hits = await local.search(
          {
            q: ask.q,
            has: [],
            inThread: true,
            ...(open?.kind === "room" ? { room: open.room } : {}),
            ...(after ? { after } : {}),
            ...(ask.filters.from === "you" ? { from: "you" } : {}),
          },
          ROOM_FOUND,
        );
        await withDeadline(readParents(hits.map((h) => h.message)), NAMING_MS).catch(() => undefined);
        const { rooms, timelines } = useDesk.getState();
        const { parents } = useThreads.getState();
        const { roster: agents, hubs: accounts } = useChat.getState();
        const name = (room: string, thread: string) => summaryOf((timelines[room]?.find((m) => m.id === thread) ?? parents[`room:${room}/${thread}`])?.content)?.short ?? null;
        const found = roomFound(
          hits.filter((h) => open?.kind !== "room" || h.message.threadId === open.thread),
          (author) => authorOf(author, agents, accounts).name,
          name,
          (room) => rooms[room]?.name ?? "a room",
        );
        return { threads: kept(found, ask.filters, after), next: null, capped: hits.length >= ROOM_FOUND };
      },
    });
  }
  return { reads, older };
};

const threadFinder = finder();

export const useThreadFind = threadFinder.use;
export const { setText: setFindText, setFilters: setFindFilters, clear: clearFind, more: findMore } = threadFinder;

/** Searches every source for `ask` afresh. */
export const runFind = (ask: FindAsk): void => threadFinder.run(ask.q, planOf(ask));

/** The agent a found DM group opens, as the roster has it. */
export const agentOf = (hub: string, agent: string): string => agentKey({ hubId: hub, id: agent });
