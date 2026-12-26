import { describe, expect, it } from "vitest";
import { columnsOpen, coversMain, LIST_MAX, LIST_MIN, layoutOf, MAIN_MIN, PANE_PX, stageMin } from "./layout";

// Where the view sits: folded, beside main, or in main's place.

describe("layoutOf", () => {
  const at = (window: number, picked: boolean, open = true) => layoutOf({ open, picked, window, side: 280 });

  it("folds to the bar while closed, whatever the width", () => {
    expect(at(1440, true, false)).toEqual({ kind: "closed" });
    expect(at(700, false, false)).toEqual({ kind: "closed" });
  });

  it("lists beside main, as wide as main's least width lets it", () => {
    expect(at(1440, false)).toEqual({ kind: "beside", list: LIST_MAX, pane: false });
    expect(layoutOf({ open: true, picked: false, window: 1200, side: 420 })).toEqual({ kind: "beside", list: 1200 - 420 - MAIN_MIN, pane: false });
  });

  it("keeps main beside the open thread while there is room, else covers it", () => {
    expect(at(1800, true)).toEqual({ kind: "beside", list: LIST_MAX, pane: true });
    expect(at(280 + LIST_MIN + PANE_PX + MAIN_MIN, true)).toEqual({ kind: "beside", list: LIST_MIN, pane: true });
    expect(at(1300, true)).toEqual({ kind: "over", list: LIST_MAX });
    expect(layoutOf({ open: true, picked: true, window: 1200, side: 420 })).toEqual({ kind: "over", list: 1200 - 420 - MAIN_MIN });
  });

  it("takes main's place alone in a narrow window", () => {
    expect(at(800, true)).toEqual({ kind: "alone", pane: true });
    expect(at(800, false)).toEqual({ kind: "alone", pane: false });
  });

  it("never narrows the list below its least width, taking main's place instead", () => {
    expect(layoutOf({ open: true, picked: false, window: 1100, side: 400 })).toEqual({ kind: "beside", list: LIST_MIN, pane: false });
    expect(layoutOf({ open: true, picked: false, window: 1100, side: 600 })).toEqual({ kind: "alone", pane: false });
    expect(layoutOf({ open: true, picked: true, window: 1100, side: 600 })).toEqual({ kind: "alone", pane: true });
  });

  it("says when main is out of sight", () => {
    expect([at(1440, false), at(1300, true), at(800, false), at(1440, true, false)].map(coversMain)).toEqual([false, true, true, false]);
  });

  it("leaves the columns open on the right their least width, else covers them", () => {
    const open = (picked: boolean, window: number) => layoutOf({ open: true, picked, window, side: 280, columns: 1 });
    expect(open(false, 1440)).toEqual({ kind: "beside", list: 1440 - 280 - stageMin(1), pane: false });
    expect(open(true, 1440)).toEqual({ kind: "over", list: LIST_MAX });
    expect(open(true, 280 + LIST_MIN + PANE_PX + stageMin(1))).toEqual({ kind: "beside", list: LIST_MIN, pane: true });
    expect(layoutOf({ open: true, picked: false, window: 1100, side: 280, columns: 2 })).toEqual({ kind: "alone", pane: false });
    expect(stageMin(0)).toBe(MAIN_MIN);
  });
});

describe("columnsOpen", () => {
  const none = { roomThread: null, dmThread: null, agent: null, search: false, ledger: false, ticket: null, talk: null, session: null };
  it("names each column by what is open in it", () => {
    expect(columnsOpen(none)).toEqual([]);
    expect(columnsOpen({ ...none, dmThread: { agent: "h/kestrel", parent: "p" }, ticket: "T-1", session: "s 1" })).toEqual(["thread:dm:h/kestrel#p", "ticket:T-1", "session:s 1"]);
    expect(columnsOpen({ ...none, ticket: "T-2" })).not.toEqual(columnsOpen({ ...none, ticket: "T-1" }));
  });
});
