// A boss's plan, end to end against a fake hub: Desk's own client over a
// transport that answers the plan, board and engine routes as the hub does
// and announces on its events socket what changed, and the Floor read over
// `fetch` from the same hub. Sarah's plan is approved from her DM, or from
// the Floor; either way it runs (its first wave's sessions start, and both
// say so). A revision Sarah made meanwhile is shown, and asked again.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Board, PANEL_OVERLAY_PX } from "../board/BoardView";
import { useBoard } from "../board/store";
import { setBoardView, useBoardViews } from "../board/views";
import { useChat } from "../chat/store";
import { RightNow } from "../floor/RightNow";
import { useFloor, watchFloor } from "../floor/store";
import { useDesk } from "../hub/store";
import type { DeskSocket, DeskTransport } from "../hub/transport";
import type { DeskEvent } from "../hub/types";
import { DeskActions } from "../overview/DeskActions";
import { useOverview } from "../overview/store";
import { BOARD, FakeViewport, PLAN, PlanHub, ticket, webFor } from "./planTesting";
import { usePlans } from "./planStore";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve()) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})), emitTo: vi.fn(() => Promise.resolve()) }));
vi.mock("@tauri-apps/plugin-notification", () => ({}));
vi.mock("@xterm/xterm", () => ({ Terminal: class {} }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class {} }));
vi.mock("@workforce/rich", () => ({
  RichMarkdown: ({ text }: { text: string }) => text,
  RichHostProvider: ({ children }: { children: ReactNode }) => children,
}));

class Socket implements DeskSocket {
  readyState = 0;
  binaryType: BinaryType = "arraybuffer";
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  constructor() {
    queueMicrotask(() => {
      this.readyState = 1;
      this.onopen?.(new Event("open"));
    });
  }
  send() {}
  close() {
    this.readyState = 3;
  }
  say(e: DeskEvent) {
    this.onmessage?.({ data: JSON.stringify(e) } as MessageEvent);
  }
}

/** This computer's hub: Desk's routes over its transport, the Floor's over
 *  `fetch`, one set of plans behind both. */
class FakeHub implements DeskTransport {
  plans = new PlanHub();
  events: Socket | null = null;
  /** Each Floor decide's body. */
  decided: unknown[] = [];

  constructor() {
    this.plans.say = (e) => this.events?.say(e);
  }

  fetch = async (method: string, path: string, body?: { data: string | Blob }): Promise<Response> =>
    this.plans.route(method, path, body ? JSON.parse(String(body.data)) : undefined) ?? new Response("Not Found", { status: 404 });

  socket = (path: string): DeskSocket => {
    const s = new Socket();
    if (path === "/api/desk/events") this.events = s;
    return s;
  };

  /** `fetch`, as paired hubs are reached (the Floor's reads and decides,
   *  and the card's approve). */
  web = vi.fn(webFor(this.plans, this.decided));
}

let hub: FakeHub;
let viewport: FakeViewport;
let disconnect: () => void;
let stop: () => void;

const card = () => screen.getByRole("article", { name: /^Plan: / });
const floor = () => within(screen.getByRole("region", { name: "Right now" }));

const connect = async () => {
  disconnect = useDesk.getState().connect(hub);
  await act(async () => {
    await Promise.resolve();
    hub.events!.say({ type: "snapshot", sessions: [], restore: [], rooms: [] } as DeskEvent);
  });
  render(
    <>
      <DeskActions extras={{ plan: { id: PLAN, revision: 1 } }} text="Sarah proposes a plan." />
      <RightNow brief={null} />
    </>,
  );
  await waitFor(() => expect(within(card()).getByText("Draft — review")).toBeTruthy());
  await waitFor(() => expect(floor().getByRole("button", { name: /^Approve and start/ })).toBeTruthy());
};

/** The run started: the plan runs, its first wave's two sessions started,
 *  the DM's card says so, and nothing about it waits on the Floor. */
const runs = async () => {
  await waitFor(() => expect(within(card()).getByText("Running")).toBeTruthy());
  expect(hub.plans.plan.state).toBe("running");
  expect(hub.plans.plan.tickets.filter((t) => t.state === "doing").map((t) => t.key)).toEqual(["ACM-20", "ACM-21"]);
  await waitFor(() => expect(within(card()).getByText("0 of 4 done · 2 running")).toBeTruthy());
  await waitFor(() => expect(floor().getByText("Nothing is waiting on you.")).toBeTruthy());
  expect(floor().queryByRole("button", { name: /^Approve/ })).toBeNull();
};

beforeEach(() => {
  hub = new FakeHub();
  viewport = new FakeViewport();
  vi.stubGlobal("fetch", hub.web);
  useChat.setState({
    hubs: [{ id: "local", label: "This computer", url: "http://local.test", local: true, revision: "t" }],
    roster: [{ hubId: "local", id: "sarah", name: "Sarah", model: null, provider: null, isDefault: false }],
  });
  useOverview.setState({ manager: null, managerSupport: "unknown", overviewSupport: "no", suggestions: {}, suggestionsLoaded: true });
  usePlans.setState({ supported: null, plans: {}, details: {}, unread: {}, refusals: {}, cards: {}, seen: {}, looking: {} });
  useBoard.setState({ boards: {}, tickets: {}, plan: null, shown: null });
  useBoardViews.setState({ views: {} });
  useFloor.setState({ hubs: {}, deciding: {}, problems: {}, answered: {} });
  stop = watchFloor();
});
afterEach(() => {
  stop();
  disconnect?.();
  cleanup();
  vi.unstubAllGlobals();
});

describe("a boss's plan, against the hub", () => {
  it("approved in the DM, runs", async () => {
    await connect();
    await act(async () => fireEvent.click(within(card()).getByRole("button", { name: "Approve and start" })));
    // As the person's device, through the Floor's decide: the hub's own
    // plan route takes no approval from Desk's token.
    expect(hub.decided).toEqual([{ at: { kind: "plan", plan: PLAN, revision: 1 }, choice: "allow" }]);
    await runs();
  });

  it("approved on the Floor, runs, its cap said there first", async () => {
    hub.plans.plan.budget = { amount: 25, unit: "usd", period: "total", warnAt: 0.8, onExceed: "pause" };
    await connect();
    await waitFor(() => expect(floor().getByText("Capped at $25 for the whole plan, warns at 80%, pauses new starts when over.")).toBeTruthy());
    expect(floor().getByRole("button", { name: "Open in chat: Sarah's plan" })).toBeTruthy();
    await act(async () => fireEvent.click(floor().getByRole("button", { name: /^Approve and start/ })));
    expect(hub.decided).toEqual([{ at: { kind: "plan", plan: PLAN, revision: 1 }, choice: "allow" }]);
    await runs();
    expect(hub.plans.requests.filter((r) => r.route.endsWith("/approve"))).toEqual([]);
  });

  it("changed by its boss before the Floor's approve reached the hub, is asked again at its newest revision", async () => {
    await connect();
    hub.plans.bossAdds("Fix the flaky payment test");
    await act(async () => fireEvent.click(floor().getByRole("button", { name: /^Approve and start/ })));
    await waitFor(() => expect(floor().getByRole("alert").textContent).toBe("The plan changed since you read it. This is its newest revision: look at it again."));
    expect(hub.plans.plan.state).toBe("proposed");
    // The Floor reads it again: its need is now for revision 2.
    await waitFor(() => expect(hub.web.mock.calls.filter(([u]) => String(u).includes("/api/desk/floor")).length).toBeGreaterThan(1));
    await act(async () => fireEvent.click(floor().getByRole("button", { name: /^Approve and start/ })));
    expect(hub.decided).toEqual([
      { at: { kind: "plan", plan: PLAN, revision: 1 }, choice: "allow" },
      { at: { kind: "plan", plan: PLAN, revision: 2 }, choice: "allow" },
    ]);
    await waitFor(() => expect(within(card()).getByText("Running")).toBeTruthy());
    await waitFor(() => expect(within(card()).getByText("rev 2")).toBeTruthy());
    expect(within(card()).getByText("Fix the flaky payment test")).toBeTruthy();
  });

  it("changed by its boss before the DM's approve reached the hub, shows the newer revision and asks again", async () => {
    await connect();
    hub.plans.bossAdds("Fix the flaky payment test");
    await act(async () => fireEvent.click(within(card()).getByRole("button", { name: "Approve and start" })));
    expect(within(card()).getByRole("alert").textContent).toContain("This is revision 2: look at it, then ask again.");
    expect(within(card()).getByText("Fix the flaky payment test")).toBeTruthy();
    await act(async () => fireEvent.click(within(card()).getByRole("button", { name: "Approve and start" })));
    expect(hub.decided).toEqual([
      { at: { kind: "plan", plan: PLAN, revision: 1 }, choice: "allow" },
      { at: { kind: "plan", plan: PLAN, revision: 2 }, choice: "allow" },
    ]);
    await waitFor(() => expect(within(card()).getByText("Running")).toBeTruthy());
  });

  it("waiting on a change of scope, is approved on the Floor as a change, or looked at in the DM", async () => {
    hub.plans.approve(1);
    hub.plans.bossAdds("Fix the flaky payment test");
    disconnect = useDesk.getState().connect(hub);
    await act(async () => {
      await Promise.resolve();
      hub.events!.say({ type: "snapshot", sessions: [], restore: [], rooms: [] } as DeskEvent);
    });
    render(<RightNow brief={null} />);
    // Not seen yet: the Floor only offers to look at it.
    await waitFor(() => expect(floor().getByRole("button", { name: "Look: Sarah's plan" })).toBeTruthy());
    expect(floor().queryByRole("button", { name: /^Approve/ })).toBeNull();
    expect(floor().queryByRole("button", { name: /^Turn down/ })).toBeNull();
    // Seen whole on its card, it is approved there or here.
    render(<DeskActions extras={{ plan: { id: PLAN, revision: 2 } }} />);
    await waitFor(() => expect(floor().getByRole("button", { name: /^Approve “Plan change/ })).toBeTruthy());
    expect(floor().getByRole("button", { name: "Look: Sarah's plan" })).toBeTruthy();
    expect(floor().getByRole("button", { name: /^Turn down “Plan change/ })).toBeTruthy();
    expect(floor().queryByRole("button", { name: /Approve and start/ })).toBeNull();
    await act(async () => fireEvent.click(floor().getByRole("button", { name: /^Approve “Plan change/ })));
    expect(hub.decided).toEqual([{ at: { kind: "plan", plan: PLAN, revision: 2 }, choice: "allow" }]);
    expect(hub.plans.plan.approvedRevision).toBe(2);
  });
});

describe("the Floor's approve", () => {
  it("waits until the revision is looked at, and again for a newer one", async () => {
    viewport.visible = false;
    disconnect = useDesk.getState().connect(hub);
    await act(async () => {
      await Promise.resolve();
      hub.events!.say({ type: "snapshot", sessions: [], restore: [], rooms: [] } as DeskEvent);
    });
    render(
      <>
        <DeskActions extras={{ plan: { id: PLAN, revision: 1 } }} />
        <RightNow brief={null} />
      </>,
    );
    await waitFor(() => expect(within(card()).getByText("Draft — review")).toBeTruthy());
    // The card is mounted, but scrolled away: not seen.
    await waitFor(() => expect(floor().getByText("Look at it first")).toBeTruthy());
    expect(floor().queryByRole("button", { name: /^Approve/ })).toBeNull();
    // Look brings it into view: now it is approved here too.
    fireEvent.click(floor().getByRole("button", { name: "Open in chat: Sarah's plan" }));
    await waitFor(() => expect(floor().getByRole("button", { name: /^Approve and start/ })).toBeTruthy());
    expect(floor().queryByText("Look at it first")).toBeNull();
    // Sarah changes it: the Floor asks about revision 2, which no one has seen.
    hub.plans.bossAdds("Fix the flaky payment test");
    window.dispatchEvent(new Event("focus"));
    await waitFor(() => expect(floor().getByText("Look at it first")).toBeTruthy());
    expect(floor().queryByRole("button", { name: /^Approve/ })).toBeNull();
    expect(hub.decided).toEqual([]);
  });
});

describe("the board's plan filter", () => {
  it("shows only the plan's tickets, each with the plan's chip", async () => {
    hub.plans.others = [{ ...ticket(7, "Tidy the README"), createdBy: { kind: "you" as const, id: "you", name: "You" } }].map(({ engine: _e, folder: _f, view: _v, starting: _s, ...t }) => t);
    disconnect = useDesk.getState().connect(hub);
    await act(async () => {
      await Promise.resolve();
      hub.events!.say({ type: "snapshot", sessions: [], restore: [], rooms: [] } as DeskEvent);
    });
    render(<Board />);
    await waitFor(() => expect(screen.getByRole("button", { name: "ACM-7: Tidy the README" })).toBeTruthy());
    const goal = hub.plans.plan.goal;
    await waitFor(() => expect(within(screen.getByRole("button", { name: "ACM-20: Refunds endpoint over Stripe refunds" })).getByText(goal)).toBeTruthy());
    expect(within(screen.getByRole("button", { name: "ACM-7: Tidy the README" })).queryByText(goal)).toBeNull();
    fireEvent.change(screen.getByRole("combobox", { name: "Plan" }), { target: { value: PLAN } });
    expect(screen.queryByRole("button", { name: "ACM-7: Tidy the README" })).toBeNull();
    expect(screen.getAllByRole("button", { name: /^ACM-2\d: / })).toHaveLength(4);
    fireEvent.change(screen.getByRole("combobox", { name: "Plan" }), { target: { value: "" } });
    expect(screen.getByRole("button", { name: "ACM-7: Tidy the README" })).toBeTruthy();
  });
});

describe("a plan's place on its board: the Plans panel", () => {
  // The board's body as wide as `bodyWide` says, measured as a browser would.
  let bodyWide = 1400;
  const rect = Element.prototype.getBoundingClientRect;
  beforeEach(() => {
    bodyWide = 1400;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private readonly told: () => void) {}
        observe() {
          this.told();
        }
        unobserve() {}
        disconnect() {}
      },
    );
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      return this.classList.contains("board-body") ? new DOMRect(0, 0, bodyWide, 800) : rect.call(this);
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.mocked(Element.prototype.getBoundingClientRect).mockRestore();
  });
  const onBoard = async () => {
    disconnect = useDesk.getState().connect(hub);
    await act(async () => {
      await Promise.resolve();
      hub.events!.say({ type: "snapshot", sessions: [], restore: [], rooms: [] } as DeskEvent);
    });
  };
  const goal = () => hub.plans.plan.goal;
  const panel = () => screen.queryByRole("complementary", { name: "Plans" });
  const inPanel = () => within(panel()!);
  const listCard = () => inPanel().getByRole("button", { name: `Plan: ${goal()}` });
  const whole = () => screen.queryByRole("article", { name: `Plan: ${goal()}` });
  const select = () => screen.getByRole("combobox", { name: "Plan" }) as HTMLSelectElement;
  const toggle = () => screen.getByRole("button", { name: "Plans" });
  const chosen = async () => {
    await onBoard();
    render(<Board />);
    fireEvent.click(await waitFor(listCard));
    await waitFor(() => expect(whole()).toBeTruthy());
    return within(whole()!);
  };

  it("lists the board's plans, and a card chooses one as the Plan filter does", async () => {
    await onBoard();
    render(<Board />);
    await waitFor(() => expect(within(listCard()).getByText("Draft — review")).toBeTruthy());
    expect(inPanel().getByRole("heading", { name: "Plans on this board" })).toBeTruthy();
    expect(inPanel().getByText("1 active · 0 finished")).toBeTruthy();
    expect(within(listCard()).getByText("0 of 4 done")).toBeTruthy();
    expect(within(listCard()).getByText("Draft: waits for you to review it")).toBeTruthy();
    expect(inPanel().getByRole("button", { name: "New plan" })).toBeTruthy();
    expect(select().value).toBe("");
    expect(select().options[0]!.textContent).toBe("Plan: all");
    fireEvent.click(listCard());
    // The whole card, with what the DM's has, and the board shows its tickets alone.
    await waitFor(() => expect(within(whole()!).getByRole("button", { name: "Approve and start" })).toBeTruthy());
    expect(within(whole()!).queryByRole("button", { name: "Open on board" })).toBeNull();
    expect(select().value).toBe(PLAN);
    fireEvent.click(within(whole()!).getByRole("button", { name: "All plans" }));
    expect(whole()).toBeNull();
    expect(select().value).toBe("");
    expect(listCard()).toBeTruthy();
    fireEvent.change(select(), { target: { value: PLAN } });
    await waitFor(() => expect(whole()).toBeTruthy());
    fireEvent.change(select(), { target: { value: "" } });
    expect(whole()).toBeNull();
  });

  it("groups the plan's tickets into Doing, Ready, Waiting and Done, hiding done ones until asked", async () => {
    hub.plans.approve(1);
    Object.assign(hub.plans.plan.tickets[0]!, { state: "done", assignee: null });
    const card = await chosen();
    expect(within(whole()!).getByText("1 of 4 done · 1 running · next ACM-22 when a slot frees")).toBeTruthy();
    expect(card.getByRole("heading", { name: "Doing · 1" })).toBeTruthy();
    expect(card.getByRole("heading", { name: "Ready · 1" })).toBeTruthy();
    expect(card.getByRole("heading", { name: "Waiting · 1" })).toBeTruthy();
    expect(card.queryByRole("heading", { name: "Done · 1" })).toBeNull();
    const waiting = within(card.getByRole("region", { name: "Waiting · 1" }));
    expect(waiting.getByTitle("Open ACM-23").textContent).toContain("End-to-end refund test in CI · after ACM-21, ACM-22");
    const hide = card.getByRole("checkbox", { name: "Hide done" }) as HTMLInputElement;
    expect(hide.checked).toBe(true);
    fireEvent.click(card.getByRole("button", { name: "Show 1 done" }));
    expect(card.getByRole("heading", { name: "Done · 1" })).toBeTruthy();
    expect(hide.checked).toBe(false);
    expect(card.queryByRole("button", { name: /^Show \d+ done$/ })).toBeNull();
    expect(useBoardViews.getState().views[BOARD]?.hideDone).toBe(false);
    fireEvent.click(hide);
    expect(card.queryByRole("heading", { name: "Done · 1" })).toBeNull();
    expect(useBoardViews.getState().views[BOARD]?.hideDone).toBe(true);
    // A row opens its ticket, and expands to what it runs with.
    fireEvent.click(card.getByTitle("Open ACM-22"));
    expect(useBoard.getState().open).toBe("t22");
    expect(useBoard.getState().plan).toBe(PLAN);
    const more = card.getByRole("button", { name: "Details of ACM-21" });
    expect(more.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(more);
    expect(more.getAttribute("aria-expanded")).toBe("true");
    const facts = document.getElementById(more.getAttribute("aria-controls")!)!;
    expect(within(facts).getByText("Codex")).toBeTruthy();
    expect(within(facts).getByText("~/code/acme-admin")).toBeTruthy();
  });

  it("keeps a dropped ticket in Done, counted apart from the done ones", async () => {
    hub.plans.approve(1);
    Object.assign(hub.plans.plan.tickets[0]!, { state: "done", assignee: null });
    hub.plans.plan.tickets[3]!.state = "dropped";
    const card = await chosen();
    fireEvent.click(card.getByRole("button", { name: "Show 1 done, 1 dropped" }));
    const done = within(card.getByRole("region", { name: "Done · 1 · 1 dropped" }));
    expect(done.getByTitle("Open ACM-23").textContent).toContain("· dropped");
  });

  it("opens and closes from the Plans button, remembered for the board, and opens when a plan is chosen", async () => {
    await onBoard();
    render(<Board />);
    await waitFor(listCard);
    expect(toggle().getAttribute("aria-pressed")).toBe("true");
    expect(toggle().getAttribute("aria-controls")).toBe(panel()!.id);
    fireEvent.click(toggle());
    expect(panel()).toBeNull();
    expect(toggle().getAttribute("aria-pressed")).toBe("false");
    expect(useBoardViews.getState().views[BOARD]?.plans).toBe(false);
    fireEvent.click(toggle());
    expect(panel()).toBeTruthy();
    expect(useBoardViews.getState().views[BOARD]?.plans).toBe(true);
    fireEvent.click(toggle());
    fireEvent.change(select(), { target: { value: PLAN } });
    await waitFor(() => expect(whole()).toBeTruthy());
    expect(useBoardViews.getState().views[BOARD]?.plans).toBe(true);
    fireEvent.change(select(), { target: { value: "" } });
    fireEvent.click(toggle());
    // A ticket's plan chip chooses it too, without opening the ticket.
    const ticket20 = await screen.findByRole("button", { name: "ACM-20: Refunds endpoint over Stripe refunds" });
    fireEvent.click(await within(ticket20).findByText(goal()));
    await waitFor(() => expect(whole()).toBeTruthy());
    expect(useBoard.getState().open).toBeNull();
  });

  it("sits beside the columns on a wide board, where Escape leaves it and opening it leaves focus be", async () => {
    await onBoard();
    render(<Board />);
    await waitFor(listCard);
    fireEvent.keyDown(panel()!, { key: "Escape" });
    expect(panel()).toBeTruthy();
    fireEvent.click(toggle());
    toggle().focus();
    fireEvent.click(toggle());
    expect(panel()).toBeTruthy();
    expect(document.activeElement).toBe(toggle());
  });

  it("waits to be opened on a narrow board, then lies over the columns, and Escape closes it", async () => {
    bodyWide = PANEL_OVERLAY_PX - 1;
    await onBoard();
    render(<Board />);
    await waitFor(() => expect(select()).toBeTruthy());
    expect(panel()).toBeNull();
    fireEvent.click(toggle());
    expect(document.activeElement).toBe(panel());
    await waitFor(listCard);
    fireEvent.keyDown(inPanel().getByRole("button", { name: "New plan" }), { key: "Escape" });
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(toggle());
    // Closed, a plan chosen elsewhere opens it without taking focus.
    select().focus();
    fireEvent.change(select(), { target: { value: PLAN } });
    await waitFor(() => expect(whole()).toBeTruthy());
    expect(document.activeElement).toBe(select());
  });

  it("keeps focus in the panel as a card, All plans and Show n done change what it shows", async () => {
    hub.plans.approve(1);
    Object.assign(hub.plans.plan.tickets[0]!, { state: "done", assignee: null });
    await onBoard();
    render(<Board />);
    const first = await waitFor(listCard);
    first.focus();
    fireEvent.click(first);
    await waitFor(() => expect(whole()).toBeTruthy());
    expect(document.activeElement).toBe(panel());
    within(whole()!).getByRole("button", { name: "Show 1 done" }).focus();
    fireEvent.click(within(whole()!).getByRole("button", { name: "Show 1 done" }));
    expect(document.activeElement).toBe(within(whole()!).getByRole("heading", { name: "Done · 1" }));
    const back = within(whole()!).getByRole("button", { name: "All plans" });
    back.focus();
    fireEvent.click(back);
    expect(document.activeElement).toBe(panel());
  });

  it("pauses and resumes", async () => {
    hub.plans.approve(1);
    const card = await chosen();
    await waitFor(() => expect(card.getByText("Running")).toBeTruthy());
    await act(async () => fireEvent.click(card.getByRole("button", { name: "Pause" })));
    await waitFor(() => expect(within(whole()!).getByText(/^Paused/)).toBeTruthy());
    expect(hub.plans.plan.state).toBe("paused");
    await act(async () => fireEvent.click(within(whole()!).getByRole("button", { name: "Resume" })));
    await waitFor(() => expect(within(whole()!).getByText("Running")).toBeTruthy());
  });

  it("keeps the card's Edit, Drop, group and revision", async () => {
    hub.plans.approve(1);
    hub.plans.plan.group = null;
    const card = await chosen();
    expect(card.getByText("rev 1")).toBeTruthy();
    expect(card.getByTitle("Its sessions start in Ungrouped")).toBeTruthy();
    fireEvent.click(card.getByRole("button", { name: "Edit" }));
    expect(card.getByRole("form", { name: "Edit the plan" })).toBeTruthy();
    expect(card.queryByRole("checkbox", { name: "Hide done" })).toBeNull();
    fireEvent.click(card.getByRole("button", { name: "Cancel" }));
    expect(card.queryByRole("form", { name: "Edit the plan" })).toBeNull();
    fireEvent.click(card.getByRole("button", { name: `More for the plan: ${goal()}` }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Drop/ }));
    const drop = within(card.getByRole("group", { name: "Drop the plan" }));
    expect(drop.getByRole("radio", { name: "Stop them" })).toBeTruthy();
    expect(card.queryByRole("button", { name: "Pause" })).toBeNull();
    fireEvent.click(drop.getByRole("button", { name: "Keep it" }));
    expect(card.queryByRole("group", { name: "Drop the plan" })).toBeNull();
    expect(card.getByRole("button", { name: "Pause" })).toBeTruthy();
  });

  it("ends from its ⋯ once asked, leaving its tickets, and is removed from its finished plans", async () => {
    hub.plans.approve(1);
    const states = hub.plans.plan.tickets.map((t) => t.state);
    const card = await chosen();
    await waitFor(() => expect(card.getByText("Running")).toBeTruthy());
    fireEvent.click(card.getByRole("button", { name: `More for the plan: ${goal()}` }));
    fireEvent.click(screen.getByRole("menuitem", { name: /End plan/ }));
    const ask = screen.getByRole("dialog", { name: "End this plan?" });
    await act(async () => fireEvent.click(within(ask).getByRole("button", { name: "End plan" })));
    await waitFor(() => expect(hub.plans.plan.state).toBe("dropped"));
    expect(hub.plans.plan.tickets.map((t) => t.state)).toEqual(states);
    await waitFor(() => expect(within(whole()!).getByText("Dropped")).toBeTruthy());
    // Over, it is among the finished, once those are shown.
    fireEvent.click(within(whole()!).getByRole("button", { name: "All plans" }));
    expect(inPanel().getByText("0 active · 1 finished")).toBeTruthy();
    expect(inPanel().queryByRole("button", { name: `Plan: ${goal()}` })).toBeNull();
    const finished = inPanel().getByRole("button", { name: "Show 1 finished plan" });
    expect(finished.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(finished);
    fireEvent.click(inPanel().getByRole("button", { name: new RegExp(goal()) }));
    await waitFor(() => expect(whole()).toBeTruthy());
    fireEvent.click(within(whole()!).getByRole("button", { name: `More for the plan: ${goal()}` }));
    expect(screen.queryByRole("menuitem", { name: /End plan/ })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: /Drop/ })).toBeNull();
    await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: /Remove/ })));
    await waitFor(() => expect(whole()).toBeNull());
    expect(hub.plans.removed).toBe(true);
    expect(usePlans.getState().plans[PLAN]).toBeUndefined();
    // No plans left: the panel the plan was chosen in stays open, saying so.
    expect(screen.queryByRole("combobox", { name: "Plan" })).toBeNull();
    expect(useBoardViews.getState().views[BOARD]?.plans).toBe(true);
    expect(inPanel().getByText("No plans on this board yet. New plan picks tickets for its boss to plan.")).toBeTruthy();
    expect(inPanel().getByText("0 active · 0 finished")).toBeTruthy();
  });

  it("isn't ended once it finished meanwhile: it is shown done", async () => {
    hub.plans.approve(1);
    const card = await chosen();
    await waitFor(() => expect(card.getByText("Running")).toBeTruthy());
    fireEvent.click(card.getByRole("button", { name: `More for the plan: ${goal()}` }));
    fireEvent.click(screen.getByRole("menuitem", { name: /End plan/ }));
    hub.plans.plan.state = "done";
    const ask = screen.getByRole("dialog", { name: "End this plan?" });
    await act(async () => fireEvent.click(within(ask).getByRole("button", { name: "End plan" })));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "End this plan?" })).toBeNull());
    expect(ask.isConnected).toBe(false);
    await waitFor(() => expect(within(whole()!).getByText("Done")).toBeTruthy());
    expect(hub.plans.plan.state).toBe("done");
  });

  it("reads a finished plan in full only once its finished plans are shown", async () => {
    hub.plans.approve(1);
    hub.plans.plan.state = "done";
    await onBoard();
    render(<Board />);
    // No plan going: the panel waits to be opened.
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Plan" })).toBeTruthy());
    expect(panel()).toBeNull();
    fireEvent.click(toggle());
    const read = () => hub.plans.requests.filter((r) => r.route === `GET /api/desk/plans/${PLAN}`).length;
    const finished = await waitFor(() => inPanel().getByRole("button", { name: "Show 1 finished plan" }));
    expect(read()).toBe(0);
    fireEvent.click(finished);
    expect(inPanel().getByText(new RegExp(`^Done · `))).toBeTruthy();
    await waitFor(() => expect(read()).toBeGreaterThan(0));
    fireEvent.click(inPanel().getByRole("button", { name: "Hide finished plans" }));
    expect(inPanel().queryByText(new RegExp(`^Done · `))).toBeNull();
  });

  it("opens from the DM's card, the panel with it, and the DM's card stays whole beside the board's", async () => {
    setBoardView(BOARD, { plans: false });
    await onBoard();
    render(<DeskActions extras={{ plan: { id: PLAN, revision: 1 } }} text="Sarah proposes a plan." />);
    await waitFor(() => expect(within(card()).getByText("Draft — review")).toBeTruthy());
    fireEvent.click(within(card()).getByRole("button", { name: "Open on board" }));
    expect(useDesk.getState().view).toBe("board");
    expect(useBoard.getState().plan).toBe(PLAN);
    render(<Board />);
    await waitFor(() => expect(screen.getAllByRole("article", { name: /^Plan: / })).toHaveLength(2));
    expect(within(panel()!).getByRole("article", { name: `Plan: ${goal()}` })).toBeTruthy();
    expect(useBoardViews.getState().views[BOARD]?.plans).toBe(true);
    // The DM's card is still the plan's whole card, not an older revision's notice.
    for (const c of screen.getAllByRole("article", { name: /^Plan: / })) expect(within(c).getByRole("button", { name: /^Approve and start/ })).toBeTruthy();
  });
});

describe("the Plans panel's narrow board, in board.css", () => {
  it("lies over the columns below the width the board measures", async () => {
    const fs = (await import("node:fs" as string)) as { readFileSync: (path: string, enc: "utf8") => string };
    const cwd = (globalThis as unknown as { process: { cwd: () => string } }).process.cwd();
    const css = fs.readFileSync(`${cwd}/src/styles/board.css`, "utf8");
    const block = css.match(new RegExp(`@container board-body \\(max-width: ${PANEL_OVERLAY_PX - 1}px\\) \\{([\\s\\S]*?)\\n\\}`))?.[1] ?? "";
    expect(block).toMatch(/\.plans-panel \{[^}]*position: absolute;/);
  });
});

describe("a plan whose sessions keep failing to start", () => {
  it("goes on from the Floor's Continue", async () => {
    hub.plans.approve(1);
    Object.assign(hub.plans.plan, { state: "paused", paused: "start_failing", pausedWhy: "ACM-21 failed to start 3 times" });
    disconnect = useDesk.getState().connect(hub);
    await act(async () => {
      await Promise.resolve();
      hub.events!.say({ type: "snapshot", sessions: [], restore: [], rooms: [] } as DeskEvent);
    });
    render(<RightNow brief={null} />);
    await waitFor(() => expect(floor().getByRole("button", { name: /^Continue “/ })).toBeTruthy());
    expect(floor().queryByRole("button", { name: /^Turn down/ })).toBeNull();
    await act(async () => fireEvent.click(floor().getByRole("button", { name: /^Continue “/ })));
    expect(hub.decided).toEqual([{ at: { kind: "plan", plan: PLAN, revision: 1 }, choice: "allow" }]);
    expect(hub.plans.plan.state).toBe("running");
  });
});
