// Whether an agent acts on its own or asks first (`[sentinel] asks` on its
// hub): what it still asks about either way, and the rules a person set that
// make it ask, and what it did on its own. Read on the agent's own hub, this
// computer's or another, by everyone it is listed to (a hub that declares
// `ACTS_ON_ITS_OWN_FEATURE`; an older one, by its owner or an admin alone),
// and flipped there by its owner or an admin.

import { refusal } from "./client";
import { jsonBody, pairedHub, type HubRef } from "./net";

/** What a hub that shows the switch to everyone its agent is listed to
 *  declares; there a 404 means the agent isn't shown to you. */
export const ACTS_ON_ITS_OWN_FEATURE = "desk.acts_on_its_own";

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
  /** Empty for anyone who may not flip it. */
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

/** `agent`'s answer on `hub`; 404 from a hub that doesn't say it, or that
 *  doesn't show you the agent. */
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

/** A call the agent made on its own that one asking first would have asked
 *  you about: what ran, when, why it would have asked, and what the turn
 *  had read. */
export interface RanOnItsOwn {
  id: string;
  at: string;
  tool: string;
  signal: string;
  read: string;
}

/** A page of what it did on its own, newest first; `next` reads the page
 *  after it. */
export interface RanPage {
  rows: RanOnItsOwn[];
  next: string | null;
}

const text = (x: unknown): string => (typeof x === "string" ? x : "");

const ran = (x: unknown): RanOnItsOwn[] =>
  Array.isArray(x)
    ? x
        .filter((r): r is Pick<RanOnItsOwn, "id" | "at" | "tool"> & Record<string, unknown> => !!r && typeof r.id === "string" && typeof r.at === "string" && typeof r.tool === "string")
        .map((r) => ({ id: r.id, at: r.at, tool: r.tool, signal: text(r.signal), read: text(r.read) }))
    : [];

/** What `agent` did on its own on `hub`, the page after `before` when given;
 *  404 from a hub that doesn't keep it, or that doesn't show you the agent. */
export async function ranOnItsOwn(hub: HubRef, agent: string, before?: string): Promise<RanPage> {
  const res = await pairedHub(hub).fetch("GET", `${path(agent)}/ran${before ? `?before=${encodeURIComponent(before)}` : ""}`);
  if (!res.ok) throw await refusal(res);
  const body = (await res.json()) as { rows?: unknown; next?: unknown };
  return { rows: ran(body.rows), next: typeof body.next === "string" ? body.next : null };
}
