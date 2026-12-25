import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../restore/boot", () => ({ deskState: { get: () => undefined, set: () => undefined, remove: () => undefined } }));

const { useDesk } = await import("../hub/store");
const { RestoreBanner } = await import("./RestoreBanner");

const was = (id: string, name: string) => ({ id, name, cwd: `/work/${name}`, goal: `Finish ${name}` }) as never;
const restore = vi.fn(async () => {});
const dismissRestore = vi.fn(async () => {});

beforeEach(() => {
  restore.mockClear();
  dismissRestore.mockClear();
  useDesk.setState({ view: "rooms", restore: [was("s1", "acme-web"), was("s2", "billing")], hub: { restore, dismissRestore } as never });
});
afterEach(cleanup);

describe("sessions open when the computer stopped", () => {
  it("offers them back whatever the main area shows: all, some, or not now", () => {
    render(<RestoreBanner />);
    const banner = within(screen.getByRole("region", { name: "Restore sessions" }));
    expect(banner.getByText("2 sessions were open when your computer stopped")).toBeTruthy();
    fireEvent.click(banner.getByRole("button", { name: "Choose…" }));
    fireEvent.click(banner.getByRole("checkbox", { name: /billing/ }));
    fireEvent.click(banner.getByRole("button", { name: "Restore 1" }));
    expect(restore).toHaveBeenLastCalledWith(["s2"]);
    fireEvent.click(banner.getByRole("button", { name: "Restore all" }));
    expect(restore).toHaveBeenLastCalledWith(["s1", "s2"]);
    fireEvent.click(banner.getByRole("button", { name: "Not now" }));
    expect(dismissRestore).toHaveBeenCalled();
  });

  it("goes once nothing is left to restore", () => {
    render(<RestoreBanner />);
    act(() => useDesk.setState({ restore: [] }));
    expect(screen.queryByRole("region", { name: "Restore sessions" })).toBeNull();
  });
});
