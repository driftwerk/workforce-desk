import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CHIP_MS } from "./heard";
import { HeardChip } from "./HeardChip";
import { useVoiceStore } from "./store";

beforeEach(() => {
  vi.useFakeTimers();
  useVoiceStore.setState({ heard: null });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("shows who was heard for two seconds, in the person's tone or muted", () => {
  render(<HeardChip />);
  expect(screen.queryByText("Heard you")).toBeNull();
  act(() => useVoiceStore.setState({ heard: { who: "you" } }));
  expect(screen.getAllByText("Heard you")[0]!.className).toContain("voice-chip-you");
  act(() => {
    vi.advanceTimersByTime(CHIP_MS - 1);
  });
  expect(screen.getAllByText("Heard you").length).toBeGreaterThan(0);
  act(() => {
    vi.advanceTimersByTime(1);
  });
  expect(screen.queryByText("Heard you")).toBeNull();
  act(() => useVoiceStore.setState({ heard: { who: "someone" } }));
  expect(screen.getAllByText("Ignored someone")[0]!.className).toContain("voice-chip-someone");
});

it("tells screen readers through a polite live region that is always there", () => {
  render(<HeardChip />);
  const region = screen.getByRole("status");
  expect(region.getAttribute("aria-live")).toBe("polite");
  expect(region.textContent).toBe("");
  act(() => useVoiceStore.setState({ heard: { who: "you" } }));
  expect(screen.getByRole("status").textContent).toBe("Heard you");
  act(() => {
    vi.advanceTimersByTime(CHIP_MS);
  });
  expect(screen.getByRole("status").textContent).toBe("");
});
