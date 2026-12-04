import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ErrorBoundary } from "./ErrorBoundary";

afterEach(cleanup);

/** Throws from an effect, as the unread badge's did. */
function Breaks({ when }: { when: { now: boolean } }) {
  useEffect(() => {
    if (when.now) throw new Error("The object is in an invalid state.");
  });
  return <p>Fine</p>;
}

describe("ErrorBoundary", () => {
  it("around the window, says Desk hit an error, with a reload, instead of an empty window", () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const reload = vi.fn();
    vi.stubGlobal("location", { ...window.location, reload });
    const when = { now: true };
    render(
      <ErrorBoundary name="window" whole>
        <Breaks when={when} />
      </ErrorBoundary>,
    );
    expect(screen.getByRole("alert").textContent).toContain("Desk hit an error");
    expect(screen.getByText("The object is in an invalid state.")).toBeTruthy();
    // It's said in the log too, where a blank window used to leave only React's warning.
    expect(quiet.mock.calls.some((c) => String(c[0]).includes("window hit an error"))).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    expect(reload).toHaveBeenCalled();
    when.now = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(screen.getByText("Fine")).toBeTruthy();
    vi.unstubAllGlobals();
    quiet.mockRestore();
  });

  it("around a panel, names the panel and offers no reload", () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    render(
      <ErrorBoundary name="search">
        <Breaks when={{ now: true }} />
      </ErrorBoundary>,
    );
    expect(screen.getByRole("alert").textContent).toContain("The search panel hit an error");
    expect(screen.queryByRole("button", { name: "Reload" })).toBeNull();
    quiet.mockRestore();
  });
});
