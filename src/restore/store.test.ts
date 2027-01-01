import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HubError, stateRows } from "../hub/client";
import { fakeFile, fakeHub } from "./testing";
import { DeskStateStore, STATE_PREFIXES } from "./store";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("Desk's state store", () => {
  it("keeps a change in the file at once and sends it to the hub after the debounce", async () => {
    const file = fakeFile();
    const hub = fakeHub();
    const s = new DeskStateStore(file);
    await s.load();
    await s.connect(hub);
    s.set("ui.main", { view: "rooms" });
    s.set("ui.main", { view: "floor" });
    expect(file.put).toHaveBeenLastCalledWith("ui.main", { view: "floor" });
    expect(hub.put).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(299);
    expect(hub.put).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(hub.put).toHaveBeenCalledTimes(1);
    expect(hub.kept.get("ui.main")?.value).toEqual({ view: "floor" });
    expect(file.entries["ui.main"]).toMatchObject({ dirty: false, updatedAt: "t01" });
  });

  it("an unchanged value is no change", async () => {
    const file = fakeFile();
    const s = new DeskStateStore(file);
    s.set("ui.main", { a: 1, b: 2 });
    s.set("ui.main", { b: 2, a: 1 });
    expect(file.put).toHaveBeenCalledTimes(1);
  });

  it("flushing sends what's waiting and writes the file without waiting for the debounce", async () => {
    const file = fakeFile();
    const hub = fakeHub();
    const s = new DeskStateStore(file);
    await s.connect(hub);
    s.set("ui.main", { view: "rooms" });
    await s.flush();
    expect(hub.kept.get("ui.main")?.value).toEqual({ view: "rooms" });
    expect(file.flushes).toBe(1);
  });

  it("says when a value that must outlive Desk couldn't be written", async () => {
    const file = fakeFile();
    const s = new DeskStateStore(file);
    await s.load();
    await s.setWritten("ui.main", { view: "rooms" });
    expect(file.entries["ui.main"]).toMatchObject({ value: { view: "rooms" } });
    expect(file.flushes).toBe(1);
    const full = new DeskStateStore({ ...file, flush: () => Promise.reject(new Error("disk full")) });
    await expect(full.setWritten("ui.main", { view: "floor" })).rejects.toThrow("disk full");
  });

  it("keeps what it remembers of workspaces' keys in the file alone, whatever an older window's copy or the hub says", async () => {
    const KEY = "hub.key.far";
    const old = { by: "desk", spent: false };
    const now = { by: "person", spent: true };
    // Unsent in the file, as everything first is.
    const file = fakeFile({ [KEY]: { value: old, updatedAt: null, dirty: true }, "ui.main": { value: 1, updatedAt: null, dirty: true } });
    const hub = fakeHub({ "hub.key.box": old });
    const [main, grid] = [new DeskStateStore(file), new DeskStateStore(file)];
    STATE_PREFIXES.add("hub.");
    try {
      await main.load();
      await grid.load();
      await main.connect(hub);
      main.set(KEY, now);
      await main.flush();
      await grid.connect(hub);
      await grid.flush();
      await main.connect(hub);
      await main.heard(KEY, old);
      main.remove("hub.key.gone");
      await main.flush();
      expect(hub.kept.get("ui.main")?.value).toBe(1);
      expect([...hub.kept.keys()].filter((k) => k.startsWith("hub.key."))).toEqual(["hub.key.box"]);
      expect(main.get(KEY)).toEqual(now);
      expect(main.get("hub.key.box")).toBeUndefined();
      expect(file.entries[KEY]?.value).toEqual(now);
    } finally {
      STATE_PREFIXES.delete("hub.");
    }
  });

  it("with a hub that has no state store, everything stays in the file", async () => {
    {
      const missing = true;
      const file = fakeFile();
      const hub = fakeHub({}, missing);
      const s = new DeskStateStore(file);
      await s.connect(hub);
      expect(s.hubHas).toBe("no");
      s.set("ui.main", { view: "rooms" });
      await vi.advanceTimersByTimeAsync(400);
      expect(hub.put).not.toHaveBeenCalled();
      expect(file.entries["ui.main"]).toMatchObject({ value: { view: "rooms" }, dirty: true });
    }
  });

  it("a hub that answers with its web page has no state store", () => {
    expect(() => stateRows("<!doctype html>")).toThrow(HubError);
    expect(() => stateRows({ error: "not found" })).toThrow(HubError);
    expect(stateRows({ entries: [{ key: "ui.main", value: 1, updatedAt: "t" }] })).toEqual([
      { key: "ui.main", value: 1, updatedAt: "t" },
    ]);
    expect(stateRows([{ key: "k", value: null, updated_at: "u" }])).toEqual([{ key: "k", value: null, updatedAt: "u" }]);
    // The hub has a store but rows Desk can't read (keys without values): said, not empty.
    expect(() => stateRows([{ key: "k", updatedAt: "u" }])).toThrow(/can't read/);
  });

  it("once the hub has a state store, the file's contents move to it, and the hub's own keys come back", async () => {
    const file = fakeFile({
      "ui.main": { value: { view: "rooms", room: "r1" }, dirty: true },
      "window.main.abc": { value: { x: 1 }, dirty: true },
    });
    const s = new DeskStateStore(file);
    await s.load();
    // Before the hub has the route.
    await s.connect(fakeHub({}, true));
    expect(s.hubHas).toBe("no");
    // The hub restarts with it, keeping a frame from another arrangement.
    const hub = fakeHub({ "window.main.def": { x: 9 } });
    const heard = vi.fn();
    s.subscribe("window.", heard);
    await s.connect(hub);
    expect(s.hubHas).toBe("yes");
    expect(hub.kept.get("ui.main")?.value).toEqual({ view: "rooms", room: "r1" });
    expect(hub.kept.get("window.main.abc")?.value).toEqual({ x: 1 });
    expect(file.entries["ui.main"]?.dirty).toBe(false);
    expect(file.entries["window.main.def"]).toMatchObject({ value: { x: 9 }, dirty: false });
    expect(heard).toHaveBeenCalledWith("window.main.def", { x: 9 }, "hub");
    expect(s.list("window.main.").map((e) => e.key)).toEqual(["window.main.abc", "window.main.def"]);
  });

  it("a key changed here and not yet on the hub is never replaced by the hub's older value", async () => {
    const file = fakeFile({ "ui.main": { value: { view: "floor" }, dirty: false, updatedAt: "t0" } });
    const s = new DeskStateStore(file);
    await s.load();
    s.set("ui.main", { view: "rooms" });
    const hub = fakeHub({ "ui.main": { view: "floor" } });
    const watcher = vi.fn();
    s.watch("ui.main", watcher);
    await s.connect(hub);
    expect(s.get("ui.main")).toEqual({ view: "rooms" });
    expect(hub.kept.get("ui.main")?.value).toEqual({ view: "rooms" });
    expect(watcher).not.toHaveBeenCalled();
  });

  it("the hub's announcement of its own copy of a change made here changes nothing", async () => {
    const file = fakeFile();
    const hub = fakeHub();
    const s = new DeskStateStore(file);
    await s.connect(hub);
    const watcher = vi.fn();
    s.watch("ui.main", watcher);
    s.set("ui.main", { view: "rooms" });
    // An older echo arriving while a newer change waits.
    s.set("ui.main", { view: "floor" });
    await s.heard("ui.main", { view: "rooms" });
    expect(s.get("ui.main")).toEqual({ view: "floor" });
    await vi.advanceTimersByTimeAsync(300);
    await s.heard("ui.main", { view: "floor" });
    expect(watcher).not.toHaveBeenCalled();
  });

  it("a change the hub announces is taken and shown when nothing here is waiting", async () => {
    const file = fakeFile();
    const s = new DeskStateStore(file);
    await s.connect(fakeHub());
    const watcher = vi.fn();
    s.watch("ui.main", watcher);
    await s.heard("ui.main", { view: "rooms" });
    expect(watcher).toHaveBeenCalledWith({ view: "rooms" });
    expect(file.entries["ui.main"]).toMatchObject({ value: { view: "rooms" }, dirty: false });
    await s.heard("ui.main", null);
    expect(s.get("ui.main")).toBeUndefined();
  });

  it("while the hub is down changes wait in the file, and go to it when it's back", async () => {
    const file = fakeFile();
    const hub = fakeHub();
    const s = new DeskStateStore(file);
    await s.connect(hub);
    hub.setDown(true);
    s.set("ui.main", { view: "rooms" });
    await vi.advanceTimersByTimeAsync(300);
    expect(hub.kept.has("ui.main")).toBe(false);
    expect(file.entries["ui.main"]?.dirty).toBe(true);
    // The hub restarts: Desk connects again.
    hub.setDown(false);
    await s.connect(hub);
    expect(hub.kept.get("ui.main")?.value).toEqual({ view: "rooms" });
    expect(file.entries["ui.main"]?.dirty).toBe(false);
  });

  it("a removed key leaves the file and the hub, and the hub doesn't bring it back", async () => {
    const file = fakeFile({ "window.main.abc": { value: 1, dirty: false } });
    const hub = fakeHub({ "window.main.abc": 1 });
    const s = new DeskStateStore(file);
    await s.load();
    hub.setDown(true);
    await s.connect(hub);
    s.remove("window.main.abc");
    hub.setDown(false);
    await s.connect(hub);
    expect(hub.kept.has("window.main.abc")).toBe(false);
    expect(s.get("window.main.abc")).toBeUndefined();
  });

  it("frames the native side kept are passed on to the hub", async () => {
    const file = fakeFile();
    const hub = fakeHub();
    const s = new DeskStateStore(file);
    await s.connect(hub);
    const heard = vi.fn();
    s.subscribe("", heard);
    s.native([["window.main.abc", { value: { x: 5 }, dirty: true }]]);
    expect(heard).toHaveBeenCalledWith("window.main.abc", { x: 5 }, "native");
    await vi.advanceTimersByTimeAsync(300);
    expect(hub.kept.get("window.main.abc")?.value).toEqual({ x: 5 });
    expect(file.put).not.toHaveBeenCalled();
  });

  it("a key family registered after the hub connected is read from it at once", async () => {
    const file = fakeFile();
    const hub = fakeHub({ "grid.main": { cells: 4 } });
    const s = new DeskStateStore(file);
    await s.connect(hub);
    expect(s.get("grid.main")).toBeUndefined();
    try {
      await s.register("grid.");
      expect(s.get("grid.main")).toEqual({ cells: 4 });
      s.set("grid.main", { cells: 6 });
      await vi.advanceTimersByTimeAsync(300);
      expect(hub.kept.get("grid.main")?.value).toEqual({ cells: 6 });
    } finally {
      STATE_PREFIXES.delete("grid.");
    }
  });

  it("setSoon holds a value back until it's been still for the debounce, and a flush or remove settles it at once", async () => {
    const file = fakeFile();
    const s = new DeskStateStore(file);
    s.setSoon("draft.dm.a", "h");
    s.setSoon("draft.dm.a", "hi");
    expect(s.get("draft.dm.a")).toBe("hi");
    expect(file.put).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(300);
    expect(file.put).toHaveBeenCalledTimes(1);
    expect(file.entries["draft.dm.a"]?.value).toBe("hi");
    s.setSoon("draft.dm.a", "hi there");
    await s.flush();
    expect(file.entries["draft.dm.a"]?.value).toBe("hi there");
    s.setSoon("draft.dm.a", "hi there!");
    s.remove("draft.dm.a");
    await vi.advanceTimersByTimeAsync(300);
    expect(s.get("draft.dm.a")).toBeUndefined();
    expect(file.entries["draft.dm.a"]).toBeUndefined();
  });

  it("tells once the hub's values are read and taken, each time", async () => {
    const s = new DeskStateStore(fakeFile());
    const hub = fakeHub({ "ui.main": { view: "floor" } });
    const seen: unknown[] = [];
    const stop = s.onRead(() => seen.push(s.get("ui.main")));
    hub.setDown(true);
    await s.connect(hub);
    expect(seen).toEqual([]);
    hub.setDown(false);
    await s.connect(hub);
    await s.connect(hub);
    stop();
    await s.connect(hub);
    expect(seen).toEqual([{ view: "floor" }, { view: "floor" }]);
  });

  it("keeps what was changed while the file was read, and sends what the file has unsent", async () => {
    const file = fakeFile({ "ui.main": { value: "old" }, "ui.other": { value: "unsent", dirty: true } });
    const hub = fakeHub();
    const s = new DeskStateStore(file);
    const reading = s.load();
    s.set("ui.main", "new");
    expect(s.fileRead).toBe(false);
    await s.connect(hub);
    await reading;
    expect(s.fileRead).toBe(true);
    expect(s.get("ui.main")).toBe("new");
    await vi.advanceTimersByTimeAsync(300);
    expect(hub.kept.get("ui.other")?.value).toBe("unsent");
  });

  it("sends what the file has unsent when the hub was there before the file was read", async () => {
    const hub = fakeHub();
    const s = new DeskStateStore(fakeFile({ "ui.other": { value: "unsent", dirty: true } }));
    await s.connect(hub);
    await s.load();
    await vi.advanceTimersByTimeAsync(300);
    expect(hub.kept.get("ui.other")?.value).toBe("unsent");
  });

  it("gives the hub only what neither side has, after what was changed here", async () => {
    const file = fakeFile();
    const s = new DeskStateStore(file);
    const hub = fakeHub({ "ui.theirs": "hub's", "ui.unset": null });
    await s.connect(hub);
    s.set("ui.mine", "chosen");
    const values = ["ui.theirs", "ui.mine", "ui.unset", "ui.new"].map((key) => ({ key, value: "given" }));
    expect(await s.fill("ui.", values)).toBe(true);
    expect(Object.fromEntries([...hub.kept].map(([k, e]) => [k, e.value]))).toEqual({ "ui.theirs": "hub's", "ui.mine": "chosen", "ui.unset": "given", "ui.new": "given" });
    expect(vi.mocked(hub.put).mock.calls.map(([k]) => k)).toEqual(["ui.mine", "ui.unset", "ui.new"]);
    expect(file.entries["ui.new"]).toMatchObject({ value: "given", dirty: false });
  });

  it("keeps nothing it couldn't give the hub, and says so", async () => {
    const file = fakeFile();
    const s = new DeskStateStore(file);
    const values = [{ key: "ui.a", value: 1 }];
    expect(await s.fill("ui.", values)).toBe(false);
    const hub = fakeHub();
    await s.connect(hub);
    hub.setDown(true);
    expect(await s.fill("ui.", values)).toBe(false);
    expect(s.get("ui.a")).toBeUndefined();
    expect(file.entries).toEqual({});
  });
});

describe("a hub whose first listing fails", () => {
  /** A store with a change queued, connected to a hub that is away. */
  const away = async () => {
    const file = fakeFile();
    const hub = fakeHub();
    hub.setDown(true);
    const s = new DeskStateStore(file);
    await s.load();
    await s.connect(hub);
    s.set("ui.main", "queued");
    return { file, hub, s };
  };
  const lists = (hub: ReturnType<typeof fakeHub>) => vi.mocked(hub.list).mock.calls.filter(([p]) => p === "ui.").length;

  it("is read again, and sent what was queued, once", async () => {
    const { file, hub, s } = await away();
    const read = vi.fn();
    s.onRead(read);
    hub.setDown(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(s.hubHas).toBe("yes");
    expect(read).toHaveBeenCalledTimes(1);
    expect(hub.kept.get("ui.main")?.value).toBe("queued");
    expect(file.entries["ui.main"]).toMatchObject({ dirty: false });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(hub.put).toHaveBeenCalledTimes(1);
    expect(lists(hub)).toBe(2);
  });

  it("is read again after waits that grow to a limit, six times and no more", async () => {
    const { hub } = await away();
    let reads = 1;
    for (const wait of [1000, 2000, 4000, 8000, 16_000, 30_000]) {
      await vi.advanceTimersByTimeAsync(wait - 1);
      expect(lists(hub)).toBe(reads);
      await vi.advanceTimersByTimeAsync(1);
      expect(lists(hub)).toBe(++reads);
    }
    await vi.advanceTimersByTimeAsync(600_000);
    expect(lists(hub)).toBe(reads);
  });

  it("isn't read again once another connection is made, whose waits start over", async () => {
    const { hub, s } = await away();
    await vi.advanceTimersByTimeAsync(3000);
    const next = fakeHub();
    next.setDown(true);
    await s.connect(next);
    const before = lists(hub);
    await vi.advanceTimersByTimeAsync(1000);
    expect(lists(next)).toBe(2);
    expect(lists(hub)).toBe(before);
    next.setDown(false);
    await s.connect(next);
    const read = lists(next);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(lists(next)).toBe(read);
  });

  it("isn't read again once the connection is gone", async () => {
    const { hub, s } = await away();
    await s.connect(null);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(lists(hub)).toBe(1);
  });

  it("isn't read again for a listing that fails after its connection was replaced", async () => {
    const { hub, s } = await away();
    const fails: ((e: Error) => void)[] = [];
    vi.mocked(hub.list).mockImplementation(() => new Promise((_, reject) => fails.push(reject)));
    const slow = s.connect(hub);
    await vi.advanceTimersByTimeAsync(0);
    expect(fails.length).toBeGreaterThan(0);
    await s.connect(null);
    fails.forEach((fail) => fail(new TypeError("Load failed")));
    await slow;
    const before = vi.mocked(hub.list).mock.calls.length;
    await vi.advanceTimersByTimeAsync(120_000);
    expect(hub.list).toHaveBeenCalledTimes(before);
  });

  it("is not read by two at once: what a retry is sending isn't sent again", async () => {
    const { hub, s } = await away();
    hub.setDown(false);
    const put = vi.mocked(hub.put).getMockImplementation()!;
    let release = () => {};
    vi.mocked(hub.put).mockImplementationOnce(async (k, v) => {
      await new Promise<void>((r) => (release = r));
      return put(k, v);
    });
    await vi.advanceTimersByTimeAsync(1000);
    const again = s.connect(hub);
    await vi.advanceTimersByTimeAsync(1000);
    release();
    await again;
    await vi.advanceTimersByTimeAsync(1000);
    expect(hub.put).toHaveBeenCalledTimes(1);
    expect(hub.kept.get("ui.main")?.value).toBe("queued");
    expect(s.get("ui.main")).toBe("queued");
  });

  it("lists again only once what a retry is sending has landed, so an older value never comes back", async () => {
    const { hub, s } = await away();
    hub.kept.set("ui.main", { value: "older", updatedAt: "t0" });
    hub.setDown(false);
    const put = vi.mocked(hub.put).getMockImplementation()!;
    let release = () => {};
    vi.mocked(hub.put).mockImplementationOnce(async (k, v) => {
      await new Promise<void>((r) => (release = r));
      return put(k, v);
    });
    await vi.advanceTimersByTimeAsync(1000);
    // The next listing answers what the hub held when it was asked, later.
    const list = vi.mocked(hub.list).getMockImplementation()!;
    let answer = () => {};
    const held = new Promise<void>((r) => (answer = r));
    vi.mocked(hub.list).mockImplementation(async (p) => {
      const rows = await list(p);
      await held;
      return rows;
    });
    const again = s.connect(hub);
    await vi.advanceTimersByTimeAsync(0);
    release();
    await vi.advanceTimersByTimeAsync(0);
    answer();
    await again;
    await vi.advanceTimersByTimeAsync(1000);
    expect(s.get("ui.main")).toBe("queued");
    expect(hub.kept.get("ui.main")?.value).toBe("queued");
  });

  it("doesn't hold up the next connection with a retry's listing that hangs", async () => {
    const { hub, s } = await away();
    const list = vi.mocked(hub.list).getMockImplementation()!;
    let answer = () => {};
    const held = new Promise<void>((r) => (answer = r));
    vi.mocked(hub.list).mockImplementation(async (p) => {
      await held;
      return p === "ui." ? [{ key: "ui.main", value: "older", updatedAt: "t0" }] : [];
    });
    await vi.advanceTimersByTimeAsync(1000);
    vi.mocked(hub.list).mockImplementation(list);
    hub.setDown(false);
    void s.connect(hub);
    await vi.advanceTimersByTimeAsync(1000);
    expect(hub.kept.get("ui.main")?.value).toBe("queued");
    answer();
    await vi.advanceTimersByTimeAsync(1000);
    expect(s.get("ui.main")).toBe("queued");
    expect(hub.put).toHaveBeenCalledTimes(1);
  });

  it.each([
    [401, 1],
    [403, 1],
    [405, 1],
    [500, 7],
    [502, 7],
  ])("asks a hub that answers %i %i times for one connection", async (status, times) => {
    const hub = fakeHub();
    vi.mocked(hub.list).mockRejectedValue(new HubError(status, "no"));
    const s = new DeskStateStore(fakeFile());
    await s.connect(hub);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(lists(hub)).toBe(times);
    await s.connect(hub);
    expect(lists(hub)).toBe(times + 1);
  });

  it("isn't read again if it has no state store", async () => {
    const hub = fakeHub({}, true);
    const s = new DeskStateStore(fakeFile());
    await s.connect(hub);
    const before = vi.mocked(hub.list).mock.calls.length;
    await vi.advanceTimersByTimeAsync(120_000);
    expect(s.hubHas).toBe("no");
    expect(hub.list).toHaveBeenCalledTimes(before);
  });
});
