import { describe, expect, it, vi } from "vitest";
import type { PlanReading } from "../hub/types";
import type { DeskStateStore } from "../restore/store";
import { barsOf, moveInTopBar, placed, sanitize, setTopBarPercent, setTopBarSide, shortLabel, showInTopBar, showLimit, TOP_BAR_KEY, widgets, type Account, type TopBarUi } from "./topBar";

vi.mock("@tauri-apps/plugin-notification", () => ({}));
vi.mock("../platform", () => ({
  onNativeState: vi.fn(() => Promise.resolve(() => {})),
  subscribe: vi.fn(() => () => {}),
  stateLoad: vi.fn(),
  statePut: vi.fn(),
  stateRemove: vi.fn(),
  stateSynced: vi.fn(),
  stateAdopt: vi.fn(),
  stateFlush: vi.fn(),
}));

/** Only what the top bar's writers use of Desk's store. */
const fakeStore = (initial?: unknown) => {
  let value: unknown = initial;
  const store = {
    get: (key: string) => (key === TOP_BAR_KEY ? value : undefined),
    set: (key: string, v: unknown) => {
      if (key === TOP_BAR_KEY) value = v;
    },
    subscribe: () => () => {},
  };
  return { store: store as unknown as DeskStateStore, now: () => sanitize(value) };
};

const NOW = Date.parse("2026-12-16T12:00:00Z");
const HOUR = 3_600_000;

const reading = (windows: [minutes: number, used: number][]): PlanReading => ({
  kind: "claude",
  where: "mac",
  account: null,
  plan: "max",
  observedAt: new Date(NOW - 60_000).toISOString(),
  windows: windows.map(([minutes, usedPercent]) => ({ minutes, usedPercent, resetsAt: new Date(NOW + 2 * HOUR).toISOString() })),
});

const account = (key: string, windows: [number, number][]): Account => ({ key, name: key, sub: "Claude · Max", reading: reading(windows) });

describe("sanitize", () => {
  it("keeps what can be read and drops the rest", () => {
    expect(sanitize(null)).toEqual({ items: [], percent: true });
    expect(
      sanitize({
        items: [{ key: "a", side: "right", hidden: [300, "x"] }, { key: "a" }, { side: "left" }, { key: "b", side: "middle" }],
        percent: false,
      }),
    ).toEqual({
      items: [
        { key: "a", side: "right", hidden: [300] },
        { key: "b", side: "left", hidden: [] },
      ],
      percent: false,
    });
  });

  it("keeps one place for this computer's card of a kind, whichever of its keys put it there", () => {
    expect(
      sanitize({ items: [{ key: "chatgpt@none", side: "right" }, { key: "claude@out" }, { key: "chatgpt@computer" }, { key: "chatgpt@out" }, { key: "chatgpt@agents" }] }).items.map(
        (i) => [i.key, i.side],
      ),
    ).toEqual([
      ["chatgpt@none", "right"],
      ["claude@out", "left"],
      ["chatgpt@agents", "left"],
    ]);
  });
});

describe("the writers", () => {
  it("adds an account on the left, last, once, and takes it away", () => {
    const s = fakeStore();
    showInTopBar("a", true, [], s.store);
    showInTopBar("b", true, [], s.store);
    showInTopBar("a", true, [], s.store);
    expect(s.now().items.map((i) => [i.key, i.side])).toEqual([
      ["a", "left"],
      ["b", "left"],
    ]);
    showInTopBar("a", false, [], s.store);
    expect(s.now().items.map((i) => i.key)).toEqual(["b"]);
  });

  it("shows this computer's card once whichever key it had when put there, and takes away every item standing for it", () => {
    const here = [account("chatgpt@computer", [[300, 10]])];
    const s = fakeStore({ items: [{ key: "chatgpt@none", side: "right" }] });
    showInTopBar("chatgpt@computer", true, here, s.store);
    expect(s.now().items).toEqual([{ key: "chatgpt@none", side: "right", hidden: [] }]);
    showInTopBar("chatgpt@computer", false, here, s.store);
    expect(s.now().items).toEqual([]);
    const agents = [account("chatgpt@agents", [[300, 40]])];
    const both = fakeStore({ items: [{ key: "chatgpt@out" }, { key: "b" }, { key: "chatgpt@agents" }] });
    showInTopBar("chatgpt@agents", false, agents, both.store);
    expect(both.now().items.map((i) => i.key)).toEqual(["b"]);
  });

  it("moves an account one place, never past either end", () => {
    const s = fakeStore({ items: [{ key: "a" }, { key: "b" }, { key: "c" }] });
    const abc = ["a", "b", "c"].map((k) => account(k, [[300, 10]]));
    moveInTopBar("c", -1, abc, s.store);
    expect(s.now().items.map((i) => i.key)).toEqual(["a", "c", "b"]);
    moveInTopBar("a", -1, abc, s.store);
    moveInTopBar("b", 1, abc, s.store);
    expect(s.now().items.map((i) => i.key)).toEqual(["a", "c", "b"]);
  });

  it("moves past an item whose card isn't shown, leaving it where it was", () => {
    const s = fakeStore({ items: [{ key: "chatgpt@none" }, { key: "gone" }, { key: "chatgpt@agents" }, { key: "b" }] });
    const shown = [account("chatgpt@agents", [[300, 10]]), account("b", [[300, 10]])];
    moveInTopBar("b", -1, shown, s.store);
    expect(s.now().items.map((i) => i.key)).toEqual(["b", "gone", "chatgpt@agents", "chatgpt@none"]);
    moveInTopBar("chatgpt@agents", 1, shown, s.store);
    expect(s.now().items.map((i) => i.key)).toEqual(["b", "gone", "chatgpt@agents", "chatgpt@none"]);
  });

  it("sets the side, the limits shown and the percentages", () => {
    const s = fakeStore({ items: [{ key: "a" }] });
    setTopBarSide("a", "right", s.store);
    showLimit("a", 300, false, s.store);
    showLimit("a", 300, false, s.store);
    setTopBarPercent(false, s.store);
    expect(s.now()).toEqual({ items: [{ key: "a", side: "right", hidden: [300] }], percent: false });
    showLimit("a", 300, true, s.store);
    expect(s.now().items[0]?.hidden).toEqual([]);
  });
});

describe("widgets", () => {
  const ui = (items: TopBarUi["items"]): TopBarUi => ({ items, percent: true });

  it("puts each account on its side, in order, with the limits its plan reports", () => {
    const accounts = [account("apple", [[10_080, 71]]), account("star", [[10_080, 92]]), account("gmail", [[300, 12], [10_080, 48]])];
    const out = widgets(
      ui([
        { key: "gmail", side: "right", hidden: [] },
        { key: "star", side: "left", hidden: [] },
        { key: "apple", side: "left", hidden: [] },
      ]),
      accounts,
      NOW,
    );
    expect(out.left.map((w) => w.key)).toEqual(["star", "apple"]);
    expect(out.right.map((w) => w.bars.map((b) => [b.minutes, b.used, b.level]))).toEqual([
      [
        [300, 12, "ok"],
        [10_080, 48, "ok"],
      ],
    ]);
    expect(out.left.map((w) => w.bars[0]?.level)).toEqual(["full", "high"]);
  });

  it("leaves out the limits the person hid and an account with none left, and shows one with no reading yet as waiting", () => {
    const none: Account = { key: "none", name: "none", sub: "", reading: null };
    const out = widgets(
      ui([
        { key: "a", side: "left", hidden: [300] },
        { key: "b", side: "left", hidden: [10_080] },
        { key: "none", side: "left", hidden: [] },
        { key: "gone", side: "left", hidden: [] },
      ]),
      [account("a", [[300, 50], [10_080, 20]]), account("b", [[10_080, 20]]), none],
      NOW,
    );
    expect(out.left.map((w) => [w.key, w.bars.map((b) => b.minutes)])).toEqual([
      ["a", [10_080]],
      ["none", []],
    ]);
  });

  it("shows the card that took the place of a stand-in the person put there", () => {
    const out = widgets(ui([{ key: "chatgpt@out", side: "left", hidden: [] }]), [account("claude@agents", [[300, 5]]), account("chatgpt@agents", [[300, 40]])], NOW);
    expect(out.left.map((w) => [w.key, w.bars.map((b) => b.used)])).toEqual([["chatgpt@agents", [40]]]);
    const both = widgets(ui([{ key: "chatgpt@out", side: "left", hidden: [] }]), [account("chatgpt@agents", [[300, 40]]), account("chatgpt@computer", [[300, 10]])], NOW);
    expect(both.left.map((w) => w.key)).toEqual(["chatgpt@computer"]);
  });

  it("shows this computer's card put there by its read key while it waits for a reading", () => {
    const waiting: Account = { key: "chatgpt@none", name: "ChatGPT", sub: "", reading: null };
    expect(widgets(ui([{ key: "chatgpt@computer", side: "left", hidden: [] }]), [waiting], NOW).left.map((w) => w.key)).toEqual(["chatgpt@none"]);
  });

  it("shows a card once when two items stand for it, as the first says", () => {
    const items = ui([
      { key: "chatgpt@none", side: "right", hidden: [] },
      { key: "chatgpt@agents", side: "left", hidden: [] },
    ]);
    const agents = [account("chatgpt@agents", [[300, 40]])];
    expect(placed(items, agents).map((p) => [p.item.key, p.account.key])).toEqual([["chatgpt@none", "chatgpt@agents"]]);
    const out = widgets(items, agents, NOW);
    expect([out.left.length, out.right.map((w) => w.key)]).toEqual([0, ["chatgpt@agents"]]);
  });

  it("counts a reading from before its limit reset as nothing used", () => {
    const r = reading([[300, 80]]);
    const before = { ...r, windows: [{ minutes: 300, usedPercent: 80, resetsAt: new Date(NOW - HOUR).toISOString() }] };
    expect(barsOf(before, NOW)[0]).toMatchObject({ used: 0, reset: true, level: "ok" });
  });
});

it("says a limit's length short", () => {
  expect([300, 10_080, 2880, 90].map(shortLabel)).toEqual(["5h", "wk", "2d", "90m"]);
});
