import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { ErrorBoundary } from "./ErrorBoundary";

let logged: MockInstance<typeof console.error>;

beforeEach(() => {
  logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Throws from an effect, as the unread badge's did. */
function Breaks({ when }: { when: { now: boolean } }) {
  useEffect(() => {
    if (when.now) throw new Error("The object is in an invalid state.");
  });
  return <p>Fine</p>;
}

const saidInLog = (name: string) => logged.mock.calls.some((c) => String(c[0]).includes(`${name} hit an error`));

describe("ErrorBoundary", () => {
  it("around the window, says Desk hit an error, with a reload, instead of an empty window", () => {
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
    expect(saidInLog("window")).toBe(true);
    const reloadButton = screen.getByRole("button", { name: "Reload" });
    expect(document.activeElement).toBe(reloadButton);
    fireEvent.click(reloadButton);
    expect(reload).toHaveBeenCalled();
    when.now = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(screen.getByText("Fine")).toBeTruthy();
  });

  it("around a panel, names the panel, says it in the log and offers no reload", () => {
    render(
      <ErrorBoundary name="search">
        <Breaks when={{ now: true }} />
      </ErrorBoundary>,
    );
    expect(screen.getByRole("alert").textContent).toContain("The search panel hit an error");
    expect(screen.queryByRole("button", { name: "Reload" })).toBeNull();
    expect(saidInLog("search")).toBe(true);
  });

  it("shows its fallback instead, when given one", () => {
    render(
      <ErrorBoundary name="ready" fallback={<p>Shown anyway</p>}>
        <Breaks when={{ now: true }} />
      </ErrorBoundary>,
    );
    expect(screen.getByText("Shown anyway")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
