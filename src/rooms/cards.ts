import { createContext, useContext } from "react";
import { useChat } from "../chat/store";
import type { HubAccount } from "../chat/types";
import { cardsVia, deskCall, HubError, noRoute, type Cards } from "../hub/client";
import { useDesk } from "../hub/store";

// A boss's cards are settled on the hub that keeps them: the hub of the
// conversation they are drawn in, never this computer's for another's.

/** The hub whose conversation the cards drawn within are in; none, this
 *  computer's. */
export const CardsOn = createContext<string | null>(null);

/** How Desk reaches hub `hubId` (none: this computer's) of `hubs`: by its
 *  own engine ("here"), by its pairing (the hub), or not at all. */
const reach = (hubs: readonly HubAccount[], hubId: string | null): HubAccount | "here" | null => {
  if (hubId === null) return "here";
  const hub = hubs.find((h) => h.id === hubId);
  return hub?.local ? "here" : (hub ?? null);
};

const UNREACHED = "Desk isn’t connected to that boss’s hub yet. Try again in a moment.";

/** The cards of hub `hubId`'s conversations, to settle one: this
 *  computer's by its own engine, another as you by Desk's pairing with
 *  it. A refusal when Desk doesn't reach it. */
export const cardsOn = (hubId: string | null): Cards => {
  const to = reach(useChat.getState().hubs, hubId);
  const desk = useDesk.getState().hub;
  if (to === "here" && desk) return desk;
  if (to && to !== "here") return cardsVia((method, path, body) => deskCall(to, method, path, body));
  throw new Error(UNREACHED);
};

/** The cards drawn here, settled on their own hub, and whether Desk
 *  reaches it. */
export function useCards(): { cards: () => Cards; connected: boolean } {
  const hubId = useContext(CardsOn);
  const to = useChat((s) => reach(s.hubs, hubId));
  const here = useDesk((s) => !!s.hub);
  return { cards: () => cardsOn(hubId), connected: to === "here" ? here : !!to };
}

/** Whether `e` says the card was settled already, or is gone, on the hub
 *  keeping it: not that the hub has no such route. */
export const settledAlready = (e: unknown): boolean => e instanceof HubError && (e.status === 409 || (e.status === 404 && !noRoute(e)));
