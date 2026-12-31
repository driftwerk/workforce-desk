import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useCost } from "../cost/ask";
import { CostDialog, GO_AHEAD } from "../cost/CostDialog";
import { useAccounts } from "../engines/accounts";
import { HubError } from "../hub/client";
import { useDesk } from "../hub/store";
import { lined } from "../line/testing";
import { useSessionMenu } from "./menu";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve()) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})), emitTo: vi.fn(() => Promise.resolve()) }));

const WARNING = `Personal is at its limit. ${"A turn there may be charged as extra usage. ".repeat(6)}`.trim();
const hub = { switchAccount: vi.fn(), switchAccountAnyway: vi.fn() };
const account = (id: string, name: string) => ({ id, engine: "claude" as const, name, isDefault: false, signedIn: true, sessions: [], createdAt: "2026-11-06T09:00:00Z" });

beforeEach(() => {
  hub.switchAccount.mockReset().mockResolvedValue({});
  hub.switchAccountAnyway.mockReset().mockResolvedValue({});
  useCost.setState({ asks: [] });
  useDesk.setState({ hub: hub as never, error: null });
  useAccounts.setState({ accounts: [account("a-w", "Work"), account("a-p", "Personal")], claudeSignIn: null });
});
afterEach(() => {
  cleanup();
  useAccounts.setState({ accounts: [] });
});

/** Moves the session to Personal from its menu. */
const move = async () => {
  render(<CostDialog />);
  const s = lined({ caps: { ...lined().caps!, accounts: "token" } as never, account: { id: "a-w", name: "Work" } });
  const { result } = renderHook(() => useSessionMenu(s));
  const menu = result.current.session.find((e) => e.kind === "item" && e.label === "Account") as unknown as { submenu: { label: string; onSelect: () => void }[] };
  await act(async () => menu.submenu.find((e) => e.label === "Personal")!.onSelect());
};
const press = (name: string) => act(async () => void fireEvent.click(screen.getByRole("button", { name })));

it("moves a session as before where nothing may be charged", async () => {
  await move();
  expect(hub.switchAccount).toHaveBeenCalledExactlyOnceWith("s1", "a-p");
  expect(hub.switchAccountAnyway).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("asks with the hub's warning first where it may, and moves it on the yes alone", async () => {
  hub.switchAccount.mockRejectedValue(new HubError(409, WARNING, "at_limit"));
  await move();
  expect(screen.getByRole("dialog").textContent).toContain(WARNING);
  await press("Cancel");
  expect(hub.switchAccountAnyway).not.toHaveBeenCalled();
  cleanup();
  await move();
  await press(GO_AHEAD);
  expect(hub.switchAccountAnyway).toHaveBeenCalledExactlyOnceWith("s1", "a-p");
  expect(useDesk.getState().error).toBeNull();
});

it("says any other refusal of the hub's whole, with no warning", async () => {
  hub.switchAccount.mockRejectedValue(new HubError(409, WARNING));
  await move();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(useDesk.getState().error?.plain).toBe(WARNING);
});
