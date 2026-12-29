import { describe, expect, it } from "vitest";
import { BAR_PX, columnsOpen, coversMain, crowded, LIST_MAX, LIST_MIN, layoutOf, MAIN_MIN, stageMin } from "./layout";

// Where the list sits: folded, on the right of main and the columns beside
// it (the thread open among them), put by for the thread, or in their place.

describe("layoutOf", () => {
  const at = (window: number, columns = 0, open = true, thread = false) => layoutOf({ open, window, side: 280, columns, thread });

  it("folds to the bar while closed, whatever the width", () => {
    expect(at(1440, 1, false)).toEqual({ kind: "closed" });
    expect(at(700, 0, false)).toEqual({ kind: "closed" });
  });

  it("lists beside main, as wide as main's least width lets it", () => {
    expect(at(1440)).toEqual({ kind: "beside", list: LIST_MAX });
    expect(layoutOf({ open: true, window: 1200, side: 420 })).toEqual({ kind: "beside", list: 1200 - 420 - MAIN_MIN });
  });

  it("lists at its narrowest beside the columns and main while they fit, else takes their place", () => {
    expect(at(1440, 1)).toEqual({ kind: "beside", list: LIST_MIN });
    expect(at(280 + LIST_MIN + stageMin(1), 1)).toEqual({ kind: "beside", list: LIST_MIN });
    expect(at(280 + LIST_MIN + stageMin(1) - 1, 1)).toEqual({ kind: "alone" });
    expect(at(1440, 2)).toEqual({ kind: "alone" });
  });

  it("puts the list by for the thread open where they don't both fit, the thread showing in its place", () => {
    expect(at(280 + LIST_MIN + stageMin(1), 1, true, true)).toEqual({ kind: "beside", list: LIST_MIN });
    expect(at(280 + LIST_MIN + stageMin(1) - 1, 1, true, true)).toEqual({ kind: "swapped" });
    expect(at(1440, 2, true, true)).toEqual({ kind: "swapped" });
    expect(at(1100, 1, true, true)).toEqual({ kind: "swapped" });
  });

  it("puts the list by only where the stage holds main and the thread beside the bar it folds to", () => {
    const side = 400;
    const swaps = (window: number) => layoutOf({ open: true, window, side, columns: 1, thread: true }).kind;
    expect(swaps(side + stageMin(1) + BAR_PX)).toBe("swapped");
    expect(swaps(side + stageMin(1) + BAR_PX - 1)).toBe("alone");
  });

  it("takes the place of main and its columns where it wouldn't fit even without the thread", () => {
    expect(at(280 + LIST_MIN + stageMin(1) - 1, 2, true, true)).toEqual({ kind: "alone" });
    expect(at(1200, 2, true, true)).toEqual({ kind: "alone" });
  });

  it("covers main in a narrow window even with a thread open, and folds whatever is open", () => {
    expect(at(1099, 1, true, true)).toEqual({ kind: "alone" });
    expect(at(1200, 1, false, true)).toEqual({ kind: "closed" });
  });

  it("takes main's place in a narrow window", () => {
    expect(at(800)).toEqual({ kind: "alone" });
    expect(at(800, 1)).toEqual({ kind: "alone" });
    expect(layoutOf({ open: true, window: 1099, side: 0 })).toEqual({ kind: "alone" });
  });

  it("never narrows the list below its least width, taking main's place instead", () => {
    expect(layoutOf({ open: true, window: 1100, side: 400 })).toEqual({ kind: "beside", list: LIST_MIN });
    expect(layoutOf({ open: true, window: 1100, side: 600 })).toEqual({ kind: "alone" });
  });

  it("says when main is out of sight", () => {
    expect([at(1440), at(1440, 2), at(800), at(1440, 1, false), at(1200, 1, true, true)].map(coversMain)).toEqual([false, true, true, false, false]);
  });

  it("knows the least room main and its columns take", () => {
    expect(stageMin(0)).toBe(MAIN_MIN);
    expect(stageMin(2)).toBeGreaterThan(stageMin(1));
  });
});

describe("crowded", () => {
  const at = (window: number, columns = 1, bar = false) => crowded({ window, side: 260, columns, bar });
  it("is a window where the columns open would leave main less than its least", () => {
    expect(at(800)).toBe(true);
    expect(at(260 + stageMin(1) - 1)).toBe(true);
    expect(at(260 + stageMin(1))).toBe(false);
    expect(at(1100)).toBe(false);
    expect(at(1200, 2)).toBe(true);
    expect(at(260 + stageMin(2), 2)).toBe(false);
  });

  it("counts the folded view's bar, so main keeps its least beside it", () => {
    expect(at(260 + stageMin(1), 1, true)).toBe(true);
    expect(at(260 + stageMin(1) + BAR_PX, 1, true)).toBe(false);
    expect(at(260 + stageMin(2) + BAR_PX - 1, 2, true)).toBe(true);
  });

  it("weighs a thread about to open as one column", () => {
    expect(at(260 + stageMin(1) - 1, 0)).toBe(true);
  });
});

describe("columnsOpen", () => {
  const none = { thread: null, roomThread: null, dmThread: null, agent: null, search: false, ledger: false, ticket: null, talk: null, session: null };
  it("names each column by what is open in it, the thread open among them", () => {
    expect(columnsOpen(none)).toEqual([]);
    expect(columnsOpen({ ...none, dmThread: { agent: "h/kestrel", parent: "p" }, ticket: "T-1", session: "s 1" })).toEqual(["thread:dm:h/kestrel#p", "ticket:T-1", "session:s 1"]);
    expect(columnsOpen({ ...none, thread: { kind: "room", room: "r", thread: "t" } })).toEqual(["thread:room:r/t"]);
    expect(columnsOpen({ ...none, thread: { kind: "dm", hub: "h", agent: "a", parent: "p" } })).not.toEqual(columnsOpen({ ...none, thread: { kind: "dm", hub: "h", agent: "a", parent: "q" } }));
    expect(columnsOpen({ ...none, ticket: "T-2" })).not.toEqual(columnsOpen({ ...none, ticket: "T-1" }));
  });
});
