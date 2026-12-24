import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("../restore/boot", () => ({ deskState: { get: () => undefined, set: () => undefined, remove: () => undefined } }));

const { useDesk } = await import("../hub/store");
const { useDashboards } = await import("../dashboards/store");
const { useLibrary } = await import("../library/store");
const { useMainKey } = await import("./mainName");

describe("useMainKey", () => {
  it("keys an app and a dashboard, switching between them", () => {
    useLibrary.setState({ app: { hubId: "dw", id: "a1" } });
    useDashboards.setState({ open: "d1" });
    useDesk.setState({ view: "apps" });
    const { result } = renderHook(() => useMainKey());
    expect(result.current).toBe("app:dw/a1");
    act(() => useDesk.setState({ view: "dashboard" }));
    expect(result.current).toBe("dashboard:d1");
    act(() => useDesk.setState({ view: "apps" }));
    expect(result.current).toBe("app:dw/a1");
  });
});
