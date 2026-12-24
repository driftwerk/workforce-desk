import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("../restore/boot", () => ({ deskState: { get: () => undefined, set: () => undefined, remove: () => undefined } }));

const { useDesk } = await import("../hub/store");
const { useDashboards } = await import("../dashboards/store");
const { useLibrary } = await import("../library/store");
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
});
