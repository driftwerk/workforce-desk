import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChat } from "../chat/store";
import { FEATURES } from "../chat/types";
import { useDesk } from "../hub/store";
import type { RoomMessage } from "../hub/types";
import { useNeedsDismissed } from "../unread/needsSeen";
import { fromRow, listAgain, listNeedsAgain, setNeedsAside, watchAside } from "./aside";
import type { FloorNeed } from "./merge";
import { useFloor, useMerged } from "./store";
import { agent, approval, fakeFetch, fakeHub, hub, need, view, type FakeHub } from "./testing";

const kept = vi.hoisted(() => new Map<string, unknown>());
vi.mock("../restore/boot", () => ({
  deskState: { get: (k: string) => kept.get(k), set: (k: string, v: unknown) => void kept.set(k, v), remove: (k: string) => void kept.delete(k), subscribe: () => () => {} },
}));

let b: FakeHub;
let stop = () => {};
let lists: { result: { current: ReturnType<typeof useMerged> }; unmount: () => void };

const asks = (id: string, over = {}) => need(id, agent("scout"), { revision: "r1", ...over });
const read = () => act(() => useFloor.getState().load("b"));
const waiting = () => lists.result.current.needs.map((n) => n.id);
const aside = () => lists.result.current.setAside.map((n) => n.id);
const listed = (id: string): FloorNeed => [...lists.result.current.needs, ...lists.result.current.setAside].find((n) => n.id === id)!;
const marks = () => [...useNeedsDismissed.getState().gone];
const keeps = (can: boolean) => useChat.setState({ hubFeatures: { b: new Set(can ? [FEATURES.needsAside] : []) } });
const notNeeded = fromRow(setNeedsAside);
const settled = () => act(async () => new Promise((r) => setTimeout(r, 0)));

/** Holds the hub's answer to what is asked at `path`, until called. */
const holds = (path: string): (() => void) => {
  const { fetch } = globalThis;
  let answer = () => {};
  const held = new Promise<void>((done) => (answer = done));
  vi.stubGlobal("fetch", async (url: URL, init?: RequestInit) => {
    if (new URL(url).pathname === path) await held;
    return fetch(url, init);
  });
  return answer;
};

beforeEach(async () => {
  kept.clear();
  b = fakeHub({ floor: view({ needs: [asks("q-1"), asks("q-2"), approval("ap-1", "s-1", { revision: "r1" })] }) });
  vi.stubGlobal("fetch", fakeFetch({ b }));
  useNeedsDismissed.setState({ gone: new Set() });
  useDesk.setState({ timelines: {} });
  useFloor.setState({ hubs: {}, deciding: {}, problems: {}, answered: {}, moving: {}, heard: {} });
  useChat.setState({ hubs: [hub("b")] });
  keeps(true);
  lists = renderHook(() => useMerged(false));
  await read();
});
afterEach(() => {
  stop();
  stop = () => {};
  lists.unmount();
  vi.unstubAllGlobals();
});

describe("a need set aside", () => {
  it("is off the lists at once, kept by its hub and not here, and listed again from anywhere", async () => {
    const went = setNeedsAside([listed("q-1")]);
    await act(async () => {});
    expect(waiting()).toEqual(["q-2", "ap-1"]);
    await act(async () => expect(await went).toEqual([]));
    await settled();
    expect(b.asides).toEqual([{ needs: [{ id: "q-1", revision: "r1" }], why: "not_needed" }]);
    expect([waiting(), aside(), marks()]).toEqual([["q-2", "ap-1"], ["q-1"], []]);
    expect(useFloor.getState().moving).toEqual({});

    b.aside.clear();
    await read();
    expect([waiting(), aside()]).toEqual([["q-1", "q-2", "ap-1"], []]);

    await act(async () => void (await setNeedsAside([listed("q-1")])));
    await settled();
    await act(async () => expect(await listNeedsAgain([listed("q-1")])).toEqual([]));
    await settled();
    expect(b.aside.size).toBe(0);
    expect([waiting(), aside()]).toEqual([["q-1", "q-2", "ap-1"], []]);
  });

  it("comes back, saying why on its row, when it asks something else by then or its hub can't be asked", async () => {
    const was = listed("q-1");
    b.floor = view({ needs: [asks("q-1", { ask: "Which tag?", revision: "r2" }), asks("q-2")] });
    act(() => notNeeded(was));
    await settled();
    expect(listed("q-1").ask).toBe("Which tag?");
    expect(useFloor.getState().problems["b/q-1"]).toBe("It asks something else now. Look at it again.");

    b.down = true;
    act(() => notNeeded(listed("q-2")));
    expect(waiting()).toEqual(["q-1"]);
    await settled();
    expect(waiting()).toEqual(["q-1", "q-2"]);
    expect(useFloor.getState().problems["b/q-2"]).toBeTruthy();
    expect(marks()).toEqual([]);

    b.down = false;
    act(() => notNeeded(listed("q-2")));
    expect(useFloor.getState().problems["b/q-2"]).toBeUndefined();
    await settled();
    expect(aside()).toEqual(["q-2"]);
    b.down = true;
    act(() => listAgain(listed("q-2")));
    await settled();
    expect(aside()).toEqual(["q-2"]);
    expect(useFloor.getState().problems["b/q-2"]).toBeTruthy();
  });

  it("is out of what isn't needed from its Undo on, though the read after it was set aside ends meanwhile", async () => {
    const one = listed("q-1");
    const floorRead = holds("/api/desk/floor");
    await act(async () => void (await setNeedsAside([one])));
    const answer = holds("/api/desk/needs/aside/undo");
    let back: Promise<unknown>;
    act(() => void (back = listNeedsAgain([one])));
    floorRead();
    await settled();
    expect(useFloor.getState().hubs.b!.floor!.setAside).toHaveLength(1);
    expect(aside()).toEqual([]);
    answer();
    await act(async () => void (await back));
    await settled();
    expect([waiting(), aside(), useFloor.getState().moving]).toEqual([["q-1", "q-2", "ap-1"], [], {}]);
  });

  it("is kept here where its hub can't, and nothing is asked of that hub", async () => {
    keeps(false);
    await act(async () => void (await setNeedsAside([listed("q-1")])));
    expect([waiting(), marks(), b.asides]).toEqual([["q-2", "ap-1"], ["b/q-1"], []]);
    expect(kept.get("unread.needs.dismissed")).toEqual(["b/q-1"]);
    await act(async () => void (await listNeedsAgain([{ ...listed("q-2"), id: "q-1", key: "b/q-1" }])));
    expect([waiting(), marks()]).toEqual([["q-1", "q-2", "ap-1"], []]);
  });
});

describe("where its hub can't be told or read just then", () => {
  it("keeps what was set aside off the lists until its floor is read again", async () => {
    const answer = holds("/api/desk/floor");
    await act(async () => expect(await setNeedsAside([listed("q-1")])).toEqual([]));
    b.down = true;
    answer();
    await settled();
    expect(useFloor.getState().hubs.b!.stale).toBe(true);
    expect(waiting()).toEqual(["q-2", "ap-1"]);
    await read();
    expect(waiting()).toEqual(["q-2", "ap-1"]);
    b.down = false;
    await read();
    expect([waiting(), aside(), useFloor.getState().moving]).toEqual([["q-2", "ap-1"], ["q-1"], {}]);
  });

  it("lists again what its floor says it keeps, before its link has said hello", async () => {
    b.aside.set("q-1", { revision: "r1", why: "not_needed" });
    useChat.setState({ hubFeatures: {} });
    await read();
    act(() => listAgain(listed("q-1")));
    await settled();
    expect([b.asides, waiting(), aside()]).toEqual([[{ needs: ["q-1"] }], ["q-1", "q-2", "ap-1"], []]);
  });

  it("is told by its hub that an approval stays, wherever it is given", async () => {
    b.floor = view({ needs: [approval("ap-2", "s-1", { revision: "r1", answer: { kind: "terminal" } })] });
    await read();
    await act(async () => expect(await setNeedsAside([listed("ap-2")])).toMatchObject([{ why: "It has to be decided, so it stays." }]));
    expect(waiting()).toEqual(["ap-2"]);
  });
});

describe("what Desk held for a hub", () => {
  const hold = (...ids: string[]) => useNeedsDismissed.setState({ gone: new Set(ids.map((id) => `b/${id}`)) });

  it("hides no approval, whether its hub is older or can't be reached", async () => {
    b.floor = view({ needs: [asks("q-1"), approval("ap-1", "s-1"), approval("ap-2", "s-1", { answer: { kind: "terminal" } })] });
    keeps(false);
    await read();
    act(() => hold("q-1", "ap-1", "ap-2"));
    expect(waiting()).toEqual(["ap-1", "ap-2"]);
    b.down = true;
    await read();
    expect(waiting()).toEqual(["ap-1", "ap-2"]);
  });

  it("is handed over as Desk starts, and as another window sets more aside", async () => {
    hold("q-1");
    stop = watchAside();
    await settled();
    expect(aside()).toEqual(["q-1"]);
    act(() => hold("q-2"));
    await settled();
    expect([aside(), marks()]).toEqual([["q-1", "q-2"], []]);
  });

  it("waits while its floor is as it was last read, or doesn't say what it asks now", async () => {
    b.down = true;
    await read();
    b.down = false;
    hold("q-1");
    stop = watchAside();
    await settled();
    expect(b.asides).toEqual([]);

    b.floor = view({ needs: [asks("q-1", { revision: undefined })] });
    await read();
    await settled();
    expect([b.asides, waiting(), marks()]).toEqual([[], [], ["b/q-1"]]);
  });

  it("is handed over once it can keep it, and never again after it's listed again elsewhere", async () => {
    keeps(false);
    hold("q-1", "ap-1");
    stop = watchAside();
    await settled();
    expect(b.asides).toEqual([]);
    act(() => keeps(true));
    expect(waiting()).toEqual(["q-2"]);
    await settled();
    expect(b.asides).toHaveLength(1);
    expect([waiting(), aside(), marks()]).toEqual([["q-2", "ap-1"], ["q-1"], []]);

    b.aside.clear();
    await read();
    await settled();
    expect(waiting()).toEqual(["q-1", "q-2", "ap-1"]);
    expect(b.asides).toHaveLength(1);
  });

  it("is handed over once, though the floor is read again before the hub answers", async () => {
    hold("q-1");
    const answer = holds("/api/desk/needs/aside");
    stop = watchAside();
    await read();
    await read();
    answer();
    await settled();
    expect(b.asides).toHaveLength(1);
    expect(aside()).toEqual(["q-1"]);
  });

  it("stays held while the hub can't be told, and is handed over at its next read", async () => {
    b.keepsAside = false;
    hold("q-1");
    stop = watchAside();
    await settled();
    expect([waiting(), marks()]).toEqual([["q-2", "ap-1"], ["b/q-1"]]);
    b.keepsAside = true;
    await read();
    await settled();
    expect([aside(), marks()]).toEqual([["q-1"], []]);
  });
});

describe("a question answered in its room", () => {
  const post = { id: "p", roomId: "r1", threadId: null, author: "you", content: "Yes", hop: 0, createdAt: new Date().toISOString() } as RoomMessage;

  it("is told to its hub once, again only when that failed, and isn't among what isn't needed", async () => {
    b.floor = view({ needs: [asks("q-3", { place: { kind: "room", room: "r1", thread: null } }), asks("q-2")] });
    await read();
    stop = watchAside();
    await settled();
    expect(b.asides).toEqual([]);

    b.keepsAside = false;
    act(() => useDesk.setState({ timelines: { r1: [post] } }));
    await settled();
    expect(waiting()).toEqual(["q-2"]);
    b.keepsAside = true;
    await read();
    await settled();
    expect(b.asides).toEqual([{ needs: [{ id: "q-3", revision: "r1" }], why: "answered" }]);
    expect([waiting(), aside()]).toEqual([["q-2"], []]);

    b.aside.clear();
    await read();
    await settled();
    expect(b.asides).toHaveLength(1);
  });
});
