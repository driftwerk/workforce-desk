import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeSocket } from "../testing/sockets";

// A DM stays still while its agent works (DW-1048): one activity line above
// a box that never changes for the turn, the turn's steps beside the chat
// on request, and folded into a chip on its answer.

vi.mock("../restore/boot", () => {
  const kept = new Map<string, unknown>();
  return {
    deskState: {
      get: (k: string) => kept.get(k),
      set: (k: string, v: unknown) => void kept.set(k, v),
      setSoon: (k: string, v: unknown) => void kept.set(k, v),
      remove: (k: string) => void kept.delete(k),
      watch: () => () => {},
      loaded: Promise.resolve(),
    },
  };
});
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve()) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})), emitTo: vi.fn(() => Promise.resolve()) }));
vi.mock("@tauri-apps/plugin-notification", () => ({}));
vi.mock("@workforce/rich", () => ({
  RichMarkdown: ({ text }: { text: string }) => text,
  RichHostProvider: ({ children }: { children: ReactNode }) => children,
}));

const { useChat } = await import("../chat/store");
const { FRAME_MS } = await import("../chat/conversation");
const { useDesk } = await import("../hub/store");
const { useSettings } = await import("../settings/store");
const { Rooms } = await import("./Rooms");

Element.prototype.scrollIntoView = () => {};

const KEY = "dw/allan";
const SESSION = "s-allan";

const box = () => screen.getByPlaceholderText("Message Allan") as HTMLTextAreaElement;
const form = () => box().closest("form")!;
const line = () => screen.getByRole("group", { name: "Allan’s activity" });
const type = (text: string) => {
  fireEvent.change(box(), { target: { value: text } });
  fireEvent.keyDown(box(), { key: "Enter" });
};
/** What the box is made of: every button in it and how it's drawn. */
const shape = () => ({ form: form().className, buttons: [...form().querySelectorAll("button")].map((b) => b.className) });

const open = async () => {
  render(<Rooms />);
  act(() => useChat.getState().openDm(KEY));
  await vi.waitFor(() => expect(FakeSocket.find("/ws", "allan")).toBeDefined());
  const s = FakeSocket.find("/ws", "allan")!;
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
    s.receive({ type: "connected", session_id: SESSION, features: ["desk.place", "desk.stream", "desk.queue"] });
  });
  return s;
};

/** Long enough for what a turn says as it goes to be shown. */
const drawn = () => new Promise((r) => setTimeout(r, FRAME_MS + 10));

/** Asks Allan something, and its turn reads a file. */
const working = async (s: FakeSocket) => {
  act(() => type("check the deploy"));
  const turn_ref = s.chats.at(-1)!.turn_ref as string;
  await act(async () => {
    s.receive({ type: "typing", session_id: SESSION, turn_ref });
    s.receive({ type: "tool_start", session_id: SESSION, turn_ref, content: "fs.read: deploy.log" });
    s.receive({ type: "turn_progress", session_id: SESSION, turn_ref, progress: { steps: [{ tool: "fs.read", detail: "Reading deploy.log", age_ms: 0 }], earlier: 0, earlier_ms: 0, quiet_ms: 0 } });
    await drawn();
  });
  return turn_ref;
};

const answers = (s: FakeSocket, turn_ref: string) =>
  act(async () => {
    s.receive({ type: "tool_end", session_id: SESSION, turn_ref, content: "fs.read (12ms, ok)" });
    s.receive({ type: "turn_progress", session_id: SESSION, turn_ref, progress: { steps: [{ tool: "fs.read", detail: "Reading deploy.log", age_ms: 0, took_ms: 12, ok: true }], earlier: 0, earlier_ms: 0, quiet_ms: 0 } });
    s.receive({ type: "stream_start", session_id: SESSION, turn_ref, id: "a1" });
    s.receive({ type: "stream_delta", session_id: SESSION, turn_ref, id: "a1", content: "The deploy is fine." });
    s.receive({ type: "stream_end", session_id: SESSION, turn_ref, id: "a1" });
    s.receive({ type: "turn_end", session_id: SESSION, turn_ref, id: "a1" });
    await drawn();
  });

beforeEach(() => {
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ messages: [], more: false }), { headers: { "content-type": "application/json" } })),
  );
  FakeSocket.reset();
  useSettings.setState({ chatActivity: "normal" });
  useDesk.setState({ view: "rooms", activeRoom: null, inbox: false, hub: null });
  for (const key of Object.keys(useChat.getState().conversations)) useChat.getState().forget(key);
  useChat.setState({
    hubs: [{ id: "dw", label: "Acme", url: "https://acme.example.com", local: false, revision: "t" }],
    roster: [{ hubId: "dw", id: "allan", name: "Allan", model: null, provider: null, isDefault: false }],
    rosterRead: true,
    queues: {},
    paused: {},
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("a DM while its agent works", () => {
  it("never changes the box you type in: Stop and the queue live on the line", async () => {
    const s = await open();
    fireEvent.change(box(), { target: { value: "x" } });
    const idle = shape();
    const was = form();
    fireEvent.change(box(), { target: { value: "" } });
    await working(s);
    act(() => useChat.getState().enqueue(KEY, "check prod"));
    fireEvent.change(box(), { target: { value: "and staging" } });
    expect(form()).toBe(was);
    expect(shape()).toEqual(idle);
    expect(within(form()).getByRole("button", { name: "Queue" }).className).toBe("btn btn-signal composer-send");
    expect(within(form()).queryByRole("button", { name: /Stop/ })).toBeNull();
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(shape()).toEqual(idle);
    expect(form().querySelector(".composer-queue")).toBeNull();
    expect(within(line()).getByRole("button", { name: "2 queued" })).toBeTruthy();
    expect(within(line()).getByRole("button", { name: "Stop Allan" })).toBeTruthy();
  });

  it("shows no turn card in the chat, only the line, and folds the steps into a chip on the answer", async () => {
    const s = await open();
    const ref = await working(s);
    expect(document.querySelector(".turn-card")).toBeNull();
    expect(within(line()).getByText("Reading deploy.log")).toBeTruthy();
    await answers(s, ref);
    expect(line().textContent).toContain("Allan is ready");
    const chip = screen.getByRole("button", { name: /^Thought for \d+s · 1 step$/ });
    expect(screen.queryByText(/What Allan did ·/)).toBeNull();
    chip.focus();
    fireEvent.click(chip);
    const drawer = screen.getByRole("dialog", { name: "What Allan did" });
    expect(within(drawer).getByText("fs.read: deploy.log")).toBeTruthy();
    expect(drawer.closest(".timeline")).toBeTruthy();
    fireEvent.keyDown(drawer, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(chip);
  });

  it("opens the turn's steps from the line, and closes them by itself when the answer comes, the focus going back to the box", async () => {
    const s = await open();
    const ref = await working(s);
    fireEvent.click(within(line()).getByRole("button", { name: /Details/ }));
    const drawer = screen.getByRole("dialog", { name: "What Allan is doing" });
    expect(within(drawer).getByText("Reading deploy.log", { selector: ".turn-current-title" })).toBeTruthy();
    expect(drawer.contains(document.activeElement)).toBe(true);
    await answers(s, ref);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(box());
  });

  it("keeps the drawer open on the answer's steps when you've used it as the turn ends", async () => {
    const s = await open();
    const ref = await working(s);
    fireEvent.click(within(line()).getByRole("button", { name: /Details/ }));
    const drawer = screen.getByRole("dialog", { name: "What Allan is doing" });
    fireEvent.pointerDown(within(drawer).getByText("Reading deploy.log", { selector: ".turn-current-title" }));
    await answers(s, ref);
    const now = screen.getByRole("dialog", { name: "What Allan did" });
    expect(within(now).getByText("fs.read: deploy.log")).toBeTruthy();
  });

  it("shows today's card for those who choose everything, and a chip taking no room for those who choose quiet", async () => {
    useSettings.setState({ chatActivity: "everything" });
    const s = await open();
    const ref = await working(s);
    expect(screen.getByRole("article", { name: "Allan’s turn" })).toBeTruthy();
    await answers(s, ref);
    expect(screen.queryByRole("article", { name: "Allan’s turn" })).toBeNull();
    expect(screen.getByRole("button", { name: /^Thought for/ })).toBeTruthy();
    act(() => useSettings.setState({ chatActivity: "quiet" }));
    expect(screen.getByRole("button", { name: /^Thought for/ }).classList.contains("thought-chip-quiet")).toBe(true);
    expect(within(line()).getByRole("button", { name: /^Last turn: Thought for/ })).toBeTruthy();
  });

  it("lets an answer that outgrows its room grow below what you're reading, with the way back to it", async () => {
    const s = await open();
    const ref = await working(s);
    const pane = document.querySelector<HTMLElement>(".dm-scroll")!;
    let tail = 0;
    let height = 1_000;
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const top = this.classList.contains("turn-slot") ? tail : 0;
      return { top, bottom: top, height: 0, left: 0, right: 0, width: 0, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
    });
    Object.defineProperty(pane, "clientHeight", { configurable: true, get: () => 200 });
    Object.defineProperty(pane, "scrollHeight", { configurable: true, get: () => height });
    pane.scrollTop = 800;
    fireEvent.scroll(pane);
    tail = 600;
    height = 1_600;
    await act(async () => {
      s.receive({ type: "stream_start", session_id: SESSION, turn_ref: ref, id: "a1" });
      s.receive({ type: "stream_delta", session_id: SESSION, turn_ref: ref, id: "a1", content: "A long answer." });
      await drawn();
    });
    expect(pane.scrollTop).toBe(800);
    fireEvent.click(screen.getByRole("button", { name: /^Jump to latest/ }));
    expect(pane.scrollTop).toBe(1_600);
    vi.restoreAllMocks();
  });

  it("leaves the focus in the box when the drawer you used turns to the answer's steps", async () => {
    const s = await open();
    const ref = await working(s);
    fireEvent.click(within(line()).getByRole("button", { name: /Details/ }));
    fireEvent.pointerDown(screen.getByRole("dialog", { name: "What Allan is doing" }));
    box().focus();
    await answers(s, ref);
    expect(screen.getByRole("dialog", { name: "What Allan did" })).toBeTruthy();
    expect(document.activeElement).toBe(box());
  });

  it("stops the turn on Esc in the box, with its steps or its queue open", async () => {
    const cancel = vi.fn();
    const was = useChat.getState().cancel;
    useChat.setState({ cancel });
    const s = await open();
    await working(s);
    fireEvent.click(within(line()).getByRole("button", { name: /Details/ }));
    act(() => useChat.getState().enqueue(KEY, "and staging"));
    fireEvent.click(within(line()).getByRole("button", { name: "1 queued" }));
    box().focus();
    fireEvent.keyDown(box(), { key: "Escape" });
    expect(cancel).toHaveBeenCalledWith("dw/allan");
    useChat.setState({ cancel: was });
  });
});
