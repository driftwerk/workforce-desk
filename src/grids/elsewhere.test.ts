import { beforeEach, describe, expect, it, vi } from "vitest";

const emitTo = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@tauri-apps/api/event", () => ({ emitTo }));
vi.mock("../platform", async (real) => ({ ...(await real<object>()), inApp: true }));

const { useDashboards } = await import("../dashboards/store");
const { useDesk } = await import("../hub/store");
const { resetNeeds, useNeedsYou } = await import("../needs/store");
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

describe("an item of Needs you, from a pane", () => {
  const need = { kind: "need", hubId: "home", id: "n1" } as const;

  it("is sent to the main window from a grid's own window, which has no Needs you", () => {
    resetNeeds();
    useDesk.setState({ detached: true });
    openInMain(need);
    expect(emitTo).toHaveBeenCalledWith("main", ELSEWHERE_EVENT, need);
    expect(useNeedsYou.getState().picked).toBeNull();
    expect(useDesk.getState().view).toBe("rooms");
  });

  it("opens in the main window, as what it hears", () => {
    openHere(need);
    expect(useNeedsYou.getState().picked).toEqual({ hubId: "home", id: "n1" });
    expect(useDesk.getState().view).toBe("needs");
  });
});
