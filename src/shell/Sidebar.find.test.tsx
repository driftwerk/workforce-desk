import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ticket } from "../board/testing";
import { useBoard } from "../board/store";
import { useChat } from "../chat/store";
import { clearFind, useFind } from "../groups/find";
import { useFindShortcut } from "../groups/FindParts";
import { clearSelection, useSelection } from "../groups/selection";
import { MAIN_GRID } from "../grids/model";
import type { GridStorage } from "../grids/storage";
import { deliver, layOut, setFocus, startGrids, useGrids } from "../grids/store";
import { useMachines } from "../hub/engines";
import { useDesk } from "../hub/store";
import type { Session } from "../hub/types";
import { useSettings } from "../settings/store";
import { defaultShortcuts } from "../shortcuts/keys";
import { Sidebar } from "./Sidebar";
import { reloadSections, SECTIONS_KEY, setSectionOpen, useSections } from "./SideSection";
import { useUi } from "./ui";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve()) }));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: vi.fn(async () => "0.2.93") }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})), emitTo: vi.fn(() => Promise.resolve()) }));
vi.mock("@xterm/xterm", () => ({ Terminal: class {} }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class {} }));

// Which rows are drawn: each draws its name's marks.
const drawn = vi.hoisted(() => [] as string[]);
vi.mock("../groups/FindParts", async (real) => {
  const parts = await real<typeof import("../groups/FindParts")>();
  return { ...parts, Hits: (p: { q: string; text: string }) => (drawn.push(p.text), parts.Hits(p)) };
});

// dnd-kit's drags need a real pointer: the groups' handler is taken here and
// called as a drop would.
type Ended = (e: unknown) => void;
const dnd = vi.hoisted(() => ({ ended: null as Ended | null }));
vi.mock("@dnd-kit/react", () => ({
  DragDropProvider: ({ children, onDragEnd }: { children: ReactNode; onDragEnd?: Ended }) => {
    if (onDragEnd) dnd.ended = onDragEnd;
    return children;
  },
  DragOverlay: () => null,
  useDraggable: () => ({ isDragSource: false }),
  useDroppable: () => ({}),
}));

const session = (id: string, name: string, more: Partial<Session> = {}): Session =>
  ({ id, engine: "claude", name, goal: "", cwd: "/tmp", branch: null, origin: "desk", state: "idle", live: false, pending: null, approvals: "desk", createdAt: "2026-11-05T09:00:00Z", updatedAt: "2026-11-05T09:00:00Z", ...more }) as Session;

const GROUPS = [
  { id: "acme", name: "Acme", collapsed: true, items: ["session:s1", "session:s2", "session:s3"] },
  { id: "beta", name: "Beta", collapsed: false, items: ["session:s4"] },
];

const none = () => {};
const said = vi.fn();
function Desk() {
  useFindShortcut();
  return <Sidebar onAsk={none} onNewSession={none} onNewRoom={none} onNewCrew={none} onSettings={none} onSearchSaid={said} />;
}
const sidebar = () => render(<Desk />);
const field = () => screen.getByRole<HTMLInputElement>("searchbox", { name: "Find a session" });
const type = (value: string) => fireEvent.change(field(), { target: { value } });
const press = (key: string, more = {}) => fireEvent.keyDown(field(), { key, ...more });
const names = () => screen.getAllByRole("button").filter((b) => b.dataset.item).map((b) => b.querySelector(".gi-name")!.textContent);
const row = (name: string) => screen.getAllByRole("button").find((b) => b.dataset.item && b.querySelector(".gi-name")?.textContent === name)!;
const at = () => document.querySelector(".found-at .gi-name")?.textContent ?? null;
const heads = () => [...document.querySelectorAll(".grp-toggle")].map((h) => `${h.querySelector(".grp-name")!.textContent} ${h.querySelector(".grp-count")!.textContent}`);
const layout = () => JSON.stringify([useSettings.getState().groups, useSettings.getState().ungrouped, localStorage.getItem(SECTIONS_KEY)]);

beforeEach(() => {
  localStorage.clear();
  reloadSections();
  said.mockClear();
  Element.prototype.scrollIntoView = vi.fn();
  useUi.setState({ scroll: {}, settings: null });
  useChat.setState({ hubs: [{ id: "local", label: "This computer", url: "", local: true, revision: "" }], roster: [] });
  useMachines.setState({ machines: [] });
  useBoard.setState({ boards: {}, tickets: { t7: ticket(7, { title: "Restore a backup", assignee: { kind: "session", id: "s4", name: "docs" } }) } });
  useSettings.setState({ loaded: true, shortcuts: {}, keys: defaultShortcuts(), groups: GROUPS, ungrouped: { collapsed: false, items: [] }, sessionNames: { s5: "ACM-5" } });
  useGrids.setState({ ready: false, role: { kind: "main" }, order: [], grids: {}, active: MAIN_GRID, focus: {}, open: {}, undo: {}, flash: null });
  const kept = new Map<string, unknown>();
  startGrids({ get: (k: string) => kept.get(k), set: (k: string, v: unknown) => void kept.set(k, structuredClone(v)), remove: (k: string) => void kept.delete(k), subscribe: () => () => {} } as GridStorage, { kind: "main" }, { deliver: vi.fn(), rename: vi.fn() });
  useDesk.setState({
    view: "dashboard",
    rooms: {},
    openId: null,
    sessions: {
      s1: session("s1", "ACM-12", { state: "done" }),
      s2: session("s2", "ACM-1", { state: "blocked" }),
      s3: session("s3", "web", { state: "blocked", cwd: "/Users/me/acm" }),
      s4: session("s4", "docs", { state: "asking" }),
      s5: session("s5", "helper-5"),
    },
  });
});
afterEach(() => {
  cleanup();
  clearFind();
  clearSelection();
});

describe("Find a session", () => {
  it("shows only what matches, under its groups, and says how many of each", () => {
    sidebar();
    expect(screen.getByRole("region", { name: "Rooms" })).toBeTruthy();
    type("acm");
    expect(names()).toEqual(["ACM-12", "ACM-1", "ACM-5"]);
    expect(heads()).toEqual(["Acme 2 of 3", "Ungrouped 1 of 1"]);
    for (const name of ["Dashboards", "Grids", "Rooms", "Boards"]) expect(screen.queryByRole("region", { name })).toBeNull();
    expect(screen.queryByRole("button", { name: "Groups" })).toBeNull();
    expect(document.querySelector(".find-count")!.textContent).toBe("3");
    expect([...document.querySelectorAll(".gi-name mark")].map((m) => m.textContent)).toEqual(["ACM", "ACM", "ACM"]);
  });

  it("opens groups and the section for the search only, and never saves it", () => {
    setSectionOpen("groups", false);
    const before = layout();
    const { container } = sidebar();
    expect(names.bind(null)()).toEqual([]);
    type("acm-12");
    expect(names()).toEqual(["ACM-12"]);
    // Folding one here is the search's own too.
    fireEvent.click(container.querySelector(".grp-toggle")!);
    expect(layout()).toBe(before);
    expect(names()).toEqual([]);
    press("Escape");
    expect(layout()).toBe(before);
    expect(useSections.getState().closed.groups).toBe(true);
    expect(field().value).toBe("");
  });

  it("keeps those that only mention it behind a line, and opens it", () => {
    sidebar();
    type("acm");
    const line = screen.getByRole("button", { name: "2 more mention “acm” in their title or group" });
    expect(line.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(line);
    expect(names()).toEqual(["ACM-12", "ACM-1", "ACM-5", "web", "docs"]);
    // In Acme: its heading doesn't stand over this list.
    expect(row("web").querySelector(".gi-why")!.textContent).toBe("Acme");
  });

  it("searches titles when no name matches, and shows the title, also on the row selected", () => {
    sidebar();
    type("backup");
    expect(names()).toEqual(["docs"]);
    expect(row("docs").querySelector(".gi-why")!.textContent).toBe("ACM-7 · Restore a backup");
    expect(row("docs").querySelector(".gi-why mark")!.textContent).toBe("backup");
    type("docs");
    expect(row("docs").querySelector(".gi-why")!.textContent).toBe("ACM-7 · Restore a backup");
  });

  it("marks a group's name when that is what matches", () => {
    sidebar();
    const marked = () => [...document.querySelectorAll(".grp-name mark")].map((m) => m.textContent);
    type("beta");
    expect(names()).toEqual(["docs"]);
    expect(marked()).toEqual(["Beta"]);
    // Sessions' own names match: the heading isn't why they're here.
    type("acm");
    expect(marked()).toEqual([]);
  });

  it("moves with the arrows, and Enter opens the one selected and puts the sidebar back", () => {
    sidebar();
    const before = layout();
    type("acm");
    expect(at()).toBe("ACM-12");
    press("ArrowUp");
    press("ArrowDown");
    press("ArrowDown");
    expect(at()).toBe("ACM-5");
    press("ArrowDown");
    press("ArrowUp");
    expect(at()).toBe("ACM-1");
    press("Enter");
    expect(useDesk.getState().openId).toBe("s2");
    expect(field().value).toBe("");
    expect(layout()).toBe(before);
  });

  it("starts on the session of exactly that name, and stays on its row as others join", () => {
    sidebar();
    type("acm-1");
    expect(names()).toEqual(["ACM-12", "ACM-1"]);
    expect(at()).toBe("ACM-1");
    type("acm");
    expect(at()).toBe("ACM-12");
    act(() => useSettings.setState({ groups: [{ ...GROUPS[0]!, items: ["session:s9", ...GROUPS[0]!.items] }, GROUPS[1]!] }));
    act(() => useDesk.setState((s) => ({ sessions: { ...s.sessions, s9: session("s9", "ACM-90") } })));
    expect(names()[0]).toBe("ACM-90");
    expect(at()).toBe("ACM-12");
    // Renamed away, it leaves the results.
    act(() => useSettings.setState({ sessionNames: { s1: "other", s5: "ACM-5" } }));
    expect(names()).toEqual(["ACM-90", "ACM-1", "ACM-5"]);
    expect(at()).toBe("ACM-90");
  });

  it("leaves Enter and Escape to an input method while it composes", () => {
    sidebar();
    type("acm");
    press("Enter", { isComposing: true });
    press("Escape", { isComposing: true });
    expect(useDesk.getState().openId).toBeNull();
    expect(field().value).toBe("acm");
  });

  it("puts the scroll position back, and doesn't keep the one among the results", () => {
    vi.useFakeTimers();
    const { container } = sidebar();
    const scroller = container.querySelector<HTMLElement>(".side-scroll")!;
    scroller.scrollTop = 240;
    fireEvent.scroll(scroller);
    // Before the place is kept, as typing straight after a scroll.
    type("acm");
    expect(scroller.scrollTop).toBe(0);
    scroller.scrollTop = 12;
    fireEvent.scroll(scroller);
    act(() => void vi.advanceTimersByTime(5000));
    expect(useUi.getState().scroll.sidebar).toBe(240);
    type("acm-1");
    press("Escape");
    expect(scroller.scrollTop).toBe(240);
    vi.useRealTimers();
  });

  it("clears on Escape without closing anything else, and leaves the field on the next", () => {
    const heard = vi.fn();
    window.addEventListener("keydown", heard);
    sidebar();
    act(() => field().focus());
    type("acm");
    press("Escape");
    expect(document.activeElement).toBe(field());
    press("Escape");
    expect(document.activeElement).not.toBe(field());
    expect(heard).not.toHaveBeenCalled();
    window.removeEventListener("keydown", heard);
  });

  it("says how many hidden sessions need you, and shows them", () => {
    sidebar();
    expect(screen.queryByText(/hidden session/)).toBeNull();
    type("acm-12");
    // ACM-1, web and docs wait on you.
    fireEvent.click(screen.getByRole("button", { name: "3 hidden sessions need you Show" }));
    expect(names()).toEqual(["ACM-1", "web", "docs"]);
    // They don't answer what was typed: nothing in them is marked.
    expect(document.querySelector(".side-scroll mark")).toBeNull();
    expect(heads()).toEqual(["Acme 2 of 3", "Beta 1 of 1"]);
    fireEvent.click(screen.getByRole("button", { name: "Showing 3 that need you Back" }));
    expect(names()).toEqual(["ACM-12"]);
    act(() => useDesk.setState((s) => ({ sessions: { ...s.sessions, s3: session("s3", "web"), s4: session("s4", "docs", { state: "asking", bossHas: "Desk" }) } })));
    expect(screen.getByRole("button", { name: "1 hidden session needs you Show" })).toBeTruthy();
    type("acm-1");
    expect(screen.queryByText(/hidden session/)).toBeNull();
  });

  it("says when nothing matches, and offers to search what was said", () => {
    sidebar();
    type("acm-999");
    expect(screen.getByText("No session matches “acm-999”")).toBeTruthy();
    expect(screen.getByText("Esc brings everything back.")).toBeTruthy();
    press("Enter");
    expect(field().value).toBe("acm-999");
    fireEvent.click(screen.getByRole("button", { name: "Search what was said ⌘K" }));
    expect(said).toHaveBeenCalledOnce();
  });

  it("says the count and the row selected to a screen reader", () => {
    sidebar();
    const live = () => document.querySelector("[data-find-says]")!;
    expect(live().getAttribute("aria-live")).toBe("polite");
    expect(live().textContent).toBe("");
    type("acm");
    expect(live().textContent).toBe("3 matches. ACM-12, Acme, Claude, 1 of 3");
    press("ArrowDown");
    expect(live().textContent).toBe("3 matches. ACM-1, Acme, needs you, 2 of 3");
    type("zzz");
    expect(live().textContent).toBe("No matches. ");
  });

  it("selects and acts only on rows in sight", () => {
    sidebar();
    // Picked before, then out of sight: let go.
    fireEvent.click(row("docs"), { metaKey: true });
    fireEvent.click(row("ACM-5"), { metaKey: true });
    type("acm");
    fireEvent.keyDown(row("ACM-1"), { key: "a", metaKey: true });
    expect([...useSelection.getState().keys].sort()).toEqual(["session:s1", "session:s2", "session:s5"]);
    expect(screen.getByText("3 selected")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Remove 3 sessions" })).toBeTruthy();
    type("acm-5");
    expect([...useSelection.getState().keys]).toEqual(["session:s5"]);
    // A group's menu: only those found in it, and nothing that clears all.
    type("acm");
    fireEvent.contextMenu(document.querySelector(".grp-toggle")!);
    expect(screen.queryByRole("menuitem", { name: /Clear finished/ })).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: "Select the 2 found in Acme" }));
    expect([...useSelection.getState().keys].sort()).toEqual(["session:s1", "session:s2"]);
    expect(useSettings.getState().groups).toEqual(GROUPS);
  });

  it("moves nothing while finding: not by key, nor by dropping", async () => {
    sidebar();
    type("acm");
    const before = layout();
    fireEvent.keyDown(row("ACM-1"), { key: "ArrowUp", altKey: true });
    fireEvent.keyDown(document.querySelector(".grp-toggle")!, { key: "ArrowDown", altKey: true });
    const drop = () =>
      act(async () => dnd.ended!({ canceled: false, operation: { source: { id: "session:s5", type: "item" }, target: { id: "group:beta", type: "group", element: null }, position: { current: { x: 0, y: 0 } } } }));
    await drop();
    expect(layout()).toBe(before);
    expect(screen.getByText("Clear Find a session to move things")).toBeTruthy();
    press("Escape");
    await drop();
    expect(layout()).not.toBe(before);
  });

  it("opens one in a grid without opening its group", () => {
    useDesk.setState({ view: "grids" });
    layOut(MAIN_GRID, "halves");
    deliver(MAIN_GRID, { kind: "session", sessionId: "s1" });
    deliver(MAIN_GRID, { kind: "session", sessionId: "s4" });
    sidebar();
    const before = layout();
    type("acm-12");
    press("Enter");
    const grid = useGrids.getState();
    expect(grid.focus[MAIN_GRID]).toBe(grid.grids[MAIN_GRID]!.panes.find((p) => p.content?.kind === "session" && p.content.sessionId === "s1")!.id);
    expect(useFind.getState().text).toBe("");
    expect(layout()).toBe(before);
  });

  it("is reached with ⌘P, from a text field and from Settings, over what was typed", () => {
    render(<textarea aria-label="Composer" />);
    sidebar();
    type("acm");
    useUi.setState({ settings: "general" } as never);
    const composer = screen.getByRole("textbox", { name: "Composer" });
    act(() => composer.focus());
    fireEvent.keyDown(composer, { code: "KeyP", key: "p", metaKey: true });
    expect(document.activeElement).toBe(field());
    expect([field().selectionStart, field().selectionEnd]).toEqual([0, 3]);
    expect(useUi.getState().settings).toBeNull();
    press("Escape");
    expect(within(document.querySelector<HTMLElement>(".find")!).getByText("⌘P")).toBeTruthy();
  });

  it("isn't reached with ⌘P behind a dialog or an open menu", () => {
    sidebar();
    for (const role of ["dialog", "menu"]) {
      const { unmount } = render(<div role={role} aria-modal={role === "dialog" ? true : undefined} />);
      fireEvent.keyDown(document.body, { code: "KeyP", key: "p", metaKey: true });
      expect(document.activeElement).not.toBe(field());
      unmount();
    }
    fireEvent.keyDown(document.body, { code: "KeyP", key: "p", metaKey: true });
    expect(document.activeElement).toBe(field());
  });

  it("keeps focus in the field when a heading or a row is pressed, so the keys go on", () => {
    sidebar();
    act(() => field().focus());
    // At rest, a press does as it always did.
    expect(fireEvent.mouseDown(row("docs"))).toBe(true);
    type("acm");
    expect(fireEvent.mouseDown(document.querySelector(".grp-toggle")!)).toBe(false);
    expect(fireEvent.mouseDown(row("ACM-1"))).toBe(false);
    // A click opens it and keeps the results, from which ↓ goes on.
    fireEvent.click(row("ACM-1"));
    expect(useDesk.getState().openId).toBe("s2");
    expect(at()).toBe("ACM-1");
    press("ArrowDown");
    expect(at()).toBe("ACM-5");
  });

  it("clears on Escape on a found row too", () => {
    sidebar();
    type("acm");
    fireEvent.keyDown(row("ACM-1"), { key: "Escape" });
    expect(field().value).toBe("");
  });

  it("goes back to the matches once all that need you are seen to, and stays there", () => {
    const states = (s3: string, s4: string) =>
      act(() => useDesk.setState((s) => ({ sessions: { ...s.sessions, s2: session("s2", "ACM-1"), s3: session("s3", "web", { state: s3 as never }), s4: session("s4", "docs", { state: s4 as never }) } })));
    sidebar();
    type("acm-12");
    fireEvent.click(screen.getByRole("button", { name: /hidden sessions need you/ }));
    expect(document.querySelector("[data-find-says]")!.textContent).toMatch(/^3 that need you\. ACM-1,/);
    states("blocked", "idle");
    expect(names()).toEqual(["web"]);
    states("idle", "idle");
    expect(names()).toEqual(["ACM-12"]);
    states("idle", "blocked");
    expect(names()).toEqual(["ACM-12"]);
    expect(screen.getByRole("button", { name: "1 hidden session needs you Show" })).toBeTruthy();
  });

  it("keeps groups as they were when focus moves to another pane while finding", () => {
    useDesk.setState({ view: "grids" });
    layOut(MAIN_GRID, "halves");
    deliver(MAIN_GRID, { kind: "session", sessionId: "s1" });
    deliver(MAIN_GRID, { kind: "session", sessionId: "s4" });
    const pane = (id: string) => useGrids.getState().grids[MAIN_GRID]!.panes.find((p) => p.content?.kind === "session" && p.content.sessionId === id)!.id;
    setFocus(MAIN_GRID, pane("s4"));
    sidebar();
    const before = layout();
    type("acm");
    act(() => setFocus(MAIN_GRID, pane("s1")));
    expect(layout()).toBe(before);
    // At rest it opens the group, as ever.
    press("Escape");
    act(() => setFocus(MAIN_GRID, pane("s4")));
    act(() => setFocus(MAIN_GRID, pane("s1")));
    expect(layout()).not.toBe(before);
  });

  it("finds a machine's sessions, and leaves one that can't be reached out of those that need you", () => {
    const devbox = (kind: string) => useMachines.setState({ machines: [{ id: "devbox", name: "devbox", target: "devbox", version: null, state: { kind } } as never], listed: true });
    devbox("ready");
    useDesk.setState((s) => ({
      sessions: { ...s.sessions, "devbox/d1": { ...session("d1", "far-1", { state: "blocked" }), machine: "devbox" } },
      engines: { devbox: { hub: null as never, connected: true, loaded: true, error: null } },
    }));
    sidebar();
    type("devbox");
    expect(names()).toEqual(["far-1"]);
    expect(row("far-1").querySelector(".gi-machine mark")!.textContent).toBe("devbox");
    type("acm-12");
    expect(screen.getByText("4 hidden sessions need you")).toBeTruthy();
    act(() => devbox("unreachable"));
    expect(screen.getByText("3 hidden sessions need you")).toBeTruthy();
    act(() => useDesk.setState({ engines: {} }));
  });

  it("draws again only the rows that ↓ changes", () => {
    sidebar();
    type("acm");
    drawn.length = 0;
    press("ArrowDown");
    expect(new Set(drawn.filter((t) => t.startsWith("ACM-") && !t.includes("·")))).toEqual(new Set(["ACM-12", "ACM-1"]));
  });

  it("keeps the place last left when it's used before that could be put back", () => {
    vi.useFakeTimers();
    useUi.setState({ scroll: { sidebar: 300 } });
    const { container } = sidebar();
    const scroller = container.querySelector<HTMLElement>(".side-scroll")!;
    type("acm");
    // Tall enough only now: not moved among the results.
    Object.defineProperty(scroller, "scrollHeight", { value: 2000, configurable: true });
    act(() => void vi.advanceTimersByTime(100));
    expect(scroller.scrollTop).toBe(0);
    press("Escape");
    expect(scroller.scrollTop).toBe(300);
    vi.useRealTimers();
  });
});
