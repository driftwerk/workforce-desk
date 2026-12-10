import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { getVersion } from "@tauri-apps/api/app";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeskVersion, HUB_REVISION, shortVersion } from "./DeskVersion";
import shippedHub from "../../hub.ref?raw";
import { useUi } from "./ui";

vi.mock("@tauri-apps/api/app", () => ({
  getVersion: vi.fn(async () => "0.2.93"),
}));

afterEach(cleanup);
beforeEach(() => {
  vi.mocked(getVersion).mockResolvedValue("0.2.93");
  useUi.setState({ settings: null });
});

describe("the version beside the wordmark", () => {
  it("shows a stable version as it is and a nightly as its stable plus nightly", () => {
    expect(shortVersion("0.2.93")).toBe("0.2.93");
    expect(shortVersion("v0.2.93")).toBe("0.2.93");
    expect(shortVersion("0.2.94-nightly.20261210.42")).toBe("0.2.94 nightly");
  });

  it("shows the running Desk, with the full version and the hub it ships on hover", async () => {
    vi.mocked(getVersion).mockResolvedValue("0.2.94-nightly.20261210.42");
    render(<DeskVersion />);
    const button = await screen.findByRole("button", {
      name: "0.2.94 nightly",
    });
    expect(HUB_REVISION).toMatch(/^[0-9a-f]{7}$/);
    expect(shippedHub.trim().startsWith(HUB_REVISION)).toBe(true);
    expect(button.title).toBe(
      `Desk 0.2.94-nightly.20261210.42 · hub ${HUB_REVISION}. Open Settings → Help`,
    );
  });

  it("opens Settings → Help when clicked, without starting a window drag", async () => {
    const drag = vi.fn();
    render(
      <div onMouseDown={drag}>
        <DeskVersion />
      </div>,
    );
    const button = await screen.findByRole("button", { name: "0.2.93" });
    fireEvent.mouseDown(button);
    expect(drag).not.toHaveBeenCalled();
    fireEvent.click(button);
    expect(useUi.getState().settings).toBe("help");
  });

  it("shows nothing until the version is read, or if it can't be", async () => {
    vi.mocked(getVersion).mockRejectedValue(new Error("no"));
    const { container } = render(<DeskVersion />);
    await Promise.resolve();
    expect(container.innerHTML).toBe("");
  });
});
