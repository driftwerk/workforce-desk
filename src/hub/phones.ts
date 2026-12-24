import { hubCall } from "./client";
import type { HubRef } from "./net";

export interface Phone {
  id: string;
  name: string;
  /** Its own switch, whatever the one over all of them says. */
  mayRun: boolean;
  pairedAt: string;
  /** Kept every few minutes while it is connected. */
  lastSeenAt: string | null;
}

export interface PhoneList {
  /** The switch over all of them. */
  mayRun: boolean;
  phones: Phone[];
}

/** How the hub stands with the relay phones reach it through. It connects
 *  only while there is a phone to come, so not being connected is wrong only
 *  with a `problem`. */
export interface PhoneRelay {
  /** The one in force; none when it is off or was never set. */
  relay: string | null;
  connected: boolean;
  problem: string | null;
  /** What the person chose, on a hub that keeps it. */
  choice?: RelayChoice["choice"];
  /** The one this computer came with. */
  default?: string | null;
  /** How many phones a change of relay may cut off: everyone's on this
   *  computer, and any being connected; 0 with no relay in force. */
  phonesAffected?: number;
}

/** The relay a person has phones come through. */
export type RelayChoice = { choice: "default" | "off" } | { choice: "own"; relay: string };

export interface PhoneOffer {
  id: string;
  /** How long a phone may still scan it. */
  secondsLeft: number;
  /** What the QR code says, whole: the hub's to add to and the phone's to
   *  read. Its secret is answered this once, and is never kept or logged. */
  code: Readonly<Record<string, unknown>>;
}

/** How far an offer has come, as `GET /api/desk/phones/offers/{id}` says. */
export type OfferState =
  | { state: "opening" | "ready" }
  | { state: "waiting"; name: string; words: string }
  | { state: "allowed"; name: string }
  | { state: "paired"; phone: string }
  /** `reason` is the hub's name for why, `error` its words. */
  | { state: "declined" | "expired" | "ended" | "lost" | "refused"; reason?: string; error?: string };

/** An offer that isn't over. Its code can't be shown again. */
export type OpenOffer = OfferState & { id: string };

export interface PhonesApi {
  list(): Promise<PhoneList>;
  relay(): Promise<PhoneRelay>;
  setRelay(choice: RelayChoice): Promise<PhoneRelay>;
  change(id: string, change: { name?: string; mayRun?: boolean }): Promise<Phone>;
  remove(id: string): Promise<void>;
  allMayRun(on: boolean): Promise<void>;
  /** A new code. `startAgain` makes new keys when this computer's are lost,
   *  which removes every phone. */
  offer(startAgain: boolean): Promise<PhoneOffer>;
  /** The person's own offers that aren't over, the newest first. */
  openOffers(): Promise<{ offers: OpenOffer[] }>;
  offerState(id: string): Promise<OfferState>;
  allow(id: string, mayRun: boolean): Promise<void>;
  decline(id: string): Promise<void>;
}

const PHONES = "/api/desk/phones";
const phonePath = (id: string) => `${PHONES}/${encodeURIComponent(id)}`;
const offerPath = (id: string) => `${PHONES}/offers/${encodeURIComponent(id)}`;

/** The phones of `hub`, asked as the person. */
export const phonesOf = (hub: HubRef): PhonesApi => ({
  list: () => hubCall(hub, "GET", PHONES),
  relay: () => hubCall(hub, "GET", `${PHONES}/relay`),
  setRelay: (choice) => hubCall(hub, "PUT", `${PHONES}/relay`, choice),
  change: (id, change) => hubCall(hub, "PATCH", phonePath(id), change),
  remove: (id) => hubCall(hub, "DELETE", phonePath(id)),
  allMayRun: (mayRun) => hubCall(hub, "PUT", `${PHONES}/may-run`, { mayRun }),
  offer: (startAgain) => hubCall(hub, "POST", `${PHONES}/offers`, { startAgain }),
  openOffers: () => hubCall(hub, "GET", `${PHONES}/offers`),
  offerState: (id) => hubCall(hub, "GET", offerPath(id)),
  allow: (id, mayRun) => hubCall(hub, "POST", `${offerPath(id)}/allow`, { mayRun }),
  decline: (id) => hubCall(hub, "POST", `${offerPath(id)}/decline`),
});
