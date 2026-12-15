// A session a boss runs, end to end against a fake hub: Desk's own client
// over a transport that answers the charge and line routes as the hub does,
// its events socket, and a session's terminal socket. Typing in the pane
// takes the wheel, Hand back gives it back, Release lets the session go and
// Hand to gives it back to the boss.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChat } from "../chat/store";
import { GridCanvas } from "../grids/GridView";
import { MAIN_GRID } from "../grids/model";
import type { GridStorage } from "../grids/storage";
import { replacePane, startGrids, useGrids } from "../grids/store";
import { useTerminals } from "../grids/terminals";
import { useDesk } from "../hub/store";
import type { DeskSocket, DeskTransport } from "../hub/transport";
import type { ChargeView, DeskEvent, LineMessage, Session } from "../hub/types";
import { Thread } from "../line/Thread";
import { DESK, S1, lined, msg } from "../line/testing";
import { useLine } from "../line/store";
import { useOverview } from "../overview/store";
import { SessionCard } from "../session/SessionCard";
import { useCharges } from "./chargeStore";
import { useGrantBosses } from "./grantBoss";
import { useHubLayout } from "../groups/hubLayout";
import { DESK_EVENTS } from "../hub/client";

const terms: { field?: HTMLTextAreaElement }[] = [];
vi.mock("@xterm/xterm", () => ({
  // Like xterm: its text field takes the keys, and a key the custom handler
  // doesn't keep back is typed.
  Terminal: class {
    cols = 80;
    rows = 24;
    field?: HTMLTextAreaElement;
    buffer = { active: { type: "normal" } };
    options: Record<string, unknown> = {};
    private keys?: (e: KeyboardEvent) => boolean;
    private data?: (d: string) => void;
    constructor() {
      terms.push(this);
    }
    loadAddon() {}
    open(el: HTMLElement) {
      this.field = el.appendChild(document.createElement("textarea"));
      this.field.addEventListener("keydown", (e) => {
        if (this.keys?.(e) === false) return;
        if (e.key.length === 1) this.data?.(e.key);
      });
    }
    write() {}
    reset() {}
    focus() {}
    resize() {}
    dispose() {}
    onData(f: (d: string) => void) {
      this.data = f;
      return { dispose() {} };
    }
    attachCustomKeyEventHandler(f: (e: KeyboardEvent) => boolean) {
      this.keys = f;
    }
  },
}));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { proposeDimensions = () => ({ cols: 80, rows: 24 }); } }));
vi.mock("@xterm/xterm/css/xterm.css", () => ({}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve()) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})), emitTo: vi.fn(() => Promise.resolve()) }));
vi.mock("@tauri-apps/plugin-global-shortcut", () => ({ register: vi.fn(), unregister: vi.fn() }));
vi.mock("@workforce/rich", () => ({
  RichMarkdown: ({ text }: { text: string }) => text,
  RichHostProvider: ({ children }: { children: ReactNode }) => children,
}));

/** A socket the fake hub holds the other end of. */
class Socket implements DeskSocket {
  readyState = 0;
  binaryType: BinaryType = "arraybuffer";
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  constructor(private readonly heard: (data: unknown) => void = () => {}) {
    queueMicrotask(() => {
      this.readyState = 1;
      this.onopen?.(new Event("open"));
    });
  }
  send(data: unknown) {
    this.heard(data);
  }
  close() {
    this.readyState = 3;
  }
  say(e: DeskEvent) {
    this.onmessage?.({ data: JSON.stringify(e) } as MessageEvent);
  }
}

const SARAH_TELLS = msg({ id: "m-next", from: DESK, to: S1, kind: "tell", text: "Run the payment tests next.", asked: null, delivery: "queued", deliveredAt: null, waiting: "working" });

/** The hub, as far as charges and lines go: one session, its boss Sarah. */
class FakeHub implements DeskTransport {
  charge: ChargeView | null = null;
  thread: LineMessage[] = [];
  requests: string[] = [];
  typed = "";
  said: { route: string; said: Record<string, unknown> }[] = [];
  events: Socket | null = null;
  session: Session = lined({ state: "working" });

  fetch = async (method: string, path: string, body?: { data: string | Blob }): Promise<Response> => {
    const route = `${method} ${path}`;
    this.requests.push(route);
    const said = body ? (JSON.parse(String(body.data)) as Record<string, unknown>) : {};
    this.said.push({ route, said });
    if (route === "GET /api/desk/charges?released=true") return json(this.charge ? [this.charge] : []);
    if (route === "GET /api/desk/sessions") return json([this.session]);
    if (route === "GET /api/desk/manager") return json({ agentId: "sarah", level: "act" });
    if (route === "GET /api/desk/sessions/s1/line") return json(this.lineNow());
    if (route === "POST /api/desk/sessions/s1/charge") {
      this.put({ ...charged(), how: "handed" });
      this.note("I'm running this session with the person now. Ask me (to: \"desk\") when you're unsure; they can take over at any time.");
      return json(this.charge);
    }
    if (route === "PATCH /api/desk/sessions/s1/charge") {
      const wheel = said.wheel as ChargeView["wheel"];
      this.put({ ...this.charge!, wheel });
      // What waited goes in once the boss has the wheel again.
      if (wheel === "boss") this.move("queued", "delivered");
      return json(this.charge);
    }
    if (route === "DELETE /api/desk/sessions/s1/charge") {
      if (!this.live) return json({ error: "No boss runs that session." }, 409);
      this.move("queued", "withdrawn");
      const gone = { ...this.live, releasedAt: "2026-11-03T10:30:00Z", releasedBy: "person" as const };
      this.charge = gone;
      this.events?.say({ type: "charge", charge: gone });
      this.note("I'm no longer running this session: the person runs it on their own now.");
      return json(gone);
    }
    return new Response("Not Found", { status: 404 });
  };

  socket = (path: string): DeskSocket => {
    if (path === DESK_EVENTS) return (this.events = new Socket());
    // The session's terminal: the person's keys reach it, and Desk's hub
    // gives the person the wheel once they type (it looks every few
    // seconds; here, at once).
    return new Socket((data) => {
      if (!ArrayBuffer.isView(data)) return;
      this.typed += new TextDecoder().decode(data);
      if (this.live?.wheel === "boss") this.put({ ...this.live, wheel: "person", wheelSince: "2026-11-03T10:20:00Z" });
    });
  };

  /** The thread as the hub reads it: why a queued message waits now. */
  lineNow = (): LineMessage[] =>
    this.thread.map((m) =>
      m.delivery === "queued" && m.from.kind === "manager" ? { ...m, waiting: this.live && this.live.wheel !== "boss" ? "person_driving" : "working" } : m,
    );

  /** The charge while Sarah runs it; none once it was let go. */
  get live(): ChargeView | null {
    return this.charge && !this.charge.releasedAt ? this.charge : null;
  }

  put(c: ChargeView) {
    this.charge = c;
    this.events?.say({ type: "charge", charge: c });
  }

  move(from: LineMessage["delivery"], to: LineMessage["delivery"]) {
    this.thread = this.thread.map((m) => {
      if (m.delivery !== from || m.from.kind !== "manager") return m;
      const moved = { ...m, delivery: to, waiting: undefined, deliveredAt: to === "delivered" ? "2026-11-03T10:25:00Z" : null };
      this.events?.say({ type: "line", message: moved });
      return moved;
    });
  }

  note(text: string) {
    const m = msg({ id: `note-${this.thread.length}`, at: "2026-11-03T10:3" + this.thread.length + ":00Z", from: DESK, to: S1, kind: "tell", text, asked: null, delivery: "noted", deliveredAt: null });
    this.thread = [...this.thread, m];
    this.events?.say({ type: "line", message: m });
  }
}

const charged = (): ChargeView => ({
  session: "s1",
  group: null,
  boss: "sarah",
  bossName: "Sarah",
  how: "handed",
  wheel: "boss",
  wheelSince: null,
  since: "2026-11-03T10:00:00Z",
  releasedAt: null,
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const memory = (): GridStorage => {
  const kept = new Map<string, unknown>();
  return { get: (k) => kept.get(k), set: (k, v) => void kept.set(k, structuredClone(v)), remove: (k) => void kept.delete(k), subscribe: () => () => {} } as GridStorage;
};

let hub: FakeHub;
let disconnect: () => void;

const connect = async () => {
  disconnect = useDesk.getState().connect(hub);
  await act(async () => {
    await Promise.resolve();
    hub.events!.say({ type: "snapshot", sessions: [hub.session], restore: [], rooms: [] });
  });
  await waitFor(() => expect(useCharges.getState().supported).toBe(true));
};

function Pane() {
  const g = useGrids((s) => s.grids[MAIN_GRID]!);
  return <GridCanvas grid={g} />;
}

beforeEach(() => {
  terms.length = 0;
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  hub = new FakeHub();
  useGrids.setState({ ready: false, role: { kind: "main" }, order: [], grids: {}, active: MAIN_GRID, focus: {}, open: {}, undo: {}, flash: null });
  startGrids(memory(), { kind: "main" }, { deliver: vi.fn(), rename: vi.fn() });
  useTerminals.setState({ byId: {}, known: true, programs: {}, problems: {} });
  useCharges.setState({ bySession: {}, released: {}, supported: null });
  useGrantBosses.setState({ byGroup: {}, bossed: {}, named: {}, readAt: {} });
  useHubLayout.setState({ layout: null, kept: false });
  useLine.setState({ threads: {}, problems: {} });
  useChat.setState({
    hubs: [{ id: "local", label: "This computer", url: "http://127.0.0.1:1", local: true, revision: "t" }],
    roster: [{ hubId: "local", id: "sarah", name: "Sarah", model: null, provider: null, isDefault: true }],
  });
  useOverview.setState({ manager: { agentId: "sarah", level: "act" }, managerSupport: "yes", overviewSupport: "no", suggestions: {}, suggestionsLoaded: true });
});
afterEach(() => {
  disconnect?.();
  cleanup();
  vi.unstubAllGlobals();
});

describe("a session Sarah runs", () => {
  it("is yours to drive once you type in its pane, Sarah's message waiting until you hand it back", async () => {
    hub.charge = charged();
    hub.thread = [SARAH_TELLS];
    await connect();
    act(() => replacePane(MAIN_GRID, useGrids.getState().grids[MAIN_GRID]!.panes[0]!.id, { kind: "session", sessionId: "s1" }));
    render(
      <>
        <Pane />
        <Thread session={useDesk.getState().sessions.s1!} />
      </>,
    );
    const pane = screen.getByRole("region", { name: "acme-web" });
    expect(within(pane).getByText("Sarah has it")).toBeTruthy();
    expect(await screen.findByText(/Waiting for it to finish its turn/)).toBeTruthy();

    // You type in the pane: the keys reach the session, and it's yours.
    const field = terms.at(-1)!.field!;
    await act(async () => {
      fireEvent.keyDown(field, { key: "y" });
      await Promise.resolve();
    });
    expect(hub.typed).toBe("y");
    await waitFor(() => expect(within(pane).getByText("You’re driving")).toBeTruthy());
    expect(within(pane).queryByText("Sarah has it")).toBeNull();
    // Why Sarah's message waits is read again with the wheel.
    expect(await screen.findByText(/Waiting: you're driving/)).toBeTruthy();
    // One Sarah says while you drive waits too, though the hub's word on it
    // says no more than that it's queued.
    const later = msg({ id: "m-later", at: "2026-11-03T10:21:00Z", from: DESK, to: S1, kind: "tell", text: "Then rebase onto main.", asked: null, delivery: "queued", deliveredAt: null });
    hub.thread = [...hub.thread, later];
    act(() => hub.events!.say({ type: "line", message: later }));
    expect(screen.getAllByText(/Waiting: you're driving/)).toHaveLength(2);

    // Hand back, from the pane's driver chip: Sarah has it, and her message
    // goes in. Clicked twice before the hub answers, it's asked once.
    fireEvent.click(within(pane).getByRole("button", { name: /^Who runs it: You’re driving/ }));
    const handBack = within(screen.getByRole("dialog", { name: "Who runs acme-web" })).getByRole("button", { name: "Hand back" });
    await act(async () => {
      fireEvent.click(handBack);
      fireEvent.click(handBack);
    });
    expect(hub.requests.filter((r) => r === "PATCH /api/desk/sessions/s1/charge")).toHaveLength(1);
    await waitFor(() => expect(within(pane).getByText("Sarah has it")).toBeTruthy());
    await waitFor(() => expect(screen.getAllByText(/Delivered/)).toHaveLength(2));
    await waitFor(() => expect(screen.queryByText(/Waiting: you're driving/)).toBeNull());
  });

  it("is released from its card, what Sarah held is withdrawn, and handed back to her from the pane's menu", async () => {
    hub.charge = charged();
    hub.thread = [SARAH_TELLS];
    await connect();
    act(() => replacePane(MAIN_GRID, useGrids.getState().grids[MAIN_GRID]!.panes[0]!.id, { kind: "session", sessionId: "s1" }));
    render(
      <>
        <Pane />
        <SessionCard session={useDesk.getState().sessions.s1!} />
      </>,
    );
    const card = screen.getByRole("complementary", { name: "Session acme-web" });
    // Who runs it is a chip in its chrome, opening what that means.
    const chip = () => within(card).queryByRole("button", { name: /^Who runs it: / });
    expect(chip()!.getAttribute("aria-label")).toBe("Who runs it: Sarah has it");
    const options = async () => {
      await act(async () => fireEvent.click(within(card).getByRole("button", { name: "Session options" })));
      return within(screen.getByRole("menu", { name: "acme-web options" }));
    };
    expect((await options()).queryByRole("menuitem", { name: "Hand to Sarah" })).toBeNull();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });

    // What waits to go in is a slim bar under its terminal; its line is
    // read from Messages with Desk….
    expect(await within(card).findByText("1 message from Sarah waits for this turn to end · “Run the payment tests next.”")).toBeTruthy();
    await act(async () => fireEvent.click((await options()).getByRole("menuitem", { name: "Messages with Desk…" })));
    expect(await within(card).findByText(/Waiting for it to finish its turn/)).toBeTruthy();
    await act(async () => fireEvent.click(chip()!));
    const who = screen.getByRole("dialog", { name: "Who runs acme-web" });
    expect(within(who).getByText(/Sarah runs this session/)).toBeTruthy();
    await act(async () => fireEvent.click(within(who).getByRole("button", { name: "Release" })));
    expect(hub.requests).toContain("DELETE /api/desk/sessions/s1/charge");
    // It's yours to run now, and says so where Sarah's badge was.
    await waitFor(() => expect(chip()!.getAttribute("aria-label")).toBe("Who runs it: You’re running this"));
    const pane = screen.getByRole("region", { name: "acme-web" });
    expect(within(pane).queryByText("Sarah has it")).toBeNull();
    expect(within(pane).getAllByText("You’re running this").length).toBeGreaterThan(0);
    await act(async () => fireEvent.click(chip()!));
    const mine = screen.getByRole("dialog", { name: "Who runs acme-web" });
    expect(within(mine).getByText(/^You took this back from Sarah\. Sarah watches/)).toBeTruthy();
    expect(within(mine).getByRole("button", { name: "Hand to Sarah" })).toBeTruthy();
    fireEvent.keyDown(mine, { key: "Escape" });
    expect(await within(card).findByText(/Not delivered: withdrawn before it went in/)).toBeTruthy();
    expect(within(card).getByText(/I'm no longer running this session/)).toBeTruthy();
    expect(within(card).getAllByText(/A note here only: not typed in/).length).toBeGreaterThan(0);

    // The card's menu offers it to Sarah again; here, back to her from the pane's menu.
    expect((await options()).getByRole("menuitem", { name: "Hand to Sarah" })).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    await act(async () => fireEvent.click(within(pane).getByRole("button", { name: "Pane options" })));
    await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: "Hand to Sarah" })));
    expect(hub.requests.filter((r) => r === "POST /api/desk/sessions/s1/charge")).toHaveLength(1);
    await waitFor(() => expect(within(pane).getByText("Sarah has it")).toBeTruthy());
    expect(chip()!.getAttribute("aria-label")).toBe("Who runs it: Sarah has it");
    expect(within(pane).queryByText("You’re running this")).toBeNull();
  });

  it("is still yours to run once Desk reads its charges again, as the hub keeps who took it back", async () => {
    hub.charge = { ...charged(), releasedAt: "2026-11-03T10:30:00Z", releasedBy: "person" };
    await connect();
    render(<SessionCard session={useDesk.getState().sessions.s1!} />);
    const chip = await screen.findByRole("button", { name: "Who runs it: You’re running this" });
    expect(chip.getAttribute("title")).toBe("You took this back from Sarah. Sarah watches but won’t act on it until you hand it back.");
  });

  it("shows no one running it once its boss let it go", async () => {
    hub.charge = { ...charged(), releasedAt: "2026-11-03T10:30:00Z", releasedBy: "boss" };
    await connect();
    render(<SessionCard session={useDesk.getState().sessions.s1!} />);
    expect(screen.queryByRole("button", { name: /^Who runs it: / })).toBeNull();
    expect(screen.queryByText("You’re running this")).toBeNull();
  });

  it("is handed back to Sarah from the chip you run it by", async () => {
    hub.charge = charged();
    await connect();
    render(<SessionCard session={useDesk.getState().sessions.s1!} />);
    const card = screen.getByRole("complementary", { name: "Session acme-web" });
    const chip = () => within(card).getByRole("button", { name: /^Who runs it: / });
    await act(async () => fireEvent.click(chip()));
    await act(async () => fireEvent.click(within(screen.getByRole("dialog", { name: "Who runs acme-web" })).getByRole("button", { name: "Release" })));
    await waitFor(() => expect(chip().getAttribute("aria-label")).toBe("Who runs it: You’re running this"));
    await act(async () => fireEvent.click(chip()));
    await act(async () => fireEvent.click(within(screen.getByRole("dialog", { name: "Who runs acme-web" })).getByRole("button", { name: "Hand to Sarah" })));
    expect(hub.requests.filter((r) => r === "POST /api/desk/sessions/s1/charge")).toHaveLength(1);
    await waitFor(() => expect(chip().getAttribute("aria-label")).toBe("Who runs it: Sarah has it"));
    expect(useCharges.getState().released).toEqual({});
  });

  it("is handed to the boss its group's grant names on another hub, by name and party id", async () => {
    await connect();
    // Acme's boss is Allan on Driftwerk (its Boss sheet), read as boss_status says him.
    useHubLayout.setState({
      layout: { groups: [{ id: "acme", name: "Acme", collapsed: false, items: ["session:s1"] }], ungrouped: { collapsed: false, items: [] } },
      kept: true,
    });
    useGrantBosses.setState({ byGroup: { acme: { id: "driftwerk/allan", name: "Allan", level: "act", served: true } }, readAt: { acme: Date.now() } });
    render(<SessionCard session={useDesk.getState().sessions.s1!} />);
    fireEvent.click(screen.getByRole("button", { name: "Session options" }));
    expect(screen.queryByRole("menuitem", { name: "Hand to Sarah" })).toBeNull();
    await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: "Hand to Allan" })));
    const hand = hub.said.filter((r) => r.route === "POST /api/desk/sessions/s1/charge");
    expect(hand).toEqual([{ route: "POST /api/desk/sessions/s1/charge", said: { boss: "driftwerk/allan" } }]);
  });

  it("is handed to this computer's own boss naming none, in a group no grant bosses", async () => {
    await connect();
    render(<SessionCard session={useDesk.getState().sessions.s1!} />);
    fireEvent.click(screen.getByRole("button", { name: "Session options" }));
    await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: "Hand to Sarah" })));
    expect(hub.said.filter((r) => r.route === "POST /api/desk/sessions/s1/charge")).toEqual([{ route: "POST /api/desk/sessions/s1/charge", said: {} }]);
  });

  it("offers no boss of a group's grant while it only watches", async () => {
    await connect();
    useHubLayout.setState({
      layout: { groups: [{ id: "acme", name: "Acme", collapsed: false, items: ["session:s1"] }], ungrouped: { collapsed: false, items: [] } },
      kept: true,
    });
    useGrantBosses.setState({ byGroup: { acme: { id: "driftwerk/allan", name: "Allan", level: "watch", served: true } }, readAt: { acme: Date.now() } });
    render(<SessionCard session={useDesk.getState().sessions.s1!} />);
    fireEvent.click(screen.getByRole("button", { name: "Session options" }));
    expect(screen.queryByRole("menuitem", { name: /^Hand to/ })).toBeNull();
  });

  it("offers no one while its group's boss on another hub is paused, not even this computer's own", async () => {
    await connect();
    useHubLayout.setState({
      layout: { groups: [{ id: "acme", name: "Acme", collapsed: false, items: ["session:s1"] }], ungrouped: { collapsed: false, items: [] } },
      kept: true,
    });
    useGrantBosses.setState({ byGroup: { acme: null }, bossed: { acme: true }, readAt: { acme: Date.now() } });
    render(<SessionCard session={useDesk.getState().sessions.s1!} />);
    fireEvent.click(screen.getByRole("button", { name: "Session options" }));
    expect(screen.queryByRole("menuitem", { name: /^Hand to/ })).toBeNull();
  });

  it("says the hub's refusal in its own words", async () => {
    await connect();
    render(<SessionCard session={useDesk.getState().sessions.s1!} />);
    hub.fetch = async () => json({ error: "Sarah only watches; set them to Act to run work." }, 409);
    fireEvent.click(screen.getByRole("button", { name: "Session options" }));
    await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: "Hand to Sarah" })));
    await waitFor(() => expect(JSON.stringify(useDesk.getState().error)).toContain("Sarah only watches; set them to Act to run work."));
  });
});
