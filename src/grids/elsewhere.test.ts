import { beforeEach, describe, expect, it, vi } from "vitest";

const emitTo = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@tauri-apps/api/event", () => ({ emitTo }));
vi.mock("../platform", async (real) => ({ ...(await real<object>()), inApp: true }));
vi.mock("@tauri-apps/plugin-notification", () => ({}));

const { useDashboards } = await import("../dashboards/store");
const { useDesk } = await import("../hub/store");
const { ELSEWHERE_EVENT, openHere, openInMain } = await import("./elsewhere");

beforeEach(() => {
  emitTo.mockClear();
  useDashboards.setState({ open: "d1", editing: true, said: "kept" });
  useDesk.setState({ view: "rooms", detached: false });
});

describe("the Overview, from a pane", () => {
  it("is sent to the main window from a grid's own window", () => {
    useDesk.setState({ detached: true });
    openInMain({ kind: "overview" });
    expect(emitTo).toHaveBeenCalledWith("main", ELSEWHERE_EVENT, { kind: "overview" });
    expect(useDesk.getState().view).toBe("rooms");
  });

  it("opens in the main window, as what it hears", () => {
    openHere({ kind: "overview" });
    expect(useDesk.getState().view).toBe("dashboard");
    expect(useDashboards.getState()).toMatchObject({ open: null, editing: false, said: null });
  });
});
