import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deskListeners, useDesk } from "../hub/store";
import type { DeskEvent, Session } from "../hub/types";
import { EndedSection } from "./EndedSection";
import { markEnded, reloadEnded, useEndedByYou } from "./ended";
import { endSessionNow } from "./lifecycle";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve()) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})), emitTo: vi.fn(() => Promise.resolve()) }));

const ended = (id: string, name: string, more: Partial<Session> = {}): Session => ({
  id,
  engine: "claude",
  name,
  goal: "",
  cwd: "/tmp",
  branch: null,
  origin: "desk",
  state: "closed",
  live: false,
  cliSessionId: `cli-${id}`,
  lastPrompt: null,
  lastReply: null,
  currentTool: null,
  pending: null,
  approvals: "desk",
  createdAt: "2026-12-09T07:00:00Z",
  updatedAt: "2026-12-09T07:00:00Z",
  ...more,
});

beforeEach(() => {
  localStorage.clear();
  reloadEnded();
});

afterEach(() => {
  cleanup();
  useDesk.setState({ hub: null, openId: null });
});

const hear = (e: DeskEvent) => act(() => deskListeners.forEach((l) => l(e)));

describe("Recently ended", () => {
  it("keeps a session you ended in the sidebar, to resume where it was", async () => {
    let list = [ended("a", "fix the login")];
    const closedSessions = vi.fn(async () => list);
    const resume = vi.fn(async (id: string) => ended(id, "fix the login", { state: "starting", live: true }));
    const end = vi.fn(async () => undefined);
    useDesk.setState({ hub: { closedSessions, resume, end } as never });
    markEnded("a");
    render(<EndedSection />);
    const section = await screen.findByRole("region", { name: "Recently ended" });
    fireEvent.click(within(section).getByRole("button", { name: "fix the login" }));
    await waitFor(() => expect(resume).toHaveBeenCalledWith("a"));
    await waitFor(() => expect(useDesk.getState().openId).toBe("a"));
    // Resumed, it's forgotten: closed again by its boss, it isn't listed.
    expect(useEndedByYou.getState().keys).toEqual([]);
    // You end another: the list reads again and shows it.
    list = [ended("b", "write the docs"), ...list];
    await endSessionNow("b").catch(() => undefined);
    hear({ type: "session", session: ended("b", "write the docs") } as DeskEvent);
    // Empty once it resumed, the section shows again with it.
    await waitFor(() => expect(within(screen.getByRole("region", { name: "Recently ended" })).getByRole("button", { name: "write the docs" })).toBeTruthy());
    expect(screen.queryByRole("button", { name: "fix the login" })).toBeNull();
  });

  it("lists only what you ended: not what a boss closed as finished, nor what was removed", async () => {
    const closedSessions = vi.fn(async () => [ended("boss", "boss finished it"), ended("mine", "my work")]);
    useDesk.setState({ hub: { closedSessions } as never });
    markEnded("mine");
    render(<EndedSection />);
    const section = await screen.findByRole("region", { name: "Recently ended" });
    expect(within(section).getByRole("button", { name: "my work" })).toBeTruthy();
    expect(within(section).queryByRole("button", { name: "boss finished it" })).toBeNull();
    // Removed: forgotten, and gone from the list.
    closedSessions.mockResolvedValue([ended("boss", "boss finished it")]);
    hear({ type: "removed", id: "mine" } as DeskEvent);
    expect(useEndedByYou.getState().keys).toEqual([]);
    await waitFor(() => expect(screen.queryByRole("region", { name: "Recently ended" })).toBeNull());
  });

  it("offers Remove from a row's options, and shows nothing when none ended", async () => {
    useDesk.setState({ hub: { closedSessions: vi.fn(async () => [ended("a", "old work")]) } as never });
    markEnded("a");
    render(<EndedSection />);
    const section = await screen.findByRole("region", { name: "Recently ended" });
    fireEvent.click(within(section).getByRole("button", { name: "old work options" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove…" }));
    expect(await screen.findByRole("dialog", { name: /Remove/ })).toBeTruthy();
    cleanup();
    useDesk.setState({ hub: { closedSessions: vi.fn(async () => []) } as never });
    render(<EndedSection />);
    await act(async () => {});
    expect(screen.queryByRole("region", { name: "Recently ended" })).toBeNull();
  });
});
