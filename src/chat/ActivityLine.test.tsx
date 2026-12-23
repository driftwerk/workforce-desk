import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ActivityLine } from "./ActivityLine";
import { emptyConversation, type ConversationState } from "./conversation";
import { useChat } from "./store";
import type { ToolCall } from "./types";

const T0 = Date.parse("2026-12-23T10:00:00Z");
const KEY = "dw/allan";

const idle = (): ConversationState => ({ ...emptyConversation(), connected: true });
const busy = (): ConversationState => ({ ...idle(), working: { since: T0 - 14_000, at: T0, phase: "working", step: "Running exec.run" } });
const tools = (detail: string): ToolCall[] => [{ name: `exec.run: ${detail}`, done: false, startedAt: T0 - 2_000 }];

const pause = vi.fn();
const resume = vi.fn();
const cancel = vi.fn();
const onOpen = vi.fn();

beforeEach(() => {
  vi.useFakeTimers({ now: T0 });
  [pause, resume, cancel, onOpen].forEach((f) => f.mockClear());
  useChat.setState({ paused: {}, queues: {}, pause, resume, cancel });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const line = (props: Partial<Parameters<typeof ActivityLine>[0]> = {}) => (
  <ActivityLine turnKey={KEY} queueKey={KEY} name="Allan" convo={idle()} connected open={false} onOpen={onOpen} {...props} />
);
const group = () => screen.getByRole("group", { name: "Allan’s activity" });

describe("the activity line", () => {
  it("is one element, the same whether Allan is ready or working: only its words change", () => {
    const { rerender } = render(line());
    const before = group();
    expect(before.textContent).toContain("Allan is ready");
    expect(before.hasAttribute("data-busy")).toBe(false);
    rerender(line({ convo: busy(), tools: tools("Running the 3 failing tests") }));
    expect(group()).toBe(before);
    expect(before.className).toBe("activity-line tone-working");
    expect(before.hasAttribute("data-busy")).toBe(true);
    expect(within(before).getByText("Running the 3 failing tests")).toBeTruthy();
    expect(before.textContent).toContain("14s");
    act(() => void vi.advanceTimersByTime(5_000));
    expect(before.textContent).toContain("19s");
  });

  it("pauses and stops the turn where it runs, and once paused offers Resume", () => {
    const { rerender } = render(line({ turnKey: "dw/allan", queueKey: "dw/allan#k4", convo: busy() }));
    fireEvent.click(screen.getByRole("button", { name: "Pause Allan" }));
    fireEvent.click(screen.getByRole("button", { name: "Stop Allan" }));
    expect(pause).toHaveBeenCalledWith("dw/allan");
    expect(cancel).toHaveBeenCalledWith("dw/allan");
    act(() => useChat.setState({ paused: { [KEY]: { since: T0 - 14_000, at: T0, steps: 2 } } }));
    rerender(line({ convo: { ...busy(), working: null } }));
    expect(group().textContent).toContain("Paused");
    expect(screen.queryByRole("button", { name: /Pause Allan|Stop Allan/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    expect(resume).toHaveBeenCalledWith(KEY);
  });

  it("opens the turn's steps, or the last answer's once Allan is ready", () => {
    const { rerender } = render(line({ convo: busy() }));
    fireEvent.click(screen.getByRole("button", { name: /Details/ }));
    expect(onOpen).toHaveBeenLastCalledWith({ kind: "live" }, expect.any(HTMLButtonElement));
    rerender(line({ last: { id: "a1", label: "Thought for 41s · 6 steps" } }));
    fireEvent.click(screen.getByRole("button", { name: "Last turn: Thought for 41s · 6 steps ›" }));
    expect(onOpen).toHaveBeenLastCalledWith({ kind: "message", id: "a1" }, expect.any(HTMLButtonElement));
  });

  it("offers no Stop for a turn answering in a thread, and says so", () => {
    render(line({ convo: busy(), elsewhere: "k4" }));
    expect(group().textContent).toContain("Allan is answering in a thread");
    expect(screen.queryByRole("button", { name: /Stop|Pause/ })).toBeNull();
  });

  it("says when Allan is reconnecting", () => {
    render(line({ connected: false }));
    expect(group().textContent).toContain("Allan is reconnecting…");
  });

  it("tells a screen reader what changed, politely and at most every few seconds", () => {
    const { rerender } = render(line({ convo: busy(), tools: tools("Reading 3 files") }));
    const said = group().querySelector("[aria-live='polite']")!;
    expect(said.textContent).toBe("Allan: Reading 3 files");
    rerender(line({ convo: busy(), tools: tools("Asking the export session") }));
    act(() => void vi.advanceTimersByTime(0));
    expect(said.textContent).toBe("Allan: Asking the export session");
    rerender(line({ convo: busy(), tools: tools("Running the tests") }));
    rerender(line({ convo: busy(), tools: tools("Writing it up") }));
    act(() => void vi.advanceTimersByTime(3_000));
    expect(said.textContent).toBe("Allan: Asking the export session");
    act(() => void vi.advanceTimersByTime(1_000));
    expect(said.textContent).toBe("Allan: Writing it up");
  });
});

describe("what's queued, on the line", () => {
  const queue = (paused = false) =>
    act(() => useChat.setState({ queues: { [KEY]: { items: [{ id: "q1", text: "and staging" }, { id: "q2", text: "then tell me" }], paused } } }));

  it("shows as a count that opens the messages over the chat, and Escape closes them", () => {
    render(line({ convo: busy() }));
    queue();
    const opener = screen.getByRole("button", { name: "2 queued" });
    expect(document.querySelector(".queued-text")).toBeNull();
    fireEvent.click(opener);
    expect([...document.querySelectorAll(".queued-text")].map((e) => e.textContent)).toEqual(["and staging", "then tell me"]);
    expect(document.querySelector(".activity-queue")!.closest("form")).toBeNull();
    fireEvent.keyDown(screen.getByText("and staging"), { key: "Escape" });
    expect(document.querySelector(".queued-text")).toBeNull();
  });

  it("doesn't open by itself again once what was queued has gone", () => {
    render(line({ convo: busy() }));
    queue();
    fireEvent.click(screen.getByRole("button", { name: "2 queued" }));
    act(() => useChat.setState({ queues: { [KEY]: { items: [], paused: false } } }));
    queue();
    expect(screen.getByRole("button", { name: "2 queued" }).getAttribute("aria-expanded")).toBe("false");
    expect(document.querySelector(".queued-text")).toBeNull();
  });

  it("opens by itself when ↑ asks to edit a queued message", () => {
    render(line({ convo: busy() }));
    queue();
    act(() => useChat.setState((s) => ({ queues: { [KEY]: { ...s.queues[KEY]!, editing: "q2" } } })));
    expect(screen.getByRole("textbox", { name: "Edit queued message" })).toBeTruthy();
  });

  it("waits after a Stop, and Stop on the line holds a queue that would go", () => {
    render(line());
    queue(true);
    expect(screen.getByRole("button", { name: "2 waiting" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Stop Allan" })).toBeNull();
    queue(false);
    fireEvent.click(screen.getByRole("button", { name: "Stop Allan" }));
    expect(cancel).toHaveBeenCalledWith(KEY);
  });
});
