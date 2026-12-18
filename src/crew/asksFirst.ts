// Whether an agent acts on its own or asks first (`[sentinel] asks` on its
// hub): what it still asks about either way, and the rules a person set that
// make it ask. Read and flipped on the agent's own hub, this computer's or
// another, by its owner or an admin.

import { refusal } from "../hub/client";
import { jsonBody, pairedHub, type HubRef } from "../hub/net";

/** `dangerous`: it acts on its own; `risky`: it asks first. */
export type Asks = "dangerous" | "risky";

/** A rule a person set that makes the agent ask before a tool either way. */
export interface StillAsked {
  by: "policy" | "rule";
  name: string;
  tool: string;
}

export interface ActsOnItsOwn {
  asks: Asks;
  /** Whether you may flip it: its owner, a member of the team that owns it,
   *  or an admin. A hub that doesn't say lets you try. */
  canChange: boolean;
  /** What it asks about even when it acts on its own, each after "it". */
  never: string[];
  stillAskedBy: StillAsked[];
}

const path = (agent: string) => `/api/agents/${encodeURIComponent(agent)}/sentinel-asks`;

const strings = (x: unknown): string[] => (Array.isArray(x) ? x.filter((s): s is string => typeof s === "string") : []);

const stillAsked = (x: unknown): StillAsked[] =>
  Array.isArray(x)
    ? x.filter(
        (r): r is StillAsked =>
          !!r && ((r as StillAsked).by === "policy" || (r as StillAsked).by === "rule") && typeof (r as StillAsked).name === "string" && typeof (r as StillAsked).tool === "string",
      )
    : [];

/** `agent`'s answer on `hub`; a hub that doesn't say it refuses with 404. */
export async function actsOnItsOwn(hub: HubRef, agent: string): Promise<ActsOnItsOwn> {
  const res = await pairedHub(hub).fetch("GET", path(agent));
  if (!res.ok) throw await refusal(res);
  const body = (await res.json()) as { asks?: unknown; can_change?: unknown; never?: unknown; still_asked_by?: unknown };
  return {
    asks: body.asks === "risky" ? "risky" : "dangerous",
    canChange: body.can_change !== false,
    never: strings(body.never),
    stillAskedBy: stillAsked(body.still_asked_by),
  };
}

/** Flips `agent`'s switch on `hub` to `asks`. */
export async function setActsOnItsOwn(hub: HubRef, agent: string, asks: Asks): Promise<void> {
  const res = await pairedHub(hub).fetch("PUT", path(agent), jsonBody({ asks }));
  if (!res.ok) throw await refusal(res);
}
