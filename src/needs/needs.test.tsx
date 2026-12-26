import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FEATURES, type HubAccount } from "../chat/types";
import { HubError } from "../hub/client";
import type { Need, NeedAct } from "./api";
import { agent as agentWho, approval, fakeFetch, fakeHub, need as floorNeed, ready, session, view } from "../floor/testing";

vi.mock("../restore/boot", () => ({ deskState: { get: () => undefined, set: () => undefined, remove: () => undefined } }));
vi.mock("../chat/BatchCard", () => ({
  BatchCard: ({ hubId, batch, said }: { hubId: string; batch: { id: string; since: string; card: string }; said: string }) => (
    <div role="group" aria-label="Approval">{`${hubId} ${batch.id} ${batch.card} ${batch.since}: ${said}`}</div>
  ),
}));
vi.mock("../rooms/SlackDraft", () => ({
  SlackDraftCard: ({ hubId, id, agent }: { hubId: string; id: string; agent: string }) => <div role="group" aria-label="Slack draft">{`${hubId} ${id} by ${agent}`}</div>,
}));
vi.mock("../crew/PlanCard", () => ({
  PlanCard: ({ mentioned }: { mentioned: { id: string; revision: number } }) => <div role="group" aria-label="Plan">{`${mentioned.id} at ${mentioned.revision}`}</div>,
}));

/** A hub's Needs you list for tests, answering its two routes as the hub
 *  does: an act on a settled item is refused with a 409. */
class NeedsHub {
  items: Need[] = [];
  calls: { method: string; path: string; body?: unknown }[] = [];
  answer(method: string, path: string, body?: unknown): unknown {
    this.calls.push({ method, path, body });
    if (method === "GET" && path === "/api/desk/needs-you") return { items: this.items };
    const [, id, act] = /^\/api\/desk\/needs-you\/([^/]+)\/(\w+)$/.exec(path) ?? [];
    const item = this.items.find((x) => x.id === id);
    if (!item) throw new HubError(404, "That item is gone.");
    if (act !== "wake" && act !== "undo" && item.state !== "open") throw new HubError(409, "That was already settled.");
    const b = (body ?? {}) as { answer?: string };
    const next: Partial<Need> =
      act === "answer"
        ? { state: "answered", result: `You answered: ${b.answer}`, undo: true }
        : act === "snooze"
          ? { state: "snoozed", snoozedUntil: "2026-12-22T10:00:00Z" }
          : act === "dismiss"
            ? { state: "dismissed", result: "Marked as not needed. Desk stopped tracking it.", undo: true }
            : act === "delegate"
              ? { state: "delegated", result: "You left it to Desk: it went with “Dublin”.", undo: true }
              : { state: "open", result: undefined, snoozedUntil: undefined, undo: false };
    Object.assign(item, next);
    return { item: { ...item } };
  }
}

const hubs = vi.hoisted(() => new Map<string, NeedsHub>());
vi.mock("../hub/client", async (original) => ({
  ...(await original<typeof import("../hub/client")>()),
  hubCall: vi.fn(async (hub: { id: string }, method: string, path: string, body?: unknown) => hubs.get(hub.id)!.answer(method, path, body)),
}));

const { useChat } = await import("../chat/store");
const { useDesk } = await import("../hub/store");
const { NEEDS_FEATURE } = await import("./api");
const { actOnNeed, dialogHeard, needsMoved, openNeed, resetNeeds, settleNeed, UNDO_MS, useNeedsYou } = await import("./store");
const { useFloor } = await import("../floor/store");
const { NeedsView } = await import("./NeedsView");
const { DecisionCard, answerOf } = await import("./NeedsView");
const { NeedsPage, fromOf } = await import("./NeedsPage");
const { NeedsRow } = await import("./NeedsRow");
const { dropNeed, useBulk } = await import("./bulk");
const { shownOf } = await import("./list");
const { merged } = await import("../floor/merge");
const { useNeedsDismissed } = await import("../unread/needsSeen");
const { notifying } = await import("../alarms/alarm");
const { chipsOf } = await import("../notices/NoticesView");

const { load } = useFloor.getState();
const NOW = Date.parse("2026-12-22T09:00:00Z");
const dw = { id: "dw", url: "http://dw", label: "DW", local: true } as HubAccount;
let hub: NeedsHub;
const settled = () => act(async () => new Promise((r) => setTimeout(r, 0)));

const need = (id: string, over: Partial<Need> = {}): Need => ({
  id,
  boss: "desk",
  kind: "decision",
  state: "open",
  blocking: true,
  title: `Erase the staging records ${id}?`,
  what: "acme-web asks: “May I erase the staging records?”",
  why: "It can't be undone.",
  holdingUp: "acme-web waits on your answer.",
  source: "acme-web",
  since: new Date(NOW - 3 * 3_600_000).toISOString(),
  choices: [
    { label: "Erase them", then: "acme-web erases them now.", suggested: false },
    { label: "Keep them", suggested: true },
  ],
  forYou: false,
  undo: false,
  anchor: `m-${id}`,
  channel: `needs-you-erase-${id}`,
  ...over,
});

beforeEach(() => {
  hub = new NeedsHub();
  hubs.set("dw", hub);
  resetNeeds();
  useChat.setState({ hubs: [dw], hubFeatures: { dw: new Set([NEEDS_FEATURE]) } });
  useDesk.setState({ view: "rooms" });
});

afterEach(() => cleanup());

describe("the list", () => {
  it("is read from a hub that keeps one, and never from one that doesn't", async () => {
    hub.items = [need("a")];
    await needsMoved(dw);
    expect(useNeedsYou.getState().items.dw?.map((x) => x.id)).toEqual(["a"]);
    useChat.setState({ hubFeatures: { dw: new Set() } });
    hub.calls = [];
    await needsMoved(dw);
    expect(hub.calls).toEqual([]);
  });

  it("keeps what an act answers in place, and reads its hub again when it was settled elsewhere", async () => {
    hub.items = [need("a"), need("b")];
    await needsMoved(dw);
    await actOnNeed("dw", "a", { act: "answer", answer: "Keep them" });
    expect(useNeedsYou.getState().items.dw?.[0]).toMatchObject({ state: "answered", result: "You answered: Keep them" });
    expect(hub.calls.at(-1)).toEqual({ method: "POST", path: "/api/desk/needs-you/a/answer", body: { answer: "Keep them" } });
    hub.items[1]!.state = "resolved";
    await expect(actOnNeed("dw", "b", { act: "dismiss" })).rejects.toThrow("already settled");
    expect(useNeedsYou.getState().items.dw?.[1]?.state).toBe("resolved");
  });

  it("is read at once when a session starts waiting on its CLI's own dialog, once a dialog, and again once it is gone", async () => {
    const trust = { id: "p-1", tool: "Trust", detail: "/home/person/dev/infra", since: "", answerable: false };
    const event = (pending: typeof trust | null) =>
      ({ type: "session", session: { id: "s-9", state: pending ? "blocked" : "starting", pending } }) as unknown as Parameters<typeof dialogHeard>[0];
    hub.items = [need("a", { session: "s-9" })];
    dialogHeard(event(null));
    dialogHeard(event({ ...trust, answerable: true, tool: "Bash" }));
    await settled();
    expect(hub.calls).toEqual([]);
    dialogHeard(event(trust));
    dialogHeard(event(trust));
    await settled();
    expect(hub.calls).toEqual([{ method: "GET", path: "/api/desk/needs-you", body: undefined }]);
    expect(useNeedsYou.getState().items.dw?.map((x) => x.id)).toEqual(["a"]);
    hub.items = [];
    dialogHeard(event(null));
    dialogHeard(event(null));
    await settled();
    expect(hub.calls).toHaveLength(2);
    expect(useNeedsYou.getState().items.dw ?? []).toEqual([]);
  });

  it("says who it is from, else what it is, and until when it is snoozed", () => {
    expect(fromOf(need("a"))).toBe("acme-web");
    expect(fromOf(need("b", { kind: "followup", source: undefined }))).toBe("Follow-up");
    expect(fromOf(need("c", { state: "snoozed", snoozedUntil: "2026-12-22T10:00:00Z" }))).toMatch(/^acme-web · until /);
  });

  it("leaves out quietly a hub that refuses you its list, and says one that couldn't be read", async () => {
    hub.items = [need("a")];
    await needsMoved(dw);
    hub.answer = () => {
      throw new HubError(403, "not allowed");
    };
    await needsMoved(dw);
    expect(useNeedsYou.getState().reads.dw).toBeNull();
    expect(useNeedsYou.getState().items.dw).toEqual([]);
    hub.answer = () => {
      throw new HubError(500, "The hub is restarting.");
    };
    await needsMoved(dw);
    expect(useNeedsYou.getState().reads.dw).toBeTruthy();
  });

  it("opens an item in Needs you", () => {
    openNeed("dw", "a");
    expect(useDesk.getState().view).toBe("needs");
    expect(useNeedsYou.getState().picked).toEqual({ hubId: "dw", id: "a" });
  });
});

describe("the sidebar's row", () => {
  beforeEach(() => useFloor.setState({ hubs: { dw: ready(view()) }, deciding: {}, problems: {}, answered: {} }));

  it("counts what waits, in the colour waiting on you is only while work is held up, and opens the page", async () => {
    hub.items = [need("a", { blocking: false }), need("b", { blocking: false }), need("c", { state: "snoozed" })];
    await needsMoved(dw);
    useNeedsYou.setState({ picked: { hubId: "dw", id: "a" } });
    render(<NeedsRow />);
    const row = screen.getByRole("button", { name: /^Needs you/ });
    expect(within(row).getByText("2 need you").closest(".badge")!.className).toBe("badge");
    act(() => useNeedsYou.setState((s) => ({ items: { dw: [...s.items.dw!, need("d")] } })));
    expect(within(row).getByText("3 need you").closest(".badge")!.className).toContain("badge-needs");
    fireEvent.click(row);
    expect(useDesk.getState().view).toBe("needs");
    expect(useNeedsYou.getState().picked).toBeNull();
  });

  it("lists nothing under it, and marks a hub that couldn't be read only quietly, never one that refuses you", async () => {
    const ash = { id: "ash", url: "http://ash", label: "Ash" } as HubAccount;
    const box = { id: "box", url: "http://box", label: "devbox" } as HubAccount;
    const refusing = (status: number, why: string) =>
      Object.assign(new NeedsHub(), {
        answer: () => {
          throw new HubError(status, why);
        },
      });
    hubs.set("ash", refusing(403, "not allowed"));
    hubs.set("box", refusing(500, "The hub is restarting."));
    useChat.setState({ hubs: [dw, ash, box], hubFeatures: { dw: new Set([NEEDS_FEATURE]), ash: new Set([NEEDS_FEATURE]), box: new Set([NEEDS_FEATURE]) } });
    hub.items = [need("a")];
    render(<NeedsRow />);
    await act(() => Promise.all([dw, ash, box].map(needsMoved)));
    expect(screen.queryByText("Erase the staging records a?")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("img", { name: "Couldn’t check devbox" })).toBeTruthy();
  });

  it("reads every list once a minute and when Desk comes back to the front, with nothing waiting", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      render(<NeedsRow />);
      hub.calls = [];
      act(() => void vi.advanceTimersByTime(60_000));
      act(() => void window.dispatchEvent(new Event("focus")));
      await settled();
      expect(hub.calls.filter((c) => c.method === "GET")).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the page", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    useFloor.setState({ hubs: { dw: ready(view()) }, deciding: {}, problems: {}, answered: {} });
    useBulk.setState({ last: null });
    useNeedsDismissed.setState({ gone: new Set() });
  });
  afterEach(() => vi.useRealTimers());

  const lately = { since: new Date(NOW - 60_000).toISOString() };
  const lines = () => screen.getByRole("list", { name: "What needs you" });
  const titles = () => [...lines().querySelectorAll(".need-line-title")].map((t) => t.textContent);

  it("groups what came in the last day by kind, folds the older and the snoozed, and opens a row's item", async () => {
    hub.items = [
      need("a"),
      need("b", { blocking: false, kind: "followup", title: "Reply to the auditors" }),
      need("c", { state: "snoozed", title: "Rename the service" }),
      need("d", { title: "**Waiting on you:** merge `#341`?", since: new Date(NOW - 9 * 86_400_000).toISOString() }),
    ];
    await needsMoved(dw);
    render(<NeedsPage />);
    expect(screen.getByRole("button", { name: "Questions and decisions (1)" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Follow-ups (1)" })).toBeTruthy();
    expect(titles()).toEqual(["Erase the staging records a?", "Reply to the auditors"]);
    fireEvent.click(screen.getByRole("button", { name: "Older than a day (1)" }));
    fireEvent.click(screen.getByRole("button", { name: "Snoozed (1)" }));
    expect(titles()).toEqual(["Erase the staging records a?", "Reply to the auditors", "Waiting on you: merge #341?", "Rename the service"]);
    fireEvent.click(screen.getByText("Reply to the auditors"));
    expect(useNeedsYou.getState().picked).toEqual({ hubId: "dw", id: "b" });
  });

  it("titles an approval to run a command by what allowing it does, the command itself on hover", () => {
    useFloor.setState({ hubs: { dw: ready(view({ needs: [approval("p-1", "s-1", { ...lately, ask: "Run gh pr merge 362 --squash --match-head-commit 4fbea12c" })] })) } });
    render(<NeedsPage />);
    expect(screen.getByText("Approve merging #362").closest("button")!.title).toBe("Run gh pr merge 362 --squash --match-head-commit 4fbea12c");
  });

  it("says once, quietly, the hubs it couldn't check, and reads them again on Retry", async () => {
    hub.answer = () => {
      throw new HubError(500, "The hub is restarting.");
    };
    render(<NeedsPage />);
    await act(() => needsMoved(dw));
    expect(screen.getByText(/Couldn’t check DW/)).toBeTruthy();
    expect(screen.queryByText("Nothing needs you.")).toBeNull();
    hub = new NeedsHub();
    hubs.set("dw", hub);
    hub.items = [need("a")];
    useFloor.setState({ load: vi.fn(() => Promise.resolve()) });
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await settled();
    expect(screen.queryByText(/Couldn’t check/)).toBeNull();
    expect(screen.getByText("Erase the staging records a?")).toBeTruthy();
  });

  it("is reading, then says nothing needs you once every hub was read", async () => {
    useFloor.setState({ hubs: {} });
    hub.items = [need("a", { state: "answered" })];
    render(<NeedsPage />);
    expect(screen.getByText("Reading what needs you…")).toBeTruthy();
    await act(() => needsMoved(dw));
    act(() => useFloor.setState({ hubs: { dw: ready(view()) } }));
    expect(screen.getByText("Nothing needs you.")).toBeTruthy();
  });

  it("draws only the lines in sight of hundreds", async () => {
    hub.items = Array.from({ length: 300 }, (_, i) => need(`n${i}`, { since: new Date(NOW - i * 60_000).toISOString() }));
    await needsMoved(dw);
    render(<NeedsPage />);
    expect(screen.getByRole("button", { name: "Questions and decisions (300)" })).toBeTruthy();
    expect(lines().querySelectorAll("li").length).toBeLessThan(60);
    expect(lines().style.height).toBe(`${301 * 34}px`);
  });

  it("sets aside a whole folded group in two clicks, what has to be decided left picked, with one Undo", async () => {
    const old = (id: string, over: Partial<Need> = {}) => need(id, { since: new Date(NOW - 3 * 86_400_000).toISOString(), ...over });
    const asked = floorNeed("q-1", session("s-1"), { ask: "Which branch?", since: new Date(NOW - 2 * 86_400_000).toISOString() });
    useFloor.setState({ hubs: { dw: ready(view({ needs: [asked] })) } });
    hub.items = [old("a"), old("b"), old("p", { approval: { batch: "b1", card: "c1", since: "" } })];
    await needsMoved(dw);
    render(<NeedsPage />);
    fireEvent.click(screen.getByRole("checkbox", { name: "Pick all 4 in Older than a day" }));
    const bar = screen.getByRole("toolbar", { name: "What is picked" });
    expect(within(bar).getByText("4 picked")).toBeTruthy();
    fireEvent.click(within(bar).getByRole("button", { name: "Not needed (3)" }));
    await settled();
    expect(hub.calls.filter((c) => c.path.endsWith("/dismiss")).map((c) => c.path)).toEqual(["/api/desk/needs-you/a/dismiss", "/api/desk/needs-you/b/dismiss"]);
    expect(useNeedsDismissed.getState().gone.has("dw/q-1")).toBe(true);
    expect(screen.getByRole("status").textContent).toContain("3 set aside as not needed");
    expect(within(screen.getByRole("toolbar", { name: "What is picked" })).getByText("1 picked")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await settled();
    expect(hub.calls.filter((c) => c.path.endsWith("/undo"))).toHaveLength(2);
    expect(useNeedsDismissed.getState().gone.has("dw/q-1")).toBe(false);
  });

  it("snoozes only the list's open items of what is picked", async () => {
    useFloor.setState({ hubs: { dw: ready(view({ needs: [floorNeed("q-1", session("s-1"), { ask: "Which branch?", since: new Date(NOW - 60_000).toISOString() })] })) } });
    hub.items = [need("a")];
    await needsMoved(dw);
    render(<NeedsPage />);
    fireEvent.click(screen.getByRole("checkbox", { name: "Pick Erase the staging records a?" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Pick Which branch?" }));
    fireEvent.click(screen.getByRole("button", { name: "Snooze (1) ▾" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Until tomorrow" }));
    await settled();
    expect(hub.calls.at(-1)).toEqual({ method: "POST", path: "/api/desk/needs-you/a/snooze", body: { until: "tomorrow" } });
  });

  it("moves with the arrows, picks with Space, folds with Enter, and lets go with Escape", async () => {
    hub.items = [need("a"), need("b")];
    await needsMoved(dw);
    render(<NeedsPage />);
    const head = screen.getByRole("button", { name: "Questions and decisions (2)" });
    head.focus();
    fireEvent.keyDown(head, { key: "ArrowDown" });
    expect(document.activeElement?.textContent).toContain("Erase the staging records a?");
    fireEvent.keyDown(document.activeElement!, { key: " " });
    expect(screen.getByText("1 picked")).toBeTruthy();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByText("1 picked")).toBeNull();
    fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    fireEvent.keyDown(document.activeElement!, { key: "Enter" });
    expect(titles()).toEqual([]);
  });

  it("keeps the line it moved to drawn and focused, however far through hundreds", async () => {
    hub.items = Array.from({ length: 300 }, (_, i) => need(`n${i}`, { since: new Date(NOW - i * 60_000).toISOString() }));
    await needsMoved(dw);
    render(<NeedsPage />);
    const head = screen.getByRole("button", { name: "Questions and decisions (300)" });
    head.focus();
    fireEvent.keyDown(head, { key: "End" });
    expect(document.activeElement?.textContent).toContain("Erase the staging records n299?");
    fireEvent.keyDown(document.activeElement!, { key: "Home" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Questions and decisions (300)" }));
  });

  it("leaves the keys of a row's answers to them: Space presses Keep them, never picks the row", async () => {
    hub.items = [need("a")];
    await needsMoved(dw);
    render(<NeedsPage />);
    const keep = screen.getByRole("button", { name: "Keep them: Erase the staging records a?" });
    keep.focus();
    fireEvent.keyDown(keep, { key: " " });
    fireEvent.keyDown(keep, { key: "ArrowDown" });
    expect(screen.queryByRole("toolbar", { name: "What is picked" })).toBeNull();
    expect(document.activeElement).toBe(keep);
  });

  it("offers no Not needed on an approval that waits in its terminal", () => {
    const inTerminal = { ...lately, answer: { kind: "terminal" as const } };
    useFloor.setState({
      hubs: {
        dw: ready(view({ needs: [floorNeed("t", session("s-1"), { ...inTerminal, kind: "approval", ask: "Run make?" }), floorNeed("q", session("s-2"), { ...inTerminal, ask: "Which port?" })] })),
      },
    });
    render(<NeedsPage />);
    expect(screen.getByText(/Which port/)).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /: not needed$/ }).map((b) => b.getAttribute("aria-label"))).toEqual([expect.stringContaining("Which port?")]);
  });

  describe("a session's own questions set aside", () => {
    const setUp = () => {
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
      vi.setSystemTime(NOW);
      const line = floorNeed("line:l-1", session("s-1"), lately);
      const asking = floorNeed("question:t2", session("s-2"), lately);
      const plain = floorNeed("q-3", agentWho("bea"), { ...lately });
      useFloor.setState({ hubs: { dw: ready(view({ needs: [line, asking, plain] })) } });
      const dismissLine = vi.fn(() => Promise.resolve({ id: "l-1", kind: "ask", to: { kind: "session", id: "s-1" }, delivery: "dismissed" }));
      const dismissAsked = vi.fn(() => Promise.resolve({}));
      useDesk.setState({
        sessions: { "s-2": { id: "s-2", state: "asking", asked: { why: "Which branch?" } } } as never,
        hub: { dismissLine, dismissAsked } as never,
      });
      render(<NeedsPage />);
      fireEvent.click(screen.getByRole("checkbox", { name: /^Pick all 3/ }));
      fireEvent.click(screen.getByRole("button", { name: "Not needed" }));
      return { dismissLine, dismissAsked };
    };

    it("tells the session's line and the session asking once Undo is gone, every row leaving at once", async () => {
      const { dismissLine, dismissAsked } = setUp();
      await act(() => vi.advanceTimersByTimeAsync(0));
      expect([...useNeedsDismissed.getState().gone].sort()).toEqual(["dw/line:l-1", "dw/q-3", "dw/question:t2"]);
      expect(dismissLine).not.toHaveBeenCalled();
      expect(dismissAsked).not.toHaveBeenCalled();
      await act(() => vi.advanceTimersByTimeAsync(UNDO_MS));
      expect(dismissLine).toHaveBeenCalledWith("l-1");
      expect(dismissAsked).toHaveBeenCalledWith("s-2", "question:t2");
      expect(useBulk.getState().last).toBeNull();
    });

    it("takes all of it back on Undo, and never tells the sessions", async () => {
      const { dismissLine, dismissAsked } = setUp();
      await act(() => vi.advanceTimersByTimeAsync(0));
      fireEvent.click(screen.getByRole("button", { name: "Undo" }));
      await act(() => vi.advanceTimersByTimeAsync(UNDO_MS));
      expect([...useNeedsDismissed.getState().gone]).toEqual([]);
      expect(dismissLine).not.toHaveBeenCalled();
      expect(dismissAsked).not.toHaveBeenCalled();
    });

    it("brings back what a session couldn't be told, and says so", async () => {
      const { dismissAsked } = setUp();
      dismissAsked.mockImplementation(() => Promise.reject(new HubError(503, "The hub is restarting.")));
      await act(() => vi.advanceTimersByTimeAsync(UNDO_MS));
      expect([...useNeedsDismissed.getState().gone].sort()).toEqual(["dw/line:l-1", "dw/q-3"]);
      expect(screen.getByRole("alert").textContent).toContain("1 wasn’t told: Something broke while Desk was doing that.");
    });
  });

  describe("where the hub keeps what is set aside", () => {
    const setUp = async (needs: Parameters<typeof fakeHub>[0]) => {
      const floor = fakeHub(needs);
      vi.stubGlobal("fetch", fakeFetch({ dw: floor }));
      useFloor.setState({ load });
      useChat.setState({ hubFeatures: { dw: new Set([NEEDS_FEATURE, FEATURES.needsAside]) } });
      await Promise.all([load("dw"), needsMoved(dw)]);
      render(<NeedsPage />);
      return floor;
    };
    const asks = (id: string, ask: string, over = {}) => floorNeed(id, agentWho("bea"), { ...lately, ask, revision: "r1", ...over });
    afterEach(() => {
      vi.unstubAllGlobals();
      useFloor.setState({ moving: {}, problems: {} });
    });

    it("lists what was set aside last, folded, neither counted nor picked, and lists it again with Undo", async () => {
      const floor = await setUp({
        floor: view({ needs: [asks("q-1", "Which branch?"), asks("q-2", "Which port?")] }),
        aside: new Map([["q-1", { revision: "r1", why: "not_needed" }], ["q-2", { revision: "r1", why: "answered" }]]),
      });
      expect(screen.getByText("Nothing needs you.")).toBeTruthy();
      const group = screen.getByRole("button", { name: "Not needed (1)" });
      expect(group.getAttribute("aria-expanded")).toBe("false");
      fireEvent.click(group);
      expect(titles()).toEqual(["Which branch?"]);
      expect(screen.queryByRole("checkbox")).toBeNull();
      expect([...lines().children].map((l) => l.querySelectorAll(".need-check").length)).toEqual([1, 1]);
      const row = screen.getByRole("button", { name: /^Which branch/ });
      row.focus();
      fireEvent.keyDown(row, { key: " " });
      expect(screen.queryByRole("toolbar", { name: "What is picked" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Undo: Which branch?" }));
      expect(screen.queryByRole("button", { name: /^Not needed/ })).toBeNull();
      await settled();
      expect(floor.asides).toEqual([{ needs: ["q-1"] }]);
      expect(screen.getByText("1 waiting")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Questions and decisions (1)" })).toBeTruthy();
    });

    it("sets many aside in one go, brings back the one that asks something else now, and takes the rest back with one Undo", async () => {
      const [branch, port, tag] = [asks("q-1", "Which branch?"), asks("q-2", "Which port?"), asks("q-3", "Which tag?")];
      const floor = await setUp({ floor: view({ needs: [branch, port, tag] }) });
      floor.floor = view({ needs: [branch, port, { ...tag, ask: "Which day?", revision: "r2" }] });
      fireEvent.click(screen.getByRole("checkbox", { name: /^Pick all 3/ }));
      fireEvent.click(screen.getByRole("button", { name: "Not needed" }));
      await settled();
      await settled();
      expect(floor.asides).toHaveLength(1);
      expect(useNeedsDismissed.getState().gone.size).toBe(0);
      expect(titles()).toEqual(["Which day?"]);
      expect(screen.getByText(/2 set aside as not needed/)).toBeTruthy();
      expect(screen.getByRole("alert").textContent).toBe("1 wasn’t taken: It asks something else now. Look at it again.");
      fireEvent.click(screen.getByRole("button", { name: "Undo" }));
      await settled();
      await settled();
      expect(floor.asides[1]).toEqual({ needs: ["q-1", "q-2"] });
      expect(titles()).toHaveLength(3);
    });

    it("lists a need again whose own item on the list couldn't be settled, and leaves it with its hub as it was", async () => {
      hub.items = [need("a", { session: "s-1", title: "Which branch?", choices: [] })];
      const floor = await setUp({ floor: view({ needs: [floorNeed("q-1", session("s-1"), { ...lately, ask: "Which branch?", revision: "r1" })] }) });
      hub.items[0]!.state = "resolved";
      fireEvent.click(screen.getByRole("checkbox", { name: "Pick Which branch?" }));
      fireEvent.click(screen.getByRole("button", { name: "Not needed" }));
      await settled();
      expect([floor.asides, titles()]).toEqual([[], ["Which branch?"]]);
      expect(screen.getByRole("alert").textContent).toContain("1 wasn’t taken");
    });

    const lineSaid = { id: "l-1", kind: "ask", to: { kind: "session", id: "s-1" }, delivery: "dismissed" };

    it("keeps a session's own question off every device while Undo is offered, and only then tells the session", async () => {
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
      vi.setSystemTime(NOW);
      const dismissLine = vi.fn(() => {
        floor.floor = view();
        return Promise.resolve(lineSaid);
      });
      useDesk.setState({ sessions: {}, hub: { dismissLine } as never });
      const floor = await setUp({ floor: view({ needs: [floorNeed("line:l-1", session("s-1"), { ...lately, revision: "r1" })] }) });
      const setAside = async () => {
        fireEvent.click(screen.getByRole("checkbox", { name: /^Pick all 1/ }));
        fireEvent.click(screen.getByRole("button", { name: "Not needed" }));
        await act(() => vi.advanceTimersByTimeAsync(0));
        expect(screen.queryByRole("button", { name: "Questions and decisions (1)" })).toBeNull();
      };
      await setAside();
      fireEvent.click(screen.getByRole("button", { name: "Undo" }));
      await act(() => vi.advanceTimersByTimeAsync(UNDO_MS));
      expect(screen.getByRole("button", { name: "Questions and decisions (1)" })).toBeTruthy();
      expect(dismissLine).not.toHaveBeenCalled();
      const kept = { needs: [{ id: "line:l-1", revision: "r1" }], why: "not_needed" };
      expect(floor.asides).toEqual([kept, { needs: ["line:l-1"] }]);

      await setAside();
      expect(floor.aside.has("line:l-1")).toBe(true);
      await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 1));
      expect(dismissLine).toHaveBeenCalledExactlyOnceWith("l-1");
      expect([useNeedsDismissed.getState().gone.size, useFloor.getState().moving]).toEqual([0, {}]);
      expect(screen.getByText("Nothing needs you.")).toBeTruthy();
    });

    const copied = (over: Partial<Need> = {}) => need("a", { session: "s-1", title: "Which branch?", choices: [], ...over });
    const floorNeeds = () => merged(useFloor.getState().hubs, useChat.getState().hubs).needs;
    const bySession = (id: string) => floorNeed(id, session("s-1"), { ...lately, ask: "Which branch?", revision: "r1" });

    it("takes a row's copy on the list with it from its own button, so nothing takes its place", async () => {
      hub.items = [copied()];
      const floor = await setUp({ floor: view({ needs: [bySession("q-1")] }) });
      expect(screen.getByText("1 waiting")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: /: not needed$/ }));
      await settled();
      await settled();
      expect(floor.aside.has("q-1")).toBe(true);
      expect(hub.items[0]!.state).toBe("dismissed");
      expect(screen.queryByText(/waiting$/)).toBeNull();
      expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
    });

    it("dismisses what a session asked at once from its own button, its copy with it, with nothing left to take back", async () => {
      hub.items = [copied()];
      const dismissLine = vi.fn(() => Promise.reject(new HubError(409, "The person set that question aside.")));
      useDesk.setState({ sessions: {}, hub: { dismissLine } as never });
      const floor = await setUp({ floor: view({ needs: [bySession("line:l-1")] }) });
      dismissLine.mockImplementation(() => {
        floor.floor = view();
        return Promise.reject(new HubError(409, "The person set that question aside."));
      });
      fireEvent.click(screen.getByRole("button", { name: /^Dismiss/ }));
      await settled();
      await settled();
      expect(dismissLine).toHaveBeenCalledExactlyOnceWith("l-1");
      expect([hub.items[0]!.state, floor.asides]).toEqual(["dismissed", []]);
      expect(screen.queryByText(/waiting$/)).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
      expect(useFloor.getState().moving).toEqual({});
    });

    it("shows what its session asks by then instead, when its hub says that it changed", async () => {
      const asks = (ask: string) => ({ "s-1": { id: "s-1", state: "asking", asked: { why: ask, ask } } });
      const dismissAsked = vi.fn(() => {
        floor.floor = view({ needs: [floorNeed("question:t2", session("s-1"), { ...lately, ask: "Which day?", revision: "r9" })] });
        return Promise.reject(new HubError(409, "This changed since you read it: read it again, then answer.", "phone_request_changed"));
      });
      useDesk.setState({ sessions: asks("Which branch?"), hub: { dismissAsked } } as never);
      const floor = await setUp({ floor: view({ needs: [bySession("question:t1")] }) });
      fireEvent.click(screen.getByRole("button", { name: /^Dismiss/ }));
      await settled();
      await settled();
      expect(dismissAsked).toHaveBeenCalledExactlyOnceWith("s-1", "question:t1");
      expect(titles()).toEqual(["Which day?"]);
      expect(screen.getByText("1 waiting")).toBeTruthy();
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it.each([
      ["its row", () => fireEvent.click(screen.getByRole("button", { name: /^Dismiss/ }))],
      [
        "the bar",
        () => {
          fireEvent.click(screen.getByRole("checkbox", { name: /^Pick all 1/ }));
          fireEvent.click(screen.getByRole("button", { name: "Not needed" }));
        },
      ],
    ])("leaves what a session asks be when that it stopped is set aside, from %s", async (_, drop) => {
      const dismissAsked = vi.fn(() => Promise.resolve({}));
      const asked = { why: "Asked", ask: "Erase the old records?", denied: { tool: "Bash", allowable: true } };
      useDesk.setState({ sessions: { "s-1": { id: "s-1", state: "asking", asked } }, hub: { dismissAsked } } as never);
      const floor = await setUp({ floor: view({ needs: [{ ...bySession("stalled:s-1"), ask: "It stopped" }] }) });
      expect(screen.queryByRole("button", { name: /^Allow/ })).toBeNull();
      drop();
      await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 500));
      expect(dismissAsked).not.toHaveBeenCalled();
      expect(floor.aside.has("stalled:s-1")).toBe(true);
    });

    it("keeps the row, and says why, when its session couldn't be told", async () => {
      useDesk.setState({ sessions: {}, hub: null as never });
      await setUp({ floor: view({ needs: [bySession("line:l-1")] }) });
      fireEvent.click(screen.getByRole("button", { name: /^Dismiss/ }));
      await settled();
      expect(screen.getByText("1 waiting")).toBeTruthy();
      expect(screen.getByRole("alert").textContent).toContain("isn’t connected to its computer");
    });

    it("leaves the session be when its copy asks something else now", async () => {
      hub.items = [copied({ revision: "r1" })];
      const dismissLine = vi.fn(() => Promise.resolve(lineSaid));
      useDesk.setState({ sessions: {}, hub: { dismissLine } as never });
      await setUp({ floor: view({ needs: [bySession("line:l-1")] }) });
      const answer = hub.answer.bind(hub);
      hub.answer = (method, path, body) => {
        if (path.endsWith("/a/dismiss")) throw new HubError(409, "That changed since you read it.");
        return answer(method, path, body);
      };
      fireEvent.click(screen.getByRole("button", { name: /^Dismiss/ }));
      await settled();
      await settled();
      expect(dismissLine).not.toHaveBeenCalled();
      expect(screen.getByRole("alert").textContent).toContain("That changed since you read it.");
    });

    it("takes its row off at once while its copy is still on its way, and dismisses it once", async () => {
      hub.items = [copied()];
      const dismissLine = vi.fn(() => Promise.resolve(lineSaid));
      useDesk.setState({ sessions: {}, hub: { dismissLine } as never });
      const floor = await setUp({ floor: view({ needs: [bySession("line:l-1")] }) });
      const answer = hub.answer.bind(hub);
      let land = (): void => undefined;
      hub.answer = (method, path, body) => (path.endsWith("/a/dismiss") ? new Promise((done) => (land = () => done(answer(method, path, body)))) : answer(method, path, body));
      const button = screen.getByRole("button", { name: /^Dismiss/ });
      fireEvent.click(button);
      await settled();
      expect([screen.queryByText(/waiting$/), dismissLine.mock.calls]).toEqual([null, []]);
      expect(useFloor.getState().moving).toEqual({ "dw/line:l-1": "aside" });
      fireEvent.click(button);
      floor.floor = view();
      land();
      await settled();
      await settled();
      expect(dismissLine).toHaveBeenCalledExactlyOnceWith("l-1");
      expect([hub.items[0]!.state, useNeedsYou.getState().settling, screen.queryByText(/waiting$/)]).toEqual(["dismissed", {}, null]);
    });

    it("leaves the session be when its snoozed copy can't be reached", async () => {
      hub.items = [copied({ state: "snoozed", snoozedUntil: new Date(NOW + 3_600_000).toISOString() })];
      const dismissLine = vi.fn(() => Promise.resolve(lineSaid));
      useDesk.setState({ sessions: {}, hub: { dismissLine } as never });
      await setUp({ floor: view({ needs: [bySession("line:l-1")] }) });
      const answer = hub.answer.bind(hub);
      hub.answer = (method, path, body) => {
        if (method === "POST") throw new TypeError("net");
        return answer(method, path, body);
      };
      const rows = shownOf(floorNeeds(), { dw: useNeedsYou.getState().items.dw! }, () => null, () => false);
      act(() => dropNeed(floorNeeds()[0]!, rows));
      await settled();
      await settled();
      expect(dismissLine).not.toHaveBeenCalled();
      expect([floorNeeds().length, useFloor.getState().moving, !!useFloor.getState().problems["dw/line:l-1"]]).toEqual([1, {}, true]);
    });

    it("lists a question again that its hub still lists once told, where the hub keeps nothing aside", async () => {
      const dismissLine = vi.fn(() => Promise.reject(new HubError(409, "That question isn't waiting on you.")));
      useDesk.setState({ sessions: {}, hub: { dismissLine } as never });
      await setUp({ floor: view({ needs: [bySession("line:l-1")] }) });
      act(() => useChat.setState({ hubFeatures: { dw: new Set([NEEDS_FEATURE]) } }));
      fireEvent.click(screen.getByRole("button", { name: /^Dismiss/ }));
      expect(screen.queryByText(/waiting$/)).toBeNull();
      await settled();
      await settled();
      expect(dismissLine).toHaveBeenCalledOnce();
      expect([screen.queryByText("1 waiting") !== null, useNeedsDismissed.getState().gone.size]).toEqual([true, 0]);
    });

    describe("as Undo is gone", () => {
      const asking = (ask: string) => ({ "s-1": { id: "s-1", state: "asking", asked: { why: ask, ask } } });
      const begin = async ({ over = {}, id = "line:l-1", items = [], sessions = {} }: { over?: object; id?: string; items?: Need[]; sessions?: object } = {}) => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        vi.setSystemTime(NOW);
        const dismissLine = vi.fn(() => Promise.resolve(lineSaid));
        const dismissAsked = vi.fn(() => Promise.resolve({}));
        useDesk.setState({ sessions, hub: { dismissLine, dismissAsked, ...over } } as never);
        hub.items = items;
        const floor = await setUp({ floor: view({ needs: [bySession(id)] }) });
        fireEvent.click(screen.getByRole("checkbox", { name: /^Pick all 1/ }));
        fireEvent.click(screen.getByRole("button", { name: "Not needed" }));
        await act(() => vi.advanceTimersByTimeAsync(0));
        return { floor, dismissLine, dismissAsked };
      };
      const later = () => act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 500));
      const said = () => ({ alert: screen.queryAllByRole("alert").map((a) => a.textContent), waiting: screen.queryByText(/waiting$/)?.textContent ?? null });
      const again = () => act(async () => void (await load("dw")));

      it("never tells a session of what was listed again elsewhere meanwhile", async () => {
        const { floor, dismissLine } = await begin();
        floor.aside.clear();
        await later();
        expect(dismissLine).not.toHaveBeenCalled();
        expect(said()).toEqual({ alert: [], waiting: "1 waiting" });
      });

      it("never tells a session of what was listed again from the group", async () => {
        const { dismissLine } = await begin();
        fireEvent.click(screen.getByRole("button", { name: "Not needed (1)" }));
        fireEvent.click(screen.getByRole("button", { name: "Undo: Which branch?" }));
        await act(() => vi.advanceTimersByTimeAsync(0));
        await later();
        expect(dismissLine).not.toHaveBeenCalled();
      });

      it("never tells a session of what is still on its way back from the group", async () => {
        const { dismissLine } = await begin();
        const reach = globalThis.fetch;
        let land = (): void => undefined;
        vi.stubGlobal("fetch", (url: string, init: RequestInit) =>
          String(url).includes("aside/undo") ? new Promise((done) => (land = () => done(reach(url, init)))) : reach(url, init),
        );
        fireEvent.click(screen.getByRole("button", { name: "Not needed (1)" }));
        fireEvent.click(screen.getByRole("button", { name: "Undo: Which branch?" }));
        await later();
        land();
        await act(() => vi.advanceTimersByTimeAsync(1));
        expect(dismissLine).not.toHaveBeenCalled();
        expect(said().waiting).toBe("1 waiting");
      });

      it("never tells a session of what Undo couldn't list again", async () => {
        const { floor, dismissLine } = await begin();
        floor.down = true;
        fireEvent.click(screen.getByRole("button", { name: "Undo" }));
        await act(() => vi.advanceTimersByTimeAsync(0));
        floor.down = false;
        await later();
        expect(floor.aside.has("line:l-1")).toBe(true);
        expect(dismissLine).not.toHaveBeenCalled();
      });

      it("never tells a session of what was set aside elsewhere since, asking something else", async () => {
        const { floor, dismissLine } = await begin();
        floor.floor = view({ needs: [{ ...bySession("line:l-1"), ask: "Which day?", revision: "r2" }] });
        floor.aside.set("line:l-1", { revision: "r2", why: "not_needed" });
        await later();
        expect(useFloor.getState().hubs.dw!.floor!.setAside!.map((n) => n.revision)).toEqual(["r2"]);
        expect(dismissLine).not.toHaveBeenCalled();
      });

      it("never dismisses what the session asks by then instead", async () => {
        const { floor, dismissAsked } = await begin({ id: "question:t1", sessions: asking("Which branch?") });
        useDesk.setState({ sessions: asking("May I delete the old one?") } as never);
        floor.floor = view({ needs: [floorNeed("question:t2", session("s-1"), { ...lately, ask: "May I delete the old one?", revision: "r9" })] });
        await later();
        expect(dismissAsked).not.toHaveBeenCalled();
      });

      it("takes a question that is answered by then, or went with its copy, as done", async () => {
        const dismissLine = vi.fn(() => Promise.reject(new HubError(409, "Already answered: the first answer to that question stands.")));
        const { floor } = await begin({ over: { dismissLine }, items: [copied()] });
        await later();
        expect(dismissLine).toHaveBeenCalledOnce();
        floor.floor = view();
        await again();
        expect(said()).toEqual({ alert: [], waiting: null });
      });

      it("lists it again once its hub is back, when it was gone", async () => {
        const { floor, dismissLine } = await begin();
        floor.down = true;
        await later();
        expect(dismissLine).not.toHaveBeenCalled();
        expect(said().alert[0]).toContain("1 wasn’t told: ");
        floor.down = false;
        await again();
        await act(() => vi.advanceTimersByTimeAsync(0));
        expect([said().waiting, floor.aside.size]).toEqual(["1 waiting", 0]);
      });

      it("says so, and lists it again, when Desk has no link to the session's computer", async () => {
        await begin();
        useDesk.setState({ hub: null } as never);
        await later();
        expect(said()).toEqual({ alert: [expect.stringContaining("isn’t connected to its computer")], waiting: "1 waiting" });
      });

      it("tells the session before that, as Desk goes", async () => {
        const { dismissLine } = await begin();
        act(() => void window.dispatchEvent(new Event("pagehide")));
        expect(dismissLine).toHaveBeenCalledExactlyOnceWith("l-1");
        await later();
        expect(dismissLine).toHaveBeenCalledOnce();
      });

      it("never tells it, as Desk goes, of what was listed again since", async () => {
        const { floor, dismissLine } = await begin();
        floor.aside.clear();
        await again();
        act(() => void window.dispatchEvent(new Event("pagehide")));
        expect(dismissLine).not.toHaveBeenCalled();
      });
    });

    it("sets aside with a copy listed in its place the need it answers", async () => {
      hub.items = [copied({ choices: [{ label: "main", then: "", suggested: true }] })];
      const floor = await setUp({ floor: view({ needs: [bySession("q-1")] }) });
      fireEvent.click(screen.getByRole("checkbox", { name: /^Pick all 1/ }));
      fireEvent.click(screen.getByRole("button", { name: "Not needed" }));
      await settled();
      await settled();
      expect([hub.items[0]!.state, floor.aside.has("q-1")]).toEqual(["dismissed", true]);
      expect(screen.queryByText(/waiting$/)).toBeNull();
    });

    it("sets aside with a copy the need it answers, from the copy's own page", async () => {
      hub.items = [copied({ choices: [{ label: "main", then: "", suggested: true }] })];
      const floor = await setUp({ floor: view({ needs: [bySession("q-1")] }) });
      cleanup();
      render(<DecisionCard hubId="dw" need={useNeedsYou.getState().items.dw![0]!} />);
      fireEvent.click(screen.getByRole("button", { name: "Not needed any more" }));
      await settled();
      await settled();
      expect([hub.items[0]!.state, floor.aside.has("q-1")]).toEqual(["dismissed", true]);
    });

    it("lists the need again with the copy's own Undo, wherever both were set aside", async () => {
      hub.items = [copied({ choices: [{ label: "main", then: "", suggested: true }] })];
      const floor = await setUp({ floor: view({ needs: [bySession("q-1")] }) });
      const both = () => [hub.items[0]!.state, floor.aside.has("q-1")];
      const press = async (name: string | RegExp) => {
        fireEvent.click(screen.getByRole("button", { name }));
        await settled();
        await settled();
      };
      const openCopy = () => {
        cleanup();
        render(<DecisionCard hubId="dw" need={useNeedsYou.getState().items.dw![0]!} />);
      };
      fireEvent.click(screen.getByRole("checkbox", { name: /^Pick all 1/ }));
      await press("Not needed");
      expect(both()).toEqual(["dismissed", true]);
      openCopy();
      await press("Undo");
      expect(both()).toEqual(["open", false]);
      openCopy();
      await press("Not needed any more");
      expect(both()).toEqual(["dismissed", true]);
      openCopy();
      await press("Undo");
      expect(both()).toEqual(["open", false]);
    });

    it("takes the copy with it from a row elsewhere too, even one the list shows in its place, and says there why it couldn't", async () => {
      const choices = [{ label: "main", then: "", suggested: true }];
      hub.items = [copied({ choices })];
      const floor = await setUp({ floor: view({ needs: [bySession("q-1")] }) });
      const [shown] = shownOf(floorNeeds(), { dw: useNeedsYou.getState().items.dw! }, () => null, () => false);
      expect([shown!.need, shown!.item!.id]).toEqual([null, "a"]);
      const asked = floorNeeds()[0]!;
      hub.items[0]!.state = "resolved";
      act(() => dropNeed(asked, [shown!]));
      await settled();
      expect(useFloor.getState().problems["dw/q-1"]).toBeTruthy();
      expect(floor.asides).toEqual([]);
      hub.items = [copied({ choices })];
      act(() => dropNeed(asked, [shown!]));
      await settled();
      expect([hub.items[0]!.state, floor.aside.has("q-1"), useFloor.getState().problems]).toEqual(["dismissed", true, {}]);
    });
  });

  it("snoozes nothing whose snooze would leave its need waiting", async () => {
    const asked = floorNeed("q-1", session("s-1"), { ask: "Which branch?", since: new Date(NOW - 60_000).toISOString() });
    useFloor.setState({ hubs: { dw: ready(view({ needs: [asked] })) } });
    hub.items = [need("a", { session: "s-1", title: "Which branch?", choices: [] })];
    await needsMoved(dw);
    render(<NeedsPage />);
    fireEvent.click(screen.getByRole("checkbox", { name: "Pick Which branch?" }));
    expect((screen.getByRole("button", { name: /^Snooze/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("picks the row that has focus with Space, even when rows came in above it", async () => {
    hub.items = [need("a"), need("b", { since: new Date(NOW - 120_000).toISOString() })];
    await needsMoved(dw);
    render(<NeedsPage />);
    const b = screen.getByText("Erase the staging records b?").closest("button")!;
    b.focus();
    fireEvent.focus(b);
    hub.items = [need("z", { since: new Date(NOW).toISOString() }), ...hub.items];
    await act(() => needsMoved(dw));
    fireEvent.keyDown(document.activeElement!, { key: " " });
    expect(screen.getByRole("checkbox", { name: "Pick Erase the staging records b?" })).toHaveProperty("checked", true);
    expect(screen.getByRole("checkbox", { name: "Pick Erase the staging records z?" })).toHaveProperty("checked", false);
  });

  it("answers from the row in one click, as read: it leaves at once, and comes back with the hub's words when refused", async () => {
    hub.items = [need("a", { revision: "r1" }), need("b")];
    await needsMoved(dw);
    render(<NeedsPage />);
    fireEvent.click(screen.getByRole("button", { name: "Keep them: Erase the staging records a?" }));
    expect(screen.queryByText("Erase the staging records a?")).toBeNull();
    await settled();
    expect(hub.calls.at(-1)).toEqual({ method: "POST", path: "/api/desk/needs-you/a/answer", body: { answer: "Keep them", revision: "r1" } });
    expect(screen.getByRole("status").textContent).toContain("You answered: Keep them");
    const answer = hub.answer.bind(hub);
    hub.answer = (method, path, body) => {
      if (path.endsWith("/b/answer")) throw new HubError(400, "acme-web stopped asking that.");
      return answer(method, path, body);
    };
    fireEvent.click(screen.getByRole("button", { name: "Erase them: Erase the staging records b?" }));
    await settled();
    expect(screen.getByRole("alert").textContent).toContain("acme-web stopped asking that.");
    expect(screen.getByText("Erase the staging records b?")).toBeTruthy();
    hub.items[1]!.state = "resolved";
    fireEvent.click(screen.getByRole("button", { name: "Erase them: Erase the staging records b?" }));
    await settled();
    expect(screen.queryByText("Erase the staging records b?")).toBeNull();
  });

  it("takes back what it settled, from its row", async () => {
    hub.items = [need("a")];
    await needsMoved(dw);
    render(<NeedsPage />);
    fireEvent.click(screen.getByRole("button", { name: "Keep them: Erase the staging records a?" }));
    await settled();
    fireEvent.click(screen.getByRole("button", { name: "Undo: Erase the staging records a?" }));
    await settled();
    expect(hub.calls.at(-1)?.path).toBe("/api/desk/needs-you/a/undo");
    expect(screen.getByRole("button", { name: "Keep them: Erase the staging records a?" })).toBeTruthy();
  });

  it("only opens a plan not looked at yet, never asking to look at it first", async () => {
    hub.items = [need("i", { title: "Run the nightly plan?", plan: { id: "p1", revision: 1 } as never, choices: [{ label: "Approve and run", suggested: true }] })];
    await needsMoved(dw);
    render(<NeedsPage />);
    expect(screen.getByText("Run the nightly plan?")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Approve and run: Run the nightly plan?" })).toBeNull();
    expect(screen.queryByText("Look at it first")).toBeNull();
  });

  it("lists a session's request to allow once with the list's word of it, and allows it in one click", async () => {
    const decide = vi.fn(() => Promise.resolve());
    const ask = approval("p-1", "s-1", { ...lately, ask: "Run npm test?" });
    useFloor.setState({ hubs: { dw: ready(view({ needs: [ask] })) }, decide });
    hub.items = [need("i", { kind: "approval", session: "s-1", title: "acme-web wants to run its tests" })];
    await needsMoved(dw);
    render(<NeedsPage />);
    expect(screen.queryByText("acme-web wants to run its tests")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Allow “Run npm test\?”/ }));
    expect(decide).toHaveBeenCalledWith("dw", expect.objectContaining({ id: "p-1", key: "dw/p-1" }), "allow");
  });

  it("allows what a session asks in one click, and lists another item about that session beside it", async () => {
    const decide = vi.fn(() => Promise.resolve());
    const ask = approval("p-1", "s-1", { ...lately, ask: "Run npm test?" });
    useFloor.setState({ hubs: { dw: ready(view({ needs: [ask] })) }, decide });
    hub.items = [need("i", { session: "s-1", title: "acme-web wants to run its tests" })];
    await needsMoved(dw);
    render(<NeedsPage />);
    expect(screen.getByText("acme-web wants to run its tests")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Allow “Run npm test\?”/ }));
    expect(decide).toHaveBeenCalledWith("dw", expect.objectContaining({ id: "p-1", key: "dw/p-1" }), "allow");
  });

  it("answers a session's question once, by the choices the list gave it, straight to the session", async () => {
    const asked = floorNeed("q-1", session("s-1"), { ...lately, ask: "Ship it?" });
    useFloor.setState({ hubs: { dw: ready(view({ needs: [asked] })) } });
    hub.items = [need("i", { session: "s-1", title: "acme-web asks: ship it?", choices: [{ label: "Ship it", suggested: true }, { label: "Wait", suggested: false }] })];
    await needsMoved(dw);
    render(<NeedsPage />);
    expect(screen.queryByText("Ship it?")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Ship it: acme-web asks: ship it?" }));
    await settled();
    expect(hub.calls.at(-1)).toMatchObject({ path: "/api/desk/needs-you/i/answer", body: { answer: "Ship it" } });
  });

  it("keeps a card's requests snoozed with the item that decides them, and gone with it once answered", async () => {
    const ask = approval("p-1", "s-1", { ...lately, ask: "Run npm test?", answer: { kind: "decide", at: { kind: "batch", batch: "b1", requestIds: ["p-1"] } } });
    const card = { approval: { batch: "b1", card: "c1", since: "" } } as Partial<Need>;
    useFloor.setState({ hubs: { dw: ready(view({ needs: [ask] })) } });
    hub.items = [need("i", { ...card, state: "snoozed", snoozedUntil: "2026-12-22T10:00:00Z" })];
    await needsMoved(dw);
    render(<NeedsPage />);
    expect(screen.queryByText("Approve running npm test")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Snoozed (1)" }));
    expect(screen.getByText("Approve running npm test")).toBeTruthy();
    cleanup();
    hub.items = [need("i", { ...card, state: "answered", settledAt: new Date(NOW + 60_000).toISOString() })];
    useFloor.setState({ hubs: { dw: ready(view({ needs: [ask], asOf: new Date(NOW).toISOString() })) } });
    await needsMoved(dw);
    render(<NeedsPage />);
    expect(screen.queryByText("Approve running npm test")).toBeNull();
    expect(screen.getByText("Nothing needs you.")).toBeTruthy();
  });

  it("never lets an item only about the same session put off, settle or answer what the session asks", async () => {
    const ask = approval("p-1", "s-1", { ask: "Run npm test?", since: new Date(NOW - 60_000).toISOString() });
    useFloor.setState({ hubs: { dw: ready(view({ needs: [ask], asOf: new Date(NOW).toISOString() })) } });
    hub.items = [need("i", { session: "s-1", state: "snoozed", snoozedUntil: "2026-12-22T10:00:00Z" })];
    await needsMoved(dw);
    render(<NeedsPage />);
    expect(titles()).toEqual(["Approve running npm test"]);
    fireEvent.click(screen.getByRole("button", { name: "Snoozed (1)" }));
    expect(titles()).toEqual(["Approve running npm test", "Erase the staging records i?"]);
    cleanup();
    hub.items = [need("i", { session: "s-1", state: "answered", settledAt: new Date(NOW + 60_000).toISOString() })];
    await needsMoved(dw);
    render(<NeedsPage />);
    expect(screen.getByText("Approve running npm test")).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Allow “Run npm test\?”/ })).toBeTruthy();
  });

  it("keeps a session's request to allow while only another of its approvals was settled", async () => {
    useFloor.setState({ hubs: { dw: ready(view({ needs: [approval("p-1", "s-1", { ...lately, ask: "Run npm test?" })], asOf: new Date(NOW).toISOString() })) } });
    hub.items = [need("i", { kind: "approval", session: "s-1", state: "answered", settledAt: new Date(NOW + 60_000).toISOString() })];
    await needsMoved(dw);
    render(<NeedsPage />);
    expect(screen.getByRole("button", { name: /^Allow “Run npm test\?”/ })).toBeTruthy();
  });

  it("takes a session's question as settled only once the list's item answered it", async () => {
    const ask = floorNeed("q-1", session("s-1"), { ...lately, ask: "Ship it?" });
    const choices = [{ label: "Ship it", suggested: true }];
    useFloor.setState({ hubs: { dw: ready(view({ needs: [ask], asOf: new Date(NOW).toISOString() })) } });
    const settledAt = new Date(NOW + 60_000).toISOString();
    hub.items = [need("i", { session: "s-1", choices, state: "dismissed", settledAt })];
    await needsMoved(dw);
    render(<NeedsPage />);
    expect(screen.getByText("Ship it?")).toBeTruthy();
    cleanup();
    hub.items = [need("i", { session: "s-1", choices, state: "answered", settledAt })];
    await needsMoved(dw);
    render(<NeedsPage />);
    expect(screen.queryByText("Ship it?")).toBeNull();
  });

  it("never lets a plan of a session's stand for the question the session asks", async () => {
    useFloor.setState({ hubs: { dw: ready(view({ needs: [floorNeed("q-1", session("s-1"), { ...lately, ask: "Ship it?" })] })) } });
    hub.items = [need("i", { session: "s-1", title: "Run the nightly plan?", plan: { id: "p1", revision: 1 } as never, choices: [{ label: "Approve and run", suggested: true }] })];
    await needsMoved(dw);
    render(<NeedsPage />);
    expect(screen.getByText("Ship it?")).toBeTruthy();
    expect(screen.getByText("Run the nightly plan?")).toBeTruthy();
  });

  it("answers once, however fast it is clicked", async () => {
    hub.items = [need("a")];
    await needsMoved(dw);
    void settleNeed("dw", hub.items[0]!, { act: "answer", answer: "Keep them" });
    void settleNeed("dw", hub.items[0]!, { act: "answer", answer: "Keep them" });
    await settled();
    expect(hub.calls.filter((c) => c.path === "/api/desk/needs-you/a/answer")).toHaveLength(1);
  });

  it("never brings back as open what was answered while an older read was on its way", async () => {
    hub.items = [need("a")];
    await needsMoved(dw);
    let release: () => void = () => undefined;
    const list = hub.answer.bind(hub);
    hub.answer = (method, path, body) => {
      if (method !== "GET") return list(method, path, body);
      const was = structuredClone(list(method, path, body));
      return new Promise((done) => (release = () => done(was)));
    };
    const reading = needsMoved(dw);
    hub.answer = list;
    await settleNeed("dw", useNeedsYou.getState().items.dw![0]!, { act: "answer", answer: "Keep them" });
    release();
    await reading;
    expect(useNeedsYou.getState().items.dw![0]!.state).toBe("answered");
  });

  it("keeps a newer read over an older one that lands after it", async () => {
    hub.items = [need("a")];
    await needsMoved(dw);
    let release: () => void = () => undefined;
    const list = hub.answer.bind(hub);
    hub.answer = (method, path, body) => {
      if (method !== "GET") return list(method, path, body);
      const was = structuredClone(list(method, path, body));
      return new Promise((done) => (release = () => done(was)));
    };
    const older = needsMoved(dw);
    hub.answer = list;
    await settleNeed("dw", useNeedsYou.getState().items.dw![0]!, { act: "answer", answer: "Keep them" });
    await needsMoved(dw);
    release();
    await older;
    expect(useNeedsYou.getState().items.dw![0]!.state).toBe("answered");
  });

  it("offers Undo again, with the hub's words, when it can't take it back", async () => {
    hub.items = [need("a")];
    await needsMoved(dw);
    render(<NeedsPage />);
    fireEvent.click(screen.getByRole("button", { name: "Keep them: Erase the staging records a?" }));
    await settled();
    const answer = hub.answer.bind(hub);
    hub.answer = (method, path, body) => {
      if (path.endsWith("/a/undo")) throw new HubError(409, "It already went to acme-web.");
      return answer(method, path, body);
    };
    fireEvent.click(screen.getByRole("button", { name: "Undo: Erase the staging records a?" }));
    await settled();
    expect(screen.getByRole("alert").textContent).toContain("It already went to acme-web.");
    expect(screen.getByRole("button", { name: "Undo: Erase the staging records a?" })).toBeTruthy();
  });
});

describe("Needs you's view", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    useFloor.setState({ hubs: { dw: ready(view()) } });
  });
  afterEach(() => vi.useRealTimers());

  it("lists everything that waits when nothing is picked, and goes back to it from an item", async () => {
    hub.items = [need("a")];
    await needsMoved(dw);
    render(<NeedsView />);
    expect(screen.getByRole("heading", { name: "Needs you" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Keep them: Erase the staging records a?" })).toBeTruthy();
    act(() => openNeed("dw", "a"));
    fireEvent.click(screen.getByRole("button", { name: "← Everything that needs you" }));
    expect(useNeedsYou.getState().picked).toBeNull();
    expect(screen.getByRole("heading", { name: "Needs you" })).toBeTruthy();
  });

  it("opens each item afresh, never keeping the last one's place", async () => {
    hub.items = [need("a"), need("b")];
    await needsMoved(dw);
    act(() => openNeed("dw", "a"));
    render(<NeedsView />);
    const first = screen.getByRole("main");
    act(() => openNeed("dw", "b"));
    expect(screen.getByRole("heading", { name: "Erase the staging records b?" })).toBeTruthy();
    expect(screen.getByRole("main")).not.toBe(first);
  });

  it("never shows another item for one no hub lists: it looks, then lets it go", async () => {
    hub.items = [need("a")];
    await needsMoved(dw);
    openNeed("dw", "gone");
    render(<NeedsView />);
    expect(screen.getByRole("status").textContent).toBe("Looking for it…");
    await settled();
    expect(useNeedsYou.getState().picked).toBeNull();
    expect(screen.queryByRole("heading", { name: "Erase the staging records a?" })).toBeNull();
    expect(screen.getByRole("heading", { name: "Needs you" })).toBeTruthy();
  });
});

describe("the card", () => {
  const shown = async (n: Need) => {
    hub.items = [n];
    await needsMoved(dw);
    const Live = () => <DecisionCard hubId="dw" need={useNeedsYou((s) => s.items.dw![0]!)} />;
    render(<Live />);
  };
  const posted = (): NeedAct | undefined => {
    const call = hub.calls.findLast((c) => c.method === "POST");
    if (!call) return undefined;
    const name = call.path.split("/").at(-1)!;
    return { act: name, ...(call.body as object) } as NeedAct;
  };

  it("answers with the suggestion picked, or what you wrote over it", async () => {
    expect(answerOf("Keep them", "  ")).toBe("Keep them");
    expect(answerOf("Keep them", "Erase half")).toBe("Erase half");
    await shown(need("a"));
    expect(screen.getByText("Desk suggests")).toBeTruthy();
    expect(screen.getByText("acme-web erases them now.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Your own answer"), { target: { value: "Erase only last week's" } });
    fireEvent.click(screen.getByRole("button", { name: "Answer" }));
    await settled();
    expect(posted()).toEqual({ act: "answer", answer: "Erase only last week's" });
    expect(screen.getByText("You answered: Erase only last week's")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await settled();
    expect(screen.getByRole("button", { name: "Answer" })).toBeTruthy();
  });

  it("opens the session a session's dialog holds, for you to answer it in its terminal", async () => {
    const waiting = { id: "s-9", name: "infra-fix", state: "blocked" } as unknown as import("../hub/types").Session;
    useDesk.setState({ sessions: { "s-9": waiting }, openId: null });
    await shown(
      need("a", {
        kind: "followup",
        title: "infra-fix is waiting for you to trust /home/person/dev/infra",
        choices: [],
        forYou: true,
        session: "s-9",
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(useDesk.getState().openId).toBe("s-9");
    expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
    cleanup();
    useDesk.setState({ sessions: {}, openId: null });
    await shown(need("b", { session: "s-gone" }));
    expect(screen.queryByRole("button", { name: "Open" })).toBeNull();
  });

  it("snoozes from its menu and wakes again", async () => {
    await shown(need("a"));
    fireEvent.click(screen.getByRole("button", { name: "Snooze ▾" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Until tomorrow/ }));
    await settled();
    expect(posted()).toEqual({ act: "snooze", until: "tomorrow" });
    fireEvent.click(screen.getByRole("button", { name: "Wake it now" }));
    await settled();
    expect(posted()).toEqual({ act: "wake" });
  });

  it("leaves it to Desk only when Desk suggests something, and says what the hub refused", async () => {
    await shown(need("a", { choices: [{ label: "Erase them", suggested: false }] }));
    expect(screen.queryByRole("button", { name: "You decide, Desk" })).toBeNull();
    cleanup();
    await shown(need("b"));
    hub.items[0]!.state = "resolved";
    fireEvent.click(screen.getByRole("button", { name: "You decide, Desk" }));
    await settled();
    expect(screen.getByRole("alert").textContent).toContain("already settled");
  });

  it("folds once settled, with Undo only where it can be taken back", async () => {
    await shown(need("a", { state: "resolved", result: "The session went ahead without your answer.", undo: false }));
    expect(screen.getByText("The session went ahead without your answer.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Answer" })).toBeNull();
    cleanup();
    await shown(need("b", { state: "dismissed", result: "Marked as not needed. Desk stopped tracking it.", undo: true }));
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await settled();
    expect(posted()).toEqual({ act: "undo" });
    expect(screen.getByRole("button", { name: "Answer" })).toBeTruthy();
  });

  it("is an approval's own card, or a plan's, settled only by deciding it there", async () => {
    const since = "2026-12-22T06:10:00.123456Z";
    await shown(need("a", { kind: "approval", title: "Robin wants to explain 2 bank transactions", approval: { batch: "b1", card: "c1", since } }));
    expect(screen.getByRole("group", { name: "Approval" }).textContent).toBe(`dw b1 c1 ${since}: Robin wants to explain 2 bank transactions`);
    for (const settles of ["Answer", "Not needed any more", "You decide, Desk", "Done"]) expect(screen.queryByRole("button", { name: settles })).toBeNull();
    expect(screen.queryByLabelText("Your own answer")).toBeNull();
    expect(screen.queryByRole("radiogroup", { name: "Your answer" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Snooze ▾" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /1 hour/ }));
    await settled();
    expect(posted()).toEqual({ act: "snooze", until: "hour" });
    cleanup();
    await shown(need("b", { kind: "approval", plan: { id: "p1", revision: 2 } }));
    expect(screen.getByRole("group", { name: "Plan" }).textContent).toBe("p1 at 2");
    expect(screen.queryByRole("button", { name: "Answer" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Not needed any more" })).toBeNull();
  });

  it("is a Slack draft's own card, sent or not only there", async () => {
    await shown(need("d", { kind: "approval", title: "Robin wants to post to #ops in Acme, as you", source: "Robin", draft: { id: "d1" } }));
    expect(screen.getByRole("group", { name: "Slack draft" }).textContent).toBe("dw d1 by Robin");
    for (const settles of ["Answer", "Not needed any more", "You decide, Desk", "Done"]) expect(screen.queryByRole("button", { name: settles })).toBeNull();
    expect(screen.queryByLabelText("Your own answer")).toBeNull();
  });

  it("is a plan kept on another hub, decided here with its own choices and said plainly where it is", async () => {
    useChat.setState({ hubs: [{ ...dw, local: false, label: "Team hub" }] });
    await shown(need("c", { kind: "approval", plan: { id: "p1", revision: 1 }, choices: [{ label: "Approve and run", then: "Desk starts its tickets as the plan says.", suggested: false }] }));
    expect(screen.queryByRole("group", { name: "Plan" })).toBeNull();
    expect(screen.getByText(/this one is on Team hub: decide it here/)).toBeTruthy();
    expect(screen.queryByLabelText("Your own answer")).toBeNull();
    for (const settles of ["Not needed any more", "You decide, Desk"]) expect(screen.queryByRole("button", { name: settles })).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: /Approve and run/ }));
    fireEvent.click(screen.getByRole("button", { name: "Answer" }));
    await settled();
    expect(posted()).toEqual({ act: "answer", answer: "Approve and run" });
  });

  it("is marked done when it is something only you can do", async () => {
    await shown(need("a", { kind: "followup", blocking: false, choices: [], forYou: true }));
    expect(screen.queryByRole("button", { name: "Answer" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await settled();
    expect(posted()).toEqual({ act: "done" });
  });
});

describe("the popup", () => {
  it("carries the item it pops up", () => {
    const firing = {
      id: "dw/desk/m1",
      hubId: "dw",
      agentId: "desk",
      agent: "Desk",
      agentKey: "dw/desk",
      messageId: "m1",
      sentAt: NOW,
      notification: { id: "n1", title: "Erase the staging records?", importance: "important" as const, needs: "a" },
    };
    expect(notifying({}, firing, NOW)?.notice).toMatchObject({ needs: "a", important: true });
    expect(notifying({}, { ...firing, notification: { ...firing.notification, needs_kind: "decision" } }, NOW)?.notice?.needsKind).toBe("decision");
    expect(notifying({}, { ...firing, notification: { ...firing.notification, needs_kind: "message" } }, NOW)?.notice?.needsKind).toBe("message");
    expect(notifying({}, { ...firing, notification: { ...firing.notification, needs_kind: "gossip" } }, NOW)?.notice?.needsKind).toBeUndefined();
    expect(notifying({}, { ...firing, notification: { id: "n2", title: "Merged" } }, NOW)?.notice?.needs).toBeUndefined();
  });

  it("is marked as Needs you in History", () => {
    const row = {
      id: "n1",
      agent_id: "desk",
      kind: "needs_you" as const,
      title: "Erase the staging records?",
      body: "",
      open: null,
      importance: "normal" as const,
      held: null,
      state: "dismissed" as const,
      acted_at: null,
      acted_on: "Desk",
      session_id: null,
      message_id: "m1",
      created_at: new Date(NOW).toISOString(),
      item: "a",
    };
    expect(chipsOf(row, NOW, false).map((c) => c.text)).toEqual(["Needs you", "Dismissed on Desk"]);
  });
});
