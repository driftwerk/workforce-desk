import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("../restore/boot", () => ({ deskState: { get: () => undefined, set: () => undefined, remove: () => undefined, watch: () => () => undefined } }));

const { useChat } = await import("../chat/store");
const { useDesk } = await import("../hub/store");
const { openDmThread } = await import("../rooms/openThread");
const { useThreads } = await import("../threads/store");
const { useDashboards } = await import("../dashboards/store");
const { useLibrary } = await import("../library/store");
const { NEEDS_FEATURE } = await import("../needs/api");
const { FEATURES } = await import("../chat/types");
const { useMainKey, useMainName } = await import("./mainName");
type Dashboard = import("../dashboards/api").Dashboard;

const named = (id: string, name: string) => ({ id, name }) as Dashboard;

describe("useMainKey", () => {
  it("keys an app and a dashboard, switching between them", () => {
    useLibrary.setState({ app: { hubId: "dw", id: "a1" } });
    useDashboards.setState({ dashboards: [named("d0", "Overview"), named("d1", "Money")], open: "d1" });
    useDesk.setState({ view: "apps" });
    const { result } = renderHook(() => useMainKey());
    expect(result.current).toBe("app:dw/a1");
    act(() => useDesk.setState({ view: "dashboard" }));
    expect(result.current).toBe("dashboard:d1");
    act(() => useDesk.setState({ view: "apps" }));
    expect(result.current).toBe("app:dw/a1");
  });

  it("keys and names the Overview while no dashboard is picked, as Desk starts", () => {
    useDashboards.setState({ dashboards: [named("d1", "Money"), named("d0", "Overview")], open: null });
    useDesk.setState({ view: "dashboard" });
    expect(renderHook(() => useMainKey()).result.current).toBe("dashboard:d0");
    expect(renderHook(() => useMainName()).result.current).toBe("Overview");
  });

  it("names Needs you where Desk starts on a computer without a hub of its own", () => {
    useDashboards.setState({ dashboards: [], open: null });
    useChat.setState({ hubs: [{ id: "w", url: "https://w", label: "Work", local: false, revision: "t" }], hubFeatures: { w: new Set([NEEDS_FEATURE]) } });
    useDesk.setState({ view: "dashboard" });
    expect(renderHook(() => useMainName()).result.current).toBe("Needs you");
    act(() => useChat.setState({ hubFeatures: {} }));
    expect(renderHook(() => useMainName()).result.current).toBe("Dashboards");
  });
});

describe("useMainName", () => {
  it("names the Agent whose thread opens, for the way back from it", () => {
    const agent = (id: string, name: string) => ({ hubId: "w", id, name, model: null, provider: null, isDefault: id === "desk" });
    useChat.setState({ roster: [agent("desk", "Desk"), agent("kestrel", "Kestrel")], activeAgent: "w/desk", hubFeatures: { w: new Set([FEATURES.dmThreads]) } });
    useDesk.setState({ view: "rooms", activeRoom: null });
    const { result } = renderHook(() => useMainName());
    expect(result.current).toBe("Desk");
    act(() => openDmThread("w/kestrel", "m1"));
    expect(useThreads.getState().selected).toMatchObject({ agent: "kestrel", parent: "m1" });
    expect(result.current).toBe("Kestrel");
  });
});
