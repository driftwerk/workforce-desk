import { useChat } from "../chat/store";
import { FEATURES } from "../chat/types";
import { floorOf } from "../hub/floor";
import { useDesk } from "../hub/store";
import type { AsideOutcome, AsideWhy, Need } from "../hub/types";
import { plainError } from "../ui/plainError";
import { answeredInRoom, dismissNeeds, keepNeeds, useNeedsDismissed, yourPosts } from "../unread/needsSeen";
import { merged, type FloorNeed } from "./merge";
import { useFloor, type HubFloor } from "./store";

// What the person sets aside of what needs them is kept by the hub that
// lists it, so every Desk and phone of theirs leaves it out. An older hub
// keeps none: Desk keeps it for this computer alone (see `needsSeen`), and
// hands it over once the hub can.

/** One that wasn't set aside or listed again, and why, in words. */
export interface Refused {
  need: FloorNeed;
  why: string;
}

/** A need as its hub can keep it aside. */
type Revised = FloorNeed & { revision: string };

const isKept = (n: FloorNeed): n is Revised => !!n.revision && !!useChat.getState().hubFeatures[n.hubId]?.has(FEATURES.needsAside);

/** Whether `n`'s hub can be asked to list it again: it keeps such needs, or
 *  its floor says it keeps this one, before its link has said hello. */
const isKeptThere = (n: FloorNeed): boolean => isKept(n) || !!useFloor.getState().hubs[n.hubId]?.floor?.setAside?.some((a) => a.id === n.id);

const keysOf = (needs: readonly FloorNeed[]): string[] => needs.map((n) => n.key);

/** What a hub says of a need it didn't set aside. */
const NOT_ASIDE: Partial<Record<AsideOutcome, string>> = {
  changed: "It asks something else now. Look at it again.",
  not_offered: "It has to be decided, so it stays.",
};

type To = "aside" | "back";

const move = (needs: readonly FloorNeed[], to: To): void =>
  useFloor.setState((s) => ({ moving: { ...s.moving, ...Object.fromEntries(needs.map((n) => [n.key, to])) } }));

/** `needs` are no longer on their way `to`: each is where its floor says,
 *  unless it was sent the other way since. */
const moved = (needs: readonly FloorNeed[], to: To): void => {
  const keys = new Set(keysOf(needs));
  useFloor.setState((s) => ({ moving: Object.fromEntries(Object.entries(s.moving).filter(([k, was]) => was !== to || !keys.has(k))) }));
};

/** Whether a hub's last read of its floor went through, or it is gone. */
export const isRead = (floor: HubFloor | undefined): boolean => !floor || (!floor.stale && (floor.state === "ready" || floor.state === "unsupported"));

/** Calls `then` at `hubId`'s next read that goes through, or once it is
 *  gone. */
const atNextRead = (hubId: string, then: () => void): void => {
  const stop = useFloor.subscribe(({ hubs }, prev) => {
    if (hubs[hubId] === prev.hubs[hubId] || !isRead(hubs[hubId])) return;
    stop();
    then();
  });
};

/** Those of `needs` are where they were sent once their hub's floor has been
 *  read since: one that couldn't be read is waited for. */
const movedOnceRead = async (hubId: string, needs: readonly FloorNeed[], to: To): Promise<void> => {
  await useFloor.getState().load(hubId);
  const now = () => moved(needs, to);
  if (isRead(useFloor.getState().hubs[hubId])) now();
  else atNextRead(hubId, now);
};

/** Takes `needs` out of Desk's own marks. */
const unmark = (needs: readonly FloorNeed[]): void => {
  const { gone } = useNeedsDismissed.getState();
  const own = keysOf(needs).filter((k) => gone.has(k));
  if (own.length) keepNeeds(own);
};

const byHub = <N extends FloorNeed>(needs: readonly N[]): [string, N[]][] =>
  [...new Set(needs.map((n) => n.hubId))].map((hubId) => [hubId, needs.filter((n) => n.hubId === hubId)]);

/** Sends `needs` on their way `to`, each hub `tell`ing which of its own it
 *  refused: all of them when it couldn't be asked. */
const send = async <N extends FloorNeed>(needs: readonly N[], to: To, tell: (hub: ReturnType<typeof floorOf>, needs: N[]) => Promise<Refused[]>): Promise<Refused[]> => {
  if (!needs.length) return [];
  move(needs, to);
  const refused = await Promise.all(
    byHub(needs).map(async ([hubId, theirs]) => {
      try {
        const hub = useChat.getState().hubs.find((h) => h.id === hubId);
        if (!hub) throw new Error("That workspace isn’t paired any more.");
        const refused = await tell(floorOf(hub), theirs);
        void movedOnceRead(hubId, theirs, to);
        return refused;
      } catch (e) {
        moved(theirs, to);
        return theirs.map((need) => ({ need, why: plainError(e) }));
      }
    }),
  );
  return refused.flat();
};

/** The questions hubs were told are answered in their rooms, by what they
 *  asked. */
const toldAnswered = new Set<string>();

const askedBy = (n: Revised): string => `${n.key}@${n.revision}`;

/** Asks the hubs of `needs` to keep them aside. What one was told of leaves
 *  Desk's own marks, whatever it said: a mark kept here would set aside
 *  again what another Desk or a phone lists again. */
const askHubs = (needs: readonly Revised[], why: AsideWhy): Promise<Refused[]> =>
  send(needs, "aside", async (hub, theirs) => {
    const went = await hub.setAside(
      theirs.map(({ id, revision }) => ({ id, revision })),
      why,
    );
    unmark(theirs);
    if (why === "answered") theirs.forEach((n) => toldAnswered.add(askedBy(n)));
    return theirs.flatMap((need) => {
      const said = NOT_ASIDE[went.find((w) => w.id === need.id)?.outcome ?? "gone"];
      return said ? [{ need, why: said }] : [];
    });
  });

/** Takes `needs` off every list here, until they are set aside, shown again
 *  or no longer asked. */
export const hideNeeds = (needs: readonly FloorNeed[]): void => {
  const own = needs.filter((n) => !isKept(n));
  if (own.length) dismissNeeds(keysOf(own));
  move(needs.filter(isKept), "aside");
};

/** Lists again `needs` that were only hidden. */
export const showNeeds = (needs: readonly FloorNeed[]): void => {
  moved(needs, "aside");
  unmark(needs);
};

/** The session of the hidden `need` was told: it is where its floor says from
 *  its hub's next read on. */
export const needTold = (need: FloorNeed): void => void movedOnceRead(need.hubId, [need], "aside");

/** Whether `need`, asking what it did, is still aside as its floor was last
 *  read: with its hub, or with Desk where its hub keeps none. */
export const isAside = (need: FloorNeed): boolean => {
  const floor = useFloor.getState().hubs[need.hubId]?.floor;
  const isIt = (n: Need) => n.id === need.id && n.revision === need.revision;
  return !!floor && (!!floor.setAside?.some(isIt) || (useNeedsDismissed.getState().gone.has(need.key) && floor.needs.some(isIt)));
};

/** Sets `needs` aside as not needed: those refused are listed again. */
export const setNeedsAside = (needs: readonly FloorNeed[]): Promise<Refused[]> => {
  hideNeeds(needs);
  return askHubs(needs.filter(isKept), "not_needed");
};

/** Lists `needs` again, wherever they were set aside. */
export const listNeedsAgain = (needs: readonly FloorNeed[]): Promise<Refused[]> => {
  unmark(needs);
  return send(needs.filter(isKeptThere), "back", async (hub, theirs) => {
    await hub.putBack(theirs.map((n) => n.id));
    return [];
  });
};

/** Lists `needs` again: tried again at its next read of each hub that couldn't
 *  be asked. */
export const surelyListAgain = async (needs: readonly FloorNeed[]): Promise<void> => {
  const refused = await listNeedsAgain(needs);
  byHub(refused.map((r) => r.need)).forEach(([hubId, left]) => atNextRead(hubId, () => void surelyListAgain(left)));
};

/** Does `act` with a need, from its own row, which says why it wasn't
 *  taken. */
export const fromRow = (act: (needs: readonly FloorNeed[]) => Promise<Refused[]>) => (need: FloorNeed): void => {
  useFloor.setState((s) => ({ problems: Object.fromEntries(Object.entries(s.problems).filter(([k]) => k !== need.key)) }));
  void act([need]).then((refused) => {
    if (refused.length) useFloor.setState((s) => ({ problems: { ...s.problems, ...Object.fromEntries(refused.map((r) => [r.need.key, r.why])) } }));
  });
};

/** Lists `need` again, from its row. */
export const listAgain = fromRow(listNeedsAgain);

/** Tells each hub that keeps them what was set aside before it could, and
 *  which questions the person answered in a room: again at the next read
 *  when it couldn't be told. Another Desk of theirs that was off meanwhile
 *  hands over its own marks when it is next on: once each, even one listed
 *  again since. */
const handOver = (): void => {
  const { hubs, moving } = useFloor.getState();
  const { gone } = useNeedsDismissed.getState();
  const posts = yourPosts(useDesk.getState().timelines);
  const waiting = merged(hubs, useChat.getState().hubs).needs.filter((n): n is Revised => !n.stale && !moving[n.key] && isKept(n));
  const marked = waiting.filter((n) => gone.has(n.key));
  const answered = waiting.filter((n) => !gone.has(n.key) && !toldAnswered.has(askedBy(n)) && answeredInRoom(n, posts));
  void askHubs(marked, "not_needed");
  void askHubs(answered, "answered");
};

/** Hands over what Desk holds for the hubs, as their floors are read, they
 *  say they keep it, and rooms are posted in. */
export const watchAside = (): (() => void) => {
  handOver();
  const stops = [
    useFloor.subscribe((s, prev) => s.hubs !== prev.hubs && handOver()),
    useChat.subscribe((s, prev) => s.hubFeatures !== prev.hubFeatures && handOver()),
    useNeedsDismissed.subscribe(handOver),
    useDesk.subscribe((s, prev) => s.timelines !== prev.timelines && handOver()),
  ];
  return () => stops.forEach((stop) => stop());
};
