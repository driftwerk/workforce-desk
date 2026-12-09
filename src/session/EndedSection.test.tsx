import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { deskListeners, useDesk } from "../hub/store";
import type { DeskEvent, Session } from "../hub/types";
import { EndedSection } from "./EndedSection";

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
    useDesk.setState({ hub: { closedSessions, resume } as never });
    render(<EndedSection />);
    const section = await screen.findByRole("region", { name: "Recently ended" });
    fireEvent.click(within(section).getByRole("button", { name: "fix the login" }));
    await waitFor(() => expect(resume).toHaveBeenCalledWith("a"));
    await waitFor(() => expect(useDesk.getState().openId).toBe("a"));
    // Another ends: the list reads again and shows it.
    list = [ended("b", "write the docs"), ...list];
    hear({ type: "session", session: ended("b", "write the docs") } as DeskEvent);
    expect(await within(section).findByRole("button", { name: "write the docs" })).toBeTruthy();
  });

  it("offers Remove from a row's options, and shows nothing when none ended", async () => {
    useDesk.setState({ hub: { closedSessions: vi.fn(async () => [ended("a", "old work")]) } as never });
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
