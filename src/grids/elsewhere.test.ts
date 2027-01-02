import { beforeEach, describe, expect, it, vi } from "vitest";

const emitTo = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => undefined));
vi.mock("@tauri-apps/api/event", () => ({ emitTo }));
vi.mock("../platform", async (real) => ({ ...(await real<object>()), inApp: true }));

const { useDashboards } = await import("../dashboards/store");
const { useDesk } = await import("../hub/store");
const { resetNeeds, useNeedsYou } = await import("../needs/store");
const { openLink } = await import("../shell/links");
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

describe("a ticket or a session an agent mentions", () => {
  const id = "5b0e6a4c-0000-4000-8000-000000000001";

  it("opens in the main window from a grid's own window, which shows neither", () => {
    useDesk.setState({ detached: true, openId: null, sessions: { [id]: { id } as never } });
    openLink(`desk://ticket/${id}`);
    openLink(`desk://session/${id}`);
    expect(emitTo.mock.calls).toEqual([
      ["main", ELSEWHERE_EVENT, { kind: "ticket", id }],
      ["main", ELSEWHERE_EVENT, { kind: "session", key: id }],
    ]);
    expect(useDesk.getState().openId).toBeNull();
  });

  it("opens beside the view in the main window, as what it hears", () => {
    useDesk.setState({ openId: null, sessions: { [id]: { id } as never } });
    openHere({ kind: "session", key: id });
    expect(useDesk.getState().openId).toBe(id);
  });
});
