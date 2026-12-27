import { describe, expect, it } from "vitest";
import type { Room, RoomMessage, Session } from "../hub/types";
import { groupRows, unreadRows, type RowSources } from "./rows";

const at = (min: number) => new Date(Date.UTC(2026, 9, 30, 9, min)).toISOString();
const room = { id: "r1", slug: "atlas-launch", name: "Atlas launch", members: [], defaultMember: null, createdAt: "", updatedAt: "" } as Room;
const parent = { id: "t1", roomId: "r1", threadId: null, author: "you", content: "Which branch?\nmore", hop: 0, createdAt: "" } as RoomMessage;
const base: RowSources = {
  local: {
    floor: at(0),
    rooms: [{ roomId: "r1", main: { count: 2, forYou: 0, first: "m1", lastAt: at(5) }, threads: [{ parent, unread: { count: 1, forYou: 1, first: "m9", lastAt: at(3) } }] }],
    sessions: [{ id: "s1", since: at(8), urgency: "forYou" }],
    activity: { count: 4, lastAt: at(9) },
    brief: at(1),
    update: { at: at(0), message: "1.3.0" },
  },
  dms: { "dw/allan": { count: 3, for_you: 2, first: "d1", last: { at: at(7), message_id: "d3" }, capped: false } },
  rooms: { r1: room },
  roster: [{ hubId: "dw", id: "allan", name: "Allan", model: null, provider: null, isDefault: false }],
  hubs: [{ id: "dw", label: "Atlas", url: "", local: false, revision: "" }],
  sessions: { s1: { id: "s1", name: "acme-web", state: "done" } as Session },
  sessionNames: {},
  timelines: {},
  brief: { text: "Morning summary\nAll green.", at: at(1), by: { id: "desk", name: "Desk" } },
  ready: "1.4.0",
  readyAt: at(2),
};

describe("the Unread page's rows", () => {
  it("lists what's for you first, newest first, then what's only new", () => {
    expect(unreadRows(base).map((r) => [r.key, r.urgency, r.count])).toEqual([
      ["session:s1", "forYou", 1],
      ["dm:dw/allan", "forYou", 2],
      ["thread:r1/t1", "forYou", 1],
      ["brief", "forYou", 1],
      ["room:r1", "new", 2],
      ["update", "new", 0],
    ]);
  });

  it("says what each place is and opens it at its first unread item", () => {
    const rows = Object.fromEntries(unreadRows(base).map((r) => [r.key, r]));
    expect(rows["thread:r1/t1"]).toMatchObject({ title: "Which branch?", where: "Thread in Atlas launch", line: "1 new reply", open: { kind: "room", threadId: "t1", messageId: "m9" } });
    expect(rows["dm:dw/allan"]).toMatchObject({ title: "Allan", where: "DM · Atlas", line: "3 new messages from Allan", read: { at: at(7), message: "d3" } });
    expect(rows["room:r1"]).toMatchObject({ title: "Atlas launch", where: "Room", line: "2 new messages", mark: { kind: "room" } });
    expect(rows.brief).toMatchObject({ title: "Desk report", line: "Morning summary" });
    expect(rows.update).toMatchObject({ title: "Desk 1.4.0 is ready", version: "1.4.0", read: { message: "1.4.0" } });
    expect(rows["session:s1"]).toMatchObject({ title: "acme-web", where: "Session · finished", line: "Finished, ready for you to look over.", unread: { message: null } });
  });

  it("says the report is from the boss by its name now, a rename's at once", () => {
    const local = { id: "local", label: "This computer", url: "", local: true, revision: "" };
    const robin = { hubId: "local", id: "desk", name: "Robin", model: null, provider: null, isDefault: true };
    const where = (over: Partial<RowSources>) => unreadRows({ ...base, hubs: [...(base.hubs ?? []), local], ...over }).find((r) => r.key === "brief")!.where;
    expect(where({})).toBe("From Desk");
    expect(where({ roster: [...base.roster, robin] })).toBe("From Robin");
    expect(where({ roster: [...base.roster, { ...robin, name: "Desk" }], brief: { ...base.brief!, by: { id: "desk", name: "Robin" } } })).toBe("From Desk");
  });

  it("opens the report in the overseer's DM, where it's read and answered", () => {
    const local = { id: "local", label: "This computer", url: "", local: true, revision: "" };
    const brief = (over: Partial<RowSources>) => unreadRows({ ...base, ...over }).find((r) => r.key === "brief")!;
    expect(brief({ hubs: [...(base.hubs ?? []), local], brief: { ...base.brief!, by: { id: "desk", name: "Desk" } } }).open).toEqual({ kind: "agent", key: "local/desk" });
    expect(brief({ hubs: (base.hubs ?? []).filter((h) => !h.local) }).open).toBeNull();
  });

  it("leaves out an update already seen", () => {
    expect(unreadRows({ ...base, ready: "1.3.0" }).some((r) => r.key === "update")).toBe(false);
  });

  it("says who and what in words, never an id", () => {
    const uuid = "6f1c2a4e-0b7d-4c55-9a51-3d2e8f9b1c07";
    const first = { id: "m1", roomId: "r1", threadId: null, author: "dw/allan", content: "**Draft** is up", hop: 0, createdAt: at(4) } as RoomMessage;
    const rows = unreadRows({
      ...base,
      dms: { [`dw/${uuid}`]: { count: 1, for_you: 1, first: "x", last: { at: at(7), message_id: "x" }, capped: false } },
      timelines: { r1: [first] },
    });
    const byKey = Object.fromEntries(rows.map((r) => [r.key, r]));
    expect(byKey[`dm:dw/${uuid}`]).toMatchObject({ title: "An agent on Atlas", line: "1 new message from an agent" });
    expect(byKey["room:r1"]).toMatchObject({ line: "Allan: Draft is up", mark: { kind: "member", member: "dw/allan", name: "Allan" } });
    for (const r of rows) expect(`${r.title} ${r.where} ${r.line}`).not.toMatch(uuid);
  });

  it("puts a room's timeline and threads together, where the first of them stands", () => {
    const groups = groupRows(unreadRows(base), { r1: room });
    expect(groups.map((g) => [g.key, g.rows.map((r) => r.key)])).toEqual([
      ["session:s1", ["session:s1"]],
      ["dm:dw/allan", ["dm:dw/allan"]],
      ["group:r1", ["thread:r1/t1", "room:r1"]],
      ["brief", ["brief"]],
      ["update", ["update"]],
    ]);
    expect(groups[2]!.room).toBe(room);
  });
});

describe("DM threads in the Unread page", () => {
  const thread = (unread: number) => ({
    ref: { kind: "dm" as const, hub: "dw", agent: "kestrel", parent: "p1" },
    key: "dw/kestrel#p1",
    name: "Release notes",
    line: "Release notes",
    reading: false,
    who: "Kestrel",
    snippet: "Draft is in the folder",
    lastAt: at(6),
    replies: 4,
    mark: null,
    origin: "dm" as const,
    where: "Kestrel’s DM",
    unread,
    mine: true,
    helper: null,
    paused: null,
  });

  it("lists those with something unread, opening them in the Threads view", () => {
    const rows = unreadRows({ ...base, threads: [thread(2), { ...thread(0), key: "x", ref: { ...thread(0).ref, parent: "p2" } }] }).filter((r) => r.place.kind === "dm-thread");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ key: "dm-thread:dw/kestrel/p1", count: 2, title: "Release notes", where: "Thread · Kestrel’s DM", open: { kind: "thread", ref: { parent: "p1" } } });
  });
});
