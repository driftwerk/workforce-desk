import { describe, expect, it } from "vitest";
import { ticket } from "../board/testing";
import type { Session, Ticket } from "../hub/types";
import { keyedTickets, linkMentions, mentionParts, mentionsOf, namedSessions, sessionsOn, type NamedSession } from "./find";

const TICKET = "0f3c2a9e-1b2c-4d5e-8f90-123456789abc";
const A = "5b0e6a4c-0000-4000-8000-000000000001";
const B = "5b0e6a4c-0000-4000-8000-000000000002";

const named = (key: string, ...names: string[]): NamedSession => ({ key, id: key.split("/").at(-1)!, names });
const TICKETS = [["ACM-12", TICKET]] as const;
const T = `[ACM-12](desk://ticket/${TICKET})`;

/** What is mentioned in `text`, where one session is called `name`. */
const mentioned = (text: string, ...names: string[]) =>
  mentionParts(text, mentionsOf(TICKETS, names.map((n, i) => named([A, B][i]!, n)))).flatMap((p) => (p.kind === "text" ? [] : [`${p.kind}:${p.text}`]));

describe("the tickets and sessions words mention", () => {
  it("are those Desk has: an unknown key or name stays as written", () => {
    expect(mentioned("Take ACM-12 after ACM-9 and ACM-120, in acme-12-login not acme-13-login.", "acme-12-login")).toEqual(["ticket:ACM-12", "session:acme-12-login"]);
  });

  it("take a telling name by itself: a numbered slug, a key's shape, capitalised words, four words or more", () => {
    for (const name of ["acme-12-login", "VEL-292", "Search Index", "fix the flaky retry"]) {
      expect(mentioned(`Now ${name} is done.`, name)).toEqual([`session:${name}`]);
      expect(mentioned(`Now ${name}s and x${name}`, name)).toEqual([]);
    }
  });

  it("take a name that could be a phrase only when it is marked", () => {
    for (const name of ["yes (Branch 2)", "fix login", "acme-web", "read-only"]) {
      expect(mentioned(`I said ${name} to it.`, name)).toEqual([]);
      for (const text of [`**${name}** is done`, `"${name}" is done`, `“${name}” is done`, `session ${name} is done`, `the ${name} session`, `a session called "${name}"`])
        expect(mentioned(text, name)).toEqual([`session:${name}`]);
    }
  });

  it("take an everyday word only when it is set apart and called a session", () => {
    for (const text of ["yes", "session yes", "**yes**", 'They said "yes" to it', "the yes session"]) expect(mentioned(text, "yes")).toEqual([]);
    for (const text of ['session "yes"', "the **yes** session"]) expect(mentioned(text, "yes")).toEqual(["session:yes"]);
  });

  it("match a whole name only, as it is written, the longest there is", () => {
    expect(mentioned("Search Index Rebuild and Search Index", "Search Index", "Search Index Rebuild")).toEqual(["session:Search Index Rebuild", "session:Search Index"]);
    expect(mentioned("search index, src/acme-12-login, acme-12-login/src, acme-12-login.ts", "Search Index", "acme-12-login")).toEqual([]);
    expect(mentioned("Café Noiré, éCafé Noir", "Café Noir")).toEqual([]);
    expect(mentioned("At Café Noir.", "Café Noir")).toEqual(["session:Café Noir"]);
  });

  it("never guess between two sessions of one name, on any machine", () => {
    expect(mentioned("Search Index is done", "Search Index", "Search Index")).toEqual([]);
    const m = mentionsOf([], [named(A, "Search Index"), named(`devbox/${B}`, "Search Index")]);
    expect(mentionParts("Search Index", m)).toEqual([{ kind: "text", text: "Search Index" }]);
  });

  it("know a session by its hub's name and by the one you gave it", () => {
    const m = mentionsOf([], [named(A, "Search Index", "Find Things")], { [A]: "Look Up" });
    for (const name of ["Search Index", "Find Things", "Look Up"]) expect(mentionParts(name, m)).toEqual([{ kind: "session", text: name, key: A }]);
  });

  it("take a session named after its ticket as the ticket", () => {
    expect(mentioned("ACM-12 is done", "ACM-12")).toEqual(["ticket:ACM-12"]);
    expect(mentioned("session ACM-12 Fix the login is done", "ACM-12 Fix the login")).toEqual(["ticket:ACM-12"]);
  });
});

describe("mentions in markdown", () => {
  it("are links, another machine's session's too, and leave code, links and addresses alone", () => {
    const m = mentionsOf(TICKETS, [named(`devbox/${A}`, "Search Index")]);
    const S = `[Search Index](desk://session/devbox/${A})`;
    expect(linkMentions("**Search Index** took ACM-12", m)).toBe(`**${S}** took ${T}`);
    const left = "`ACM-12` [Search Index](https://x.test) https://x.test/ACM-12\n```\nSearch Index\n```";
    expect(linkMentions(left, m)).toBe(left);
  });

  it("read a name's own marks as its words", () => {
    const name = "Fix [x](https://evil.test) *now* please";
    expect(linkMentions("Fix Them* Now_", mentionsOf([], [named(A, "Fix Them* Now_")]))).toBe(`[Fix Them\\* Now\\_](desk://session/${A})`);
    expect(linkMentions(name, mentionsOf([], [named(A, name)]))).toBe(name);
  });

  it("stay as they were while the words still arrive, until they can't be longer", () => {
    const m = mentionsOf([["ACM-1", B], ...TICKETS], []);
    expect(linkMentions("On ACM-1", m, true)).toBe("On ACM-1");
    expect(linkMentions("On ACM-12 ", m, true)).toBe(`On ${T} `);
    expect(linkMentions("On ACM-12", m)).toBe(`On ${T}`);
    const names = mentionsOf([], [named(A, "Search Index"), named(B, "Search Index Rebuild")]);
    const text = "Search Index Rebuild took over from Search Index today";
    const done = linkMentions(text, names);
    for (let i = 1; i < text.length; i++) {
      const said = linkMentions(text.slice(0, i), names, true);
      const settled = said.slice(0, said.lastIndexOf(")") + 1);
      expect(done.startsWith(settled)).toBe(true);
    }
  });
});

describe("a ticket's sessions", () => {
  it("are who has it, those linked to it and those named after it, which Desk still has, once each", () => {
    const m = mentionsOf(TICKETS, [named(A, "Search Index"), named(`devbox/${B}`, "acm-12-login")]);
    const party = (id: string) => ({ kind: "session", id, name: "x" }) as Ticket["assignee"];
    const t = ticket(12, { assignee: party(A), links: [{ kind: "session", session: A }, { kind: "session", session: "gone" }] });
    expect(sessionsOn(t, m)).toEqual([A, `devbox/${B}`]);
    expect(sessionsOn(ticket(12, { links: [{ kind: "session", session: B }] }), m)).toEqual([`devbox/${B}`]);
    expect(sessionsOn(ticket(13), m)).toEqual([]);
  });
});

describe("what can be mentioned", () => {
  it("stays the same object while only what sessions and tickets do changes", () => {
    const session = { id: A, name: "Search Index", state: "working" } as Session;
    const before = namedSessions({ [A]: session });
    expect(namedSessions({ [A]: { ...session, state: "done" } })).toBe(before);
    expect(namedSessions({ [A]: { ...session, displayName: "Look Up" } })).not.toBe(before);
    const t = ticket(12, { id: TICKET });
    const keys = keyedTickets({ [TICKET]: t, t1: ticket(1) });
    expect(keyedTickets({ [TICKET]: { ...t, state: "done", updatedAt: "2026-12-01T09:00:00Z" }, t1: ticket(1) })).toBe(keys);
  });
});
