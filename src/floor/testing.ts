import { vi } from "vitest";
import type { HubAccount } from "../chat/types";
import type { AsideWhy, FloorView, Need, UsageChecks, UsageView, Who, Work } from "../hub/types";
import { toDecide } from "../needs/waiting";
import type { HubFloor } from "./store";

export const NOW = Date.parse("2026-10-29T16:42:00Z");

export const at = (min: number, from = NOW): string => new Date(from - min * 60_000).toISOString();

export const hub = (id: string, over: Partial<HubAccount> = {}): HubAccount => ({
  id,
  label: id === "local" ? "This computer" : `Hub ${id}`,
  url: `http://${id}.test`,
  local: id === "local",
  revision: `t-${id}`,
  ...over,
});

export const agent = (id: string, name = id): Who => ({ kind: "agent", id, name, engine: null });
export const session = (id: string, name = id): Who => ({ kind: "session", id, name, engine: "claude" });

export const need = (id: string, who: Who, over: Partial<Need> = {}): Need => ({
  id,
  kind: "question",
  who,
  ask: "Which branch?",
  options: null,
  since: at(10),
  place: who.kind === "session" ? { kind: "session" } : { kind: "dm" },
  answer: { kind: "reply" },
  ...over,
});

export const approval = (id: string, sessionId: string, over: Partial<Need> = {}): Need =>
  need(id, session(sessionId), {
    kind: "approval",
    ask: "Run npm test?",
    answer: { kind: "decide", at: { kind: "session", sessionId, approvalId: id } },
    ...over,
  });

export const work = (who: Who, over: Partial<Work> = {}): Work => ({
  who,
  what: "● Bash cargo test",
  place: who.kind === "session" ? { kind: "session" } : { kind: "dm" },
  since: at(30),
  heardAt: at(1),
  endedAt: null,
  outcome: null,
  background: null,
  ...over,
});

export const view = (over: Partial<FloorView> = {}): FloorView => ({
  asOf: new Date(NOW).toISOString(),
  needs: [],
  working: [],
  done: [],
  lanes: [],
  counts: { working: 0, needsYou: 0, doneToday: 0 },
  more: { done: 0, lanes: 0 },
  ...over,
});

export const ready = (floor: FloorView, over: Partial<HubFloor> = {}): HubFloor => ({
  state: "ready",
  floor,
  usage: null,
  offset: 0,
  stale: false,
  at: floor.asOf,
  ...over,
});

/** A hub as the floor's routes see it, driven by the test: `floor` null is a
 *  hub without the route; `down` one that can't be reached. */
export interface FakeHub {
  floor: FloorView | null;
  usage: UsageView | null;
  down: boolean;
  /** The decide route's answer, by status. */
  decide: (body: { at: unknown; choice: string }) => number;
  /** Each floor read's `day`. */
  days: string[];
  decided: { at: unknown; choice: string }[];
  /** Check now's answer to the `kind` asked of, if any: a rejection
   *  answers 500 with its message; null is a hub without the route. */
  check: ((kind: string | null) => Promise<UsageChecks>) | null;
  /** What the person set aside, by need, as it asked then; `keepsAside`
   *  false is a hub without the routes. */
  aside: Map<string, { revision: string; why: AsideWhy }>;
  keepsAside: boolean;
  /** What it was asked to set aside or list again, in turn. */
  asides: { needs: unknown; why?: AsideWhy }[];
}

/** `h`'s floor less what was set aside, as a hub that keeps it serves it. */
const floorLess = (h: FakeHub, floor: FloorView): FloorView => {
  const why = (n: Need) => {
    const mark = h.aside.get(n.id);
    return mark && mark.revision === n.revision ? mark.why : null;
  };
  return { ...floor, needs: floor.needs?.filter((n) => !why(n)), setAside: floor.needs?.filter((n) => why(n) === "not_needed") };
};

export const fakeHub = (over: Partial<FakeHub> = {}): FakeHub => ({
  floor: view(),
  usage: null,
  down: false,
  decide: () => 204,
  days: [],
  decided: [],
  check: null,
  aside: new Map(),
  keepsAside: true,
  asides: [],
  ...over,
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** `fetch` for hubs at `http://<id>.test`. */
export const fakeFetch = (hubs: Record<string, FakeHub>) =>
  vi.fn(async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(input);
    const h = hubs[url.hostname.replace(/\.test$/, "")];
    if (!h || h.down) throw new TypeError("Failed to fetch");
    const route = `${init?.method ?? "GET"} ${url.pathname}`;
    if (route === "GET /api/desk/floor") {
      h.days.push(url.searchParams.get("day") ?? "");
      return h.floor ? json({ ...floorLess(h, h.floor), asOf: new Date().toISOString() }) : new Response("Not Found", { status: 404 });
    }
    if (route === "GET /api/desk/usage")
      return h.usage ? json({ ...h.usage, asOf: new Date().toISOString() }) : new Response("Not Found", { status: 404 });
    if (route === "POST /api/desk/usage/check")
      return h.check
        ? h.check(url.searchParams.get("kind")).then(
            (answer) => json(answer),
            (e: unknown) => json({ error: e instanceof Error ? e.message : String(e) }, 500),
          )
        : new Response("Not Found", { status: 404 });
    if (h.keepsAside && route === "POST /api/desk/needs/aside") {
      const body = JSON.parse(String(init?.body)) as { needs: { id: string; revision: string }[]; why: AsideWhy };
      h.asides.push(body);
      const outcomeOf = ({ id, revision }: { id: string; revision: string }) => {
        const need = h.floor?.needs.find((n) => n.id === id);
        return !need ? "gone" : toDecide(need) ? "not_offered" : need.revision !== revision ? "changed" : "aside";
      };
      const went = body.needs.map((n) => ({ id: n.id, outcome: outcomeOf(n) }));
      body.needs.forEach((n, i) => went[i]!.outcome === "aside" && h.aside.set(n.id, { revision: n.revision, why: body.why }));
      return json({ needs: went });
    }
    if (h.keepsAside && route === "POST /api/desk/needs/aside/undo") {
      const body = JSON.parse(String(init?.body)) as { needs: string[] };
      h.asides.push(body);
      body.needs.forEach((id) => h.aside.delete(id));
      return new Response(null, { status: 204 });
    }
    if (route === "POST /api/desk/needs/decide") {
      const body = JSON.parse(String(init?.body)) as { at: unknown; choice: string };
      h.decided.push(body);
      const status = h.decide(body);
      return status === 204 ? new Response(null, { status }) : json({ error: status === 409 ? "already_answered" : "not_yours" }, status);
    }
    return new Response("Not Found", { status: 404 });
  });
