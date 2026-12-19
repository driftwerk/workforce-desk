// What each agent sees of the person's Desk work ("What they see", Sees
// K5): the rules kept on this computer's hub, the choice of what an agent
// keeps when a rule narrows, the rule's log, and linking an agent on
// another hub. The rule routes are the person's alone (the hub refuses its
// own token for them), so they go over the paired path as the person
// (`deskCall`), never through the broker.
//
// An agent on another hub is shared with by a `wfk_` token that Desk mints
// there on the native side, which holds the paired device token, and hands
// to this computer's hub: the token never reaches the page.

import { invoke } from "@tauri-apps/api/core";
import { deskCall, HubError } from "./client";
import type { HubRef } from "./net";

/** How an agent hears of the work beyond its tools. */
export type KnowsDigest = "off" | "live" | "daily";

/** One agent's rule, as the hub keeps it: `places` in the scope grammar
 *  (`all`, `group:<id>`, `board:<id>`, `grid:<id>`, `session:<id>` or
 *  `session:<machine>/<id>`, `agent:<hub>/<agent>`; none is its own work
 *  alone), as the hub's `knows.rs` parses it. */
export type KnowsRule = {
  agent: string;
  places: string[];
  transcripts: boolean;
  digest: KnowsDigest;
  revision: number;
  changedAt: string | null;
  /** Whether the agent may hand the person's boss requests: null until
   *  they say, when it is off and Desk asks them on the Floor the first
   *  time it does; missing from a hub that doesn't keep it yet. */
  mayHand?: boolean | null;
};

/** A request an agent elsewhere holds for the person's word on whether it
 *  may hand their boss requests: their own words, for them alone. */
export type KnowsRequest = { place: string; words: string; askedAt: string };

/** What an agent holds, counted: items, transcripts among them, and the
 *  sessions they are of. */
export type KnowsHeld = { items: number; transcripts: number; sessions: number; by_kind: Record<string, number> };

/** One kind shared in the last day. */
export type KnowsShared = { kind: string; items: number; bytes: number };

/** Why an agent's share can't go now, in its hub's words, since when.
 *  `relink`: Desk links it again by itself. */
export type KnowsStuck = { why: string; relink: boolean; since: string };

/** One agent's rule, what it holds outside it, what it was told today, and
 *  why nothing can go now, if it can't (an older hub says nothing). */
export type KnowsView = { rule: KnowsRule; heldOutside: KnowsHeld; sharedToday: KnowsShared[]; stuck?: KnowsStuck | null };

/** A change of rule: what the agent holds that the new rule no longer
 *  covers. Nothing more of it is shared meanwhile. */
export type KnowsChanged = { rule: KnowsRule; heldOutside: KnowsHeld };

/** One line of a rule's log: counts and places, never content. */
export type KnowsLogEntry = { id: string; at: string; what: string; detail: unknown; doneAt: string | null };

/** The route of agent `agent` (`<hub>/<agent id>`, exactly one slash). */
const path = (agent: string, rest = ""): string => {
  const at = agent.indexOf("/");
  const hub = agent.slice(0, at);
  const id = agent.slice(at + 1);
  if (at <= 0 || !id || id.includes("/")) throw new HubError(400, `${JSON.stringify(agent)} isn't an agent: say <hub>/<agent>.`);
  return `/api/desk/knows/${encodeURIComponent(hub)}/${encodeURIComponent(id)}${rest}`;
};

/** The rules on hub `hub` (this computer's), as the person. `agent` is
 *  `<hub>/<agent id>`, as rules are kept by. */
export const knowsOf = (hub: HubRef) => ({
  rules: async (): Promise<KnowsRule[]> => (await deskCall<{ rules: KnowsRule[] }>(hub, "GET", "/api/desk/knows")).rules ?? [],
  rule: (agent: string): Promise<KnowsView> => deskCall(hub, "GET", path(agent)),
  /** Keeps the rule; left out, `transcripts` and `digest` stay as they
   *  were. */
  setRule: (agent: string, b: { places: string[]; transcripts?: boolean; digest?: KnowsDigest }): Promise<KnowsChanged> =>
    deskCall(hub, "PUT", path(agent), b),
  /** Whether the agent may hand the person's boss requests, logged: the
   *  rule as it is then. */
  setHand: (agent: string, on: boolean): Promise<{ rule: KnowsRule }> => deskCall(hub, "PUT", path(agent, "/hand"), { on }),
  /** What the agent holds for the person's word on that, in their words. */
  requests: async (agent: string): Promise<KnowsRequest[]> =>
    (await deskCall<{ requests: KnowsRequest[] }>(hub, "GET", path(agent, "/requests"))).requests ?? [],
  /** The person's choice for what the agent holds outside its rule. */
  choose: (agent: string, choice: "delete" | "keep"): Promise<{ choice: string; covered: number }> => deskCall(hub, "POST", path(agent, "/held"), { choice }),
  log: async (agent: string): Promise<KnowsLogEntry[]> => (await deskCall<{ log: KnowsLogEntry[] }>(hub, "GET", path(agent, "/log"))).log ?? [],
});

export type KnowsApi = ReturnType<typeof knowsOf>;

/** What linking an agent did: kept on this computer's hub, an agent of
 *  this computer's hub (shared with in place), each with the agent's id as
 *  its hub names it (the rule is kept by that), or not allowed there (its
 *  words). `unavailable`: this Desk can't link at all (the browser preview). */
export type KnowsLinked = { kind: "kept"; agent: string } | { kind: "local"; agent: string } | { kind: "notAllowed"; status: number; error: string } | { kind: "unavailable" };

const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** Links agent `agent` on paired hub `remote` for the person's Desk work:
 *  the token is minted there and kept here, all on the native side. */
export const linkKnows = async (remote: string, agent: string): Promise<KnowsLinked> => {
  if (!inTauri) return { kind: "unavailable" };
  try {
    return await invoke<KnowsLinked>("knows_link", { remote, agent });
  } catch (e) {
    throw new HubError(502, e instanceof Error ? e.message : String(e));
  }
};

/** What links an agent elsewhere in this window: the link above in the main
 *  window, which sets it (`shell/App.tsx`); none in a grid's, which isn't
 *  granted the command. */
let linker: typeof linkKnows | null = null;

export const setKnowsLinker = (f: typeof linkKnows | null) => {
  linker = f;
};

export const knowsLinker = (): typeof linkKnows | null => linker;

/** Tells the person's machines what agent `agent` on hub `hub` sees of
 *  them now, after its rule changed: with `choice` when it narrowed and the
 *  person said what to do with what the agent holds (Sees K7). Quiet when
 *  it can't: Desk tells them again every few minutes. */
export const tellMachines = async (hub: string, agent: string, choice?: "keep" | "delete"): Promise<MachinesTold | null> => {
  if (!inTauri) return null;
  try {
    return await invoke<MachinesTold>("knows_machines", { hub, agent, choice: choice ?? null });
  } catch {
    // Told again on Desk's next pass.
    return null;
  }
};

/** What an agent holds of the person's machines outside its rule now, and
 *  whether telling them grew it (Sees K7). */
export type MachinesTold = { held: { items: number; transcripts: number; sessions: number }; grew: boolean };

/** What tells the machines in this window: the one above in the main
 *  window, which sets it (`shell/App.tsx`); none in a grid's. */
let teller: typeof tellMachines | null = null;

export const setKnowsTeller = (f: typeof tellMachines | null) => {
  teller = f;
};

export const knowsTeller = (): typeof tellMachines | null => teller;
