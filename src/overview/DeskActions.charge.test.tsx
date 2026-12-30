import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HubError, warnsOfCharge, type DeskHub } from "../hub/client";
import { useDesk } from "../hub/store";
import { DeskActions } from "./DeskActions";
import { useOverview } from "./store";

const PLAIN = "Continue web in Claude Code?";
const WARNED = `${PLAIN} Next is held for Fable. A turn there may be charged as extra usage.`;

let hub: Record<"suggestions" | "acceptSuggestion" | "acceptCharged" | "dismissSuggestion", ReturnType<typeof vi.fn>>;
beforeEach(() => {
  hub = {
    // Never read: a card goes by what it says itself.
    suggestions: vi.fn(() => new Promise(() => {})),
    acceptSuggestion: vi.fn(async () => ({})),
    acceptCharged: vi.fn(async () => ({})),
    dismissSuggestion: vi.fn(async () => ({})),
  };
  useDesk.setState({ hub: hub as unknown as DeskHub, sessions: {} });
  useOverview.setState({ suggestions: {}, suggestionsLoaded: false });
});
afterEach(cleanup);

const show = (text: string) => render(<DeskActions extras={{ suggestions: [{ id: "g1", text, state: "open" }] }} />);
const press = (name: string, detail = 1) => act(async () => void fireEvent.click(screen.getByRole("button", { name }), { detail }));

describe("a card that warns of a charge", () => {
  it("is known by the hub's own sentence", () => {
    expect([warnsOfCharge(WARNED), warnsOfCharge(PLAIN)]).toEqual([true, false]);
  });

  it("is accepted as the person, once", async () => {
    show(WARNED);
    await press("Do it", 2);
    expect(hub.acceptCharged).not.toHaveBeenCalled();
    await press("Do it");
    expect(hub.acceptCharged).toHaveBeenCalledExactlyOnceWith("g1");
    expect(hub.acceptSuggestion).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toBe("Done.");
  });

  it("starts nothing when dismissed, which goes as any other's does", async () => {
    show(WARNED);
    await press("Dismiss");
    expect(hub.dismissSuggestion).toHaveBeenCalledExactlyOnceWith("g1");
    expect([hub.acceptCharged.mock.calls, hub.acceptSuggestion.mock.calls]).toEqual([[], []]);
  });

  it("says the hub's refusal whole, and tries no other way", async () => {
    const said = `Only the person whose Desk this is can agree to this. ${"Do it from the session itself, or update Desk. ".repeat(5)}`.trim();
    hub.acceptCharged.mockRejectedValue(new HubError(409, said));
    show(WARNED);
    await press("Do it");
    expect(screen.getByText(said)).toBeTruthy();
    expect(hub.acceptCharged).toHaveBeenCalledTimes(1);
    expect(hub.acceptSuggestion).not.toHaveBeenCalled();
  });
});

it("accepts any other card as before", async () => {
  show(PLAIN);
  await press("Do it");
  expect(hub.acceptSuggestion).toHaveBeenCalledExactlyOnceWith("g1");
  expect(hub.acceptCharged).not.toHaveBeenCalled();
});
