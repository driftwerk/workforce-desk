import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useEdited } from "./useEdited";

describe("what a field edits", () => {
  it("keeps an edit while its value stays, and shows a new value when it comes", () => {
    const { result, rerender } = renderHook(({ value }) => useEdited(String(value), value), { initialProps: { value: 180 } });
    act(() => result.current[1]("30"));
    rerender({ value: 180 });
    expect(result.current[0]).toBe("30");
    rerender({ value: 90 });
    expect(result.current[0]).toBe("90");
  });

  it("follows its key, not the value's identity", () => {
    const { result, rerender } = renderHook(({ q }) => useEdited(q, `${q.from}|${q.until}`), { initialProps: { q: { from: "22:00", until: "07:00" } } });
    act(() => result.current[1]({ from: "23:00", until: "07:00" }));
    rerender({ q: { from: "22:00", until: "07:00" } });
    expect(result.current[0].from).toBe("23:00");
    rerender({ q: { from: "21:00", until: "07:00" } });
    expect(result.current[0].from).toBe("21:00");
  });
});
