import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HubAccount } from "../chat/types";
import { HubError } from "../hub/client";
import type { Need, NeedAct } from "./api";
import { approval, need as floorNeed, ready, session, view } from "../floor/testing";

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
const { actOnNeed, dialogHeard, needsMoved, openNeed, resetNeeds, settleNeed, useNeedsYou } = await import("./store");
const { useFloor } = await import("../floor/store");
const { NeedsView } = await import("./NeedsView");
const { DecisionCard, answerOf } = await import("./NeedsView");
const { NeedsSection, rowMeta } = await import("./NeedsSection");
const { notifying } = await import("../alarms/alarm");
const { chipsOf } = await import("../notices/NoticesView");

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

  it("says who it is from, what waits or what it is, and for how long", () => {
    expect(rowMeta(need("a"), NOW)).toBe("acme-web · a session waits · 3 hours");
    expect(rowMeta(need("b", { blocking: false, kind: "followup", source: undefined }), NOW)).toBe("Follow-up · 3 hours");
    expect(rowMeta(need("c", { blocking: false, kind: "message", source: "Slack message from bo" }), NOW)).toBe("Slack message from bo · Slack message · 3 hours");
    expect(rowMeta(need("d", { blocking: false, kind: "invite", source: "Invitation from Ann" }), NOW)).toBe("Invitation from Ann · Invitation · 3 hours");
    expect(rowMeta(need("e", { blocking: false, kind: "ticket", source: "Web" }), NOW)).toBe("Web · Ticket · 3 hours");
  });

  it("opens an item in Needs you", () => {
    openNeed("dw", "a");
    expect(useDesk.getState().view).toBe("needs");
    expect(useNeedsYou.getState().picked).toEqual({ hubId: "dw", id: "a" });
  });
});

describe("the sidebar", () => {
  beforeEach(() => useFloor.setState({ hubs: { dw: ready(view()) }, deciding: {}, problems: {}, answered: {} }));

  it("groups what waits, folds the snoozed, and opens a row's item", async () => {
    hub.items = [need("a"), need("b", { blocking: false, title: "Reply to the auditors" }), need("c", { state: "snoozed", title: "Rename the service" })];
    await needsMoved(dw);
    render(<NeedsSection />);
    expect(screen.getByRole("list", { name: "Blocking work" }).textContent).toContain("Erase the staging records a?");
    expect(screen.getByRole("list", { name: "Waiting on you" }).textContent).toContain("Reply to the auditors");
    expect(screen.queryByText("Rename the service")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show 1 snoozed" }));
    expect(screen.getByText("Rename the service")).toBeTruthy();
    fireEvent.click(screen.getByText("Reply to the auditors"));
    expect(useNeedsYou.getState().picked).toEqual({ hubId: "dw", id: "b" });
  });

  it("is always there: reading, then nothing needs you once every hub was read", async () => {
    useFloor.setState({ hubs: {} });
    hub.items = [need("a", { state: "answered" })];
    render(<NeedsSection />);
    expect(screen.getByRole("region", { name: "Needs you" }).textContent).toContain("Reading what needs you…");
    await act(() => needsMoved(dw));
    act(() => useFloor.setState({ hubs: { dw: ready(view()) } }));
    expect(screen.getByText("Nothing needs you")).toBeTruthy();
  });

  it("says when a hub's list couldn't be read, and reads it again on Try again", async () => {
    hub.answer = () => {
      throw new HubError(500, "The hub is restarting.");
    };
    render(<NeedsSection />);
    await act(() => needsMoved(dw));
    expect(screen.getByRole("alert").textContent).toContain("Couldn’t read Needs you from DW.");
    expect(screen.queryByText("Nothing needs you")).toBeNull();
    hub = new NeedsHub();
    hubs.set("dw", hub);
    hub.items = [need("a")];
    useFloor.setState({ load: vi.fn(() => Promise.resolve()) });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await settled();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Erase the staging records a?")).toBeTruthy();
  });

  it("answers from the row in one click, as read: it leaves at once, and comes back with the hub's words when refused", async () => {
    hub.items = [need("a", { revision: "r1" }), need("b")];
    await needsMoved(dw);
    render(<NeedsSection />);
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
    render(<NeedsSection />);
    fireEvent.click(screen.getByRole("button", { name: "Keep them: Erase the staging records a?" }));
    await settled();
    fireEvent.click(screen.getByRole("button", { name: "Undo: Erase the staging records a?" }));
    await settled();
    expect(hub.calls.at(-1)?.path).toBe("/api/desk/needs-you/a/undo");
    expect(screen.getByRole("button", { name: "Keep them: Erase the staging records a?" })).toBeTruthy();
  });

  it("lists a session's request to allow once with the list's word of it, and allows it in one click", async () => {
    const decide = vi.fn(() => Promise.resolve());
    const ask = approval("p-1", "s-1", { ask: "Run npm test?" });
    useFloor.setState({ hubs: { dw: ready(view({ needs: [ask] })) }, decide });
    hub.items = [need("i", { kind: "approval", session: "s-1", title: "acme-web wants to run its tests" })];
    await needsMoved(dw);
    render(<NeedsSection />);
    expect(screen.queryByText("acme-web wants to run its tests")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Allow “Run npm test\?”/ }));
    expect(decide).toHaveBeenCalledWith("dw", expect.objectContaining({ id: "p-1", key: "dw/p-1" }), "allow");
  });

  it("allows what a session asks in one click, and lists another item about that session beside it", async () => {
    const decide = vi.fn(() => Promise.resolve());
    const ask = approval("p-1", "s-1", { ask: "Run npm test?" });
    useFloor.setState({ hubs: { dw: ready(view({ needs: [ask] })) }, decide });
    hub.items = [need("i", { session: "s-1", title: "acme-web wants to run its tests" })];
    await needsMoved(dw);
    render(<NeedsSection />);
    expect(screen.getByText("acme-web wants to run its tests")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Allow “Run npm test\?”/ }));
    expect(decide).toHaveBeenCalledWith("dw", expect.objectContaining({ id: "p-1", key: "dw/p-1" }), "allow");
  });

  it("answers a session's question once, by the choices the list gave it, straight to the session", async () => {
    const asked = floorNeed("q-1", session("s-1"), { ask: "Ship it?" });
    useFloor.setState({ hubs: { dw: ready(view({ needs: [asked] })) } });
    hub.items = [need("i", { session: "s-1", title: "acme-web asks: ship it?", choices: [{ label: "Ship it", suggested: true }, { label: "Wait", suggested: false }] })];
    await needsMoved(dw);
    render(<NeedsSection />);
    expect(screen.queryByText("Ship it?")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Ship it: acme-web asks: ship it?" }));
    await settled();
    expect(hub.calls.at(-1)).toMatchObject({ path: "/api/desk/needs-you/i/answer", body: { answer: "Ship it" } });
  });

  it("keeps a card's requests snoozed with the item that decides them, and gone with it once answered", async () => {
    const ask = approval("p-1", "s-1", { ask: "Run npm test?", answer: { kind: "decide", at: { kind: "batch", batch: "b1", requestIds: ["p-1"] } } });
    const card = { approval: { batch: "b1", card: "c1", since: "" } } as Partial<Need>;
    useFloor.setState({ hubs: { dw: ready(view({ needs: [ask] })) } });
    hub.items = [need("i", { ...card, state: "snoozed", snoozedUntil: "2026-12-22T10:00:00Z" })];
    await needsMoved(dw);
    render(<NeedsSection />);
    expect(screen.queryByText("Wants to Run npm test?")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show 1 snoozed" }));
    expect(screen.getByText("Wants to Run npm test?")).toBeTruthy();
    cleanup();
    hub.items = [need("i", { ...card, state: "answered", settledAt: new Date(NOW + 60_000).toISOString() })];
    useFloor.setState({ hubs: { dw: ready(view({ needs: [ask], asOf: new Date(NOW).toISOString() })) } });
    await needsMoved(dw);
    render(<NeedsSection />);
    expect(screen.queryByText("Wants to Run npm test?")).toBeNull();
    expect(screen.getByText("Nothing needs you")).toBeTruthy();
  });

  it("never lets an item only about the same session put off, settle or answer what the session asks", async () => {
    const ask = approval("p-1", "s-1", { ask: "Run npm test?" });
    useFloor.setState({ hubs: { dw: ready(view({ needs: [ask], asOf: new Date(NOW).toISOString() })) } });
    hub.items = [need("i", { session: "s-1", state: "snoozed", snoozedUntil: "2026-12-22T10:00:00Z" })];
    await needsMoved(dw);
    render(<NeedsSection />);
    expect(within(screen.getByRole("list", { name: "Blocking work" })).getByText("Run npm test?")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show 1 snoozed" }));
    expect(within(screen.getByRole("list", { name: "Snoozed" })).queryByText("Run npm test?")).toBeNull();
    cleanup();
    hub.items = [need("i", { session: "s-1", state: "answered", settledAt: new Date(NOW + 60_000).toISOString() })];
    await needsMoved(dw);
    render(<NeedsSection />);
    expect(screen.getByText("Run npm test?")).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Allow “Run npm test\?”/ })).toBeTruthy();
  });

  it("keeps a session's request to allow while only another of its approvals was settled", async () => {
    useFloor.setState({ hubs: { dw: ready(view({ needs: [approval("p-1", "s-1", { ask: "Run npm test?" })], asOf: new Date(NOW).toISOString() })) } });
    hub.items = [need("i", { kind: "approval", session: "s-1", state: "answered", settledAt: new Date(NOW + 60_000).toISOString() })];
    await needsMoved(dw);
    render(<NeedsSection />);
    expect(screen.getByRole("button", { name: /^Allow “Run npm test\?”/ })).toBeTruthy();
  });

  it("takes a session's question as settled only once the list's item answered it", async () => {
    const ask = floorNeed("q-1", session("s-1"), { ask: "Ship it?" });
    const choices = [{ label: "Ship it", suggested: true }];
    useFloor.setState({ hubs: { dw: ready(view({ needs: [ask], asOf: new Date(NOW).toISOString() })) } });
    const settledAt = new Date(NOW + 60_000).toISOString();
    hub.items = [need("i", { session: "s-1", choices, state: "dismissed", settledAt })];
    await needsMoved(dw);
    render(<NeedsSection />);
    expect(screen.getByText("Ship it?")).toBeTruthy();
    cleanup();
    hub.items = [need("i", { session: "s-1", choices, state: "answered", settledAt })];
    await needsMoved(dw);
    render(<NeedsSection />);
    expect(screen.queryByText("Ship it?")).toBeNull();
  });

  it("never lets a plan of a session's stand for the question the session asks", async () => {
    useFloor.setState({ hubs: { dw: ready(view({ needs: [floorNeed("q-1", session("s-1"), { ask: "Ship it?" })] })) } });
    hub.items = [need("i", { session: "s-1", title: "Run the nightly plan?", plan: { id: "p1", revision: 1 } as never, choices: [{ label: "Approve and run", suggested: true }] })];
    await needsMoved(dw);
    render(<NeedsSection />);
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
    render(<NeedsSection />);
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

describe("its page", () => {
  beforeEach(() => useFloor.setState({ hubs: { dw: ready(view()) } }));

  it("lists everything that waits when nothing is picked", async () => {
    hub.items = [need("a")];
    await needsMoved(dw);
    render(<NeedsView />);
    expect(screen.getByRole("heading", { name: "Needs you" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Keep them: Erase the staging records a?" })).toBeTruthy();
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
