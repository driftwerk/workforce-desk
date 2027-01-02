import { describe, expect, it } from "vitest";
import { ticketIndex, ticketOfSession } from "./store";
import type { Ticket } from "../hub/types";
import { API, WEB, ticket } from "./testing";

describe("the tickets' index", () => {
  it("gives each session its open ticket (given to it before linked to it, newest first) and each key its ticket, worked out once", () => {
    const tickets = {
      t1: ticket(1, { state: "doing", assignee: WEB, updatedAt: "2026-11-05T10:00:00Z" }),
      t2: ticket(2, { state: "review", assignee: WEB, updatedAt: "2026-11-05T11:00:00Z" }),
      t3: ticket(3, { state: "done", assignee: API, updatedAt: "2026-11-05T12:00:00Z" }),
      t4: ticket(4, { state: "todo", links: [{ kind: "session", session: API.id }, { kind: "session", session: WEB.id }] }),
    };
    const index = ticketIndex(tickets);
    expect(index.bySession.get(WEB.id)?.id).toBe("t2");
    expect(index.bySession.get(API.id)?.id).toBe("t4");
    expect(index.byKey.get("ACM-3")?.id).toBe("t3");
    expect(ticketIndex(tickets)).toBe(index);
    expect(ticketOfSession({ ...tickets }, "nobody")).toBeNull();
  });

  it("has no ticket for a key two boards use for different work, and the newest for one issue on both", () => {
    const issue = (url: string) => ({ system: "jira", key: "ACM-7", url }) as Ticket["external"];
    const older = { updatedAt: "2026-11-05T10:00:00Z" };
    const newer = { updatedAt: "2026-11-05T11:00:00Z" };
    const two = (a: Partial<Ticket>, b: Partial<Ticket>) => ticketIndex({ a: ticket(7, { id: "a", ...older, ...a }), b: ticket(7, { id: "b", board: "b-other", ...newer, ...b }) }).byKey.get("ACM-7")?.id;
    expect(two({}, {})).toBeUndefined();
    expect(two({ external: issue("https://one.example/browse/ACM-7") }, { external: issue("https://two.example/browse/ACM-7") })).toBeUndefined();
    expect(two({ external: issue("https://one.example/browse/ACM-7") }, {})).toBeUndefined();
    expect(two({ external: issue("https://one.example/browse/ACM-7") }, { external: issue("https://one.example/browse/ACM-7") })).toBe("b");
  });
});
