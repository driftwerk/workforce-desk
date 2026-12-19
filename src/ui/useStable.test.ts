import { renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { useStable } from "./useStable";

it("stays one function across renders, calling the latest render's", () => {
  const { result, rerender } = renderHook(({ name }) => useStable((greeting: string) => `${greeting}, ${name}`), { initialProps: { name: "Allan" } });
  const first = result.current;
  rerender({ name: "Bernard" });
  expect(result.current).toBe(first);
  expect(first("Hello")).toBe("Hello, Bernard");
});
