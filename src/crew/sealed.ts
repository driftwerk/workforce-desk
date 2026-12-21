import { hubCall } from "../hub/client";
import type { HubRef } from "../hub/net";

/** What a hub that keeps sealed memory says on its link. */
export const SEALED_FEATURE = "desk.sealed";

/** One sealed item, opened for you. */
export interface SealedItem {
  id: string;
  content: string;
  /** What it is sealed to: a private connector (`bank`) or `private`. */
  scopes: string[];
  kept_at: string;
}

/** What an agent keeps sealed to you, newest first, and whether it keeps
 *  as much as it may. */
export interface SealedList {
  items: SealedItem[];
  full: boolean;
}

const SCOPE_NAMES: Record<string, string> = {
  bank: "Bank",
  private: "Private",
};

/** A scope in words. */
export const scopeName = (scope: string): string => SCOPE_NAMES[scope] ?? scope.charAt(0).toUpperCase() + scope.slice(1);

const path = (agent: string): string => `/api/desk/agents/${encodeURIComponent(agent)}/sealed`;

/** What `agent` keeps sealed to you on `hub`. */
export const sealedOf = (hub: HubRef, agent: string) => ({
  list: (): Promise<SealedList> => hubCall<SealedList>(hub, "GET", path(agent)),
  forget: async (id: string): Promise<void> => {
    await hubCall(hub, "DELETE", `${path(agent)}/${encodeURIComponent(id)}`);
  },
  /** Forgets all of it: how many went. */
  forgetAll: async (): Promise<number> => (await hubCall<{ forgotten: number }>(hub, "DELETE", path(agent))).forgotten,
});
