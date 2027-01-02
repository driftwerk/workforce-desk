import { describe, expect, it } from "vitest";
import { findIn, hits, whyOf, type Findable } from "./find";
import type { Shown } from "./model";

const row = (name: string, more: Partial<Findable> = {}): Findable => ({ name, title: null, group: null, place: null, folder: null, was: null, ...more });
const marked = (q: string, text: string) => hits(q, text).map(([a, b]) => text.slice(a, b));

describe("finding a session", () => {
  const rows: Record<string, Findable> = {
    a: row("ACM-122", { title: "Invoice import", group: "Acme" }),
    b: row("docs", { title: "ACM-9 · Write the guide", group: "Acme", place: "devbox" }),
    c: row("acm-12", { title: "Nightly backup" }),
    d: row("globex-web", { folder: "~/work/acm-site" }),
  };
  const shown: Shown[] = [
    { id: "g1", name: "Acme", collapsed: true, items: ["a", "b"] },
    { id: "g2", name: "Empty", collapsed: false, items: [] },
    { id: "ungrouped", name: "Ungrouped", collapsed: false, items: ["c", "d"] },
  ];
  const find = (q: string) => findIn(q, shown, (k) => rows[k] ?? null);

  it("puts names first, whatever their case, and those that only mention it behind", () => {
    const f = find("ACM");
    expect(f.matches).toEqual(["a", "c"]);
    expect(f.more).toEqual(["b", "d"]);
    expect(f.sections).toEqual([
      { id: "g1", items: ["a"], of: 2 },
      { id: "ungrouped", items: ["c"], of: 2 },
    ]);
  });

  it("shows those that mention it when no name matches: by ticket, machine, folder or group", () => {
    expect(find("backup")).toMatchObject({ matches: ["c"], more: [] });
    expect(find("devbox").matches).toEqual(["b"]);
    expect(find("site").matches).toEqual(["d"]);
    expect(find("acme").matches).toEqual(["a", "b"]);
    expect(find("acm-999")).toMatchObject({ matches: [], more: [], sections: [], first: null });
  });

  it("starts on the row of exactly that name, without moving it", () => {
    expect(find("ACM-12")).toMatchObject({ matches: ["a", "c"], first: "c" });
    expect(find("ACM-1").first).toBe("a");
  });

  it("marks what matched, run together over punctuation, in the text's own characters", () => {
    expect(marked("vel-88", "VEL-88")).toEqual(["VEL-88"]);
    expect(marked("VEL-8", "VEL-88")).toEqual(["VEL-8"]);
    expect(marked("vel", "VEL-88")).toEqual(["VEL"]);
    expect(marked("back", "Restore a Backup, back to back")).toEqual(["Back", "back", "back"]);
    expect(marked("cafe", "Le Cafe\u0301 noir")).toEqual(["Cafe\u0301"]);
    expect(marked("el", "VEL-88")).toEqual([]);
    expect(marked("", "VEL-88")).toEqual([]);
  });

  it("says why a row is there only when the row doesn't show it", () => {
    expect(whyOf("acm", rows.a!, true)).toBeNull();
    expect(whyOf("import", rows.a!, true)).toBe("Invoice import");
    expect(whyOf("acme", rows.a!, true)).toBeNull();
    expect(whyOf("acme", rows.a!, false)).toBe("Acme");
    expect(whyOf("devbox", rows.b!, false)).toBeNull();
    expect(whyOf("site", rows.d!, true)).toBe("~/work/acm-site");
    expect(whyOf("old", row("new", { was: "old" }), true)).toBe("Was old");
  });
});
