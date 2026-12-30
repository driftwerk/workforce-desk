import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HubError, type DeskHub } from "../hub/client";
import { useDesk } from "../hub/store";
import type { ChargeView, Session } from "../hub/types";
import { useOverview } from "../overview/store";
import { ChargeBadge, DriverBar } from "./ChargeBadge";
import { useCharges } from "./chargeStore";

const charge: ChargeView = {
  session: "s1",
  group: null,
  boss: "sarah",
  bossName: "Sarah",
  how: "handed",
  wheel: "boss",
  wheelSince: null,
  since: "2026-11-03T10:00:00Z",
  releasedAt: null,
};

const asking = (waitsOnYou?: string) => ({ id: "s1", waitsOnYou }) as unknown as Session;

afterEach(() => {
  cleanup();
  useDesk.setState({ hub: null, sessions: {} });
  useCharges.setState({ bySession: {}, released: {} });
  useOverview.setState({ suggestions: {}, suggestionsLoaded: false });
});

describe("ChargeBadge", () => {
  it("says the session waits on you, and why, by the session's own key", () => {
    // A local session with the same id has no reason: the badge reads the
    // session it is given, a machine's here.
    useDesk.setState({ sessions: { s1: asking(), "devbox/s1": asking("Sarah left this to you") } });
    render(<ChargeBadge charge={charge} session="devbox/s1" />);
    const badge = screen.getByText("Waiting on you");
    expect(badge.getAttribute("title")).toMatch(/^Waiting on you: Sarah left this to you\. /);
  });

  it("says the boss has it while nothing waits on you", () => {
    useDesk.setState({ sessions: { s1: asking() } });
    render(<ChargeBadge charge={charge} session="s1" />);
    expect(screen.getByText("Sarah has it")).toBeTruthy();
  });

  it("says you run a session you took back, and what that means, until it ends", () => {
    useDesk.setState({ sessions: { s1: asking() } });
    useCharges.setState({ released: { s1: { ...charge, releasedAt: "2026-11-03T11:00:00Z", releasedBy: "person" } } });
    const { rerender } = render(<ChargeBadge charge={undefined} session="s1" />);
    const badge = screen.getByText("You’re running this");
    expect(badge.className).toContain("charge-mine");
    expect(badge.getAttribute("title")).toBe("You took this back from Sarah. Sarah watches but won’t act on it until you hand it back.");
    rerender(<ChargeBadge charge={undefined} session="s1" short />);
    expect(screen.getByText("You run it")).toBeTruthy();
    useDesk.setState({ sessions: { s1: { ...asking(), state: "closed" } as Session } });
    rerender(<ChargeBadge charge={undefined} session="s1" short />);
    expect(screen.queryByText("You run it")).toBeNull();
  });
});

describe("what the boss suggests beside a session's badge", () => {
  const PLAIN = "Continue web in Claude Code?";
  const WARNED = `${PLAIN} Next is held for Fable. A turn there may be charged as extra usage.`;
  const show = (text: string) => {
    const hub = { acceptSuggestion: vi.fn(async () => ({})), acceptCharged: vi.fn(async (): Promise<unknown> => ({})) };
    const session = asking();
    useDesk.setState({ hub: hub as unknown as DeskHub, sessions: { s1: session } });
    useCharges.setState({ bySession: { s1: { ...charge, wheel: "person" } } });
    useOverview.setState({
      suggestionsLoaded: true,
      suggestions: { g1: { id: "g1", at: "2026-11-03T10:05:00Z", text, action: {}, state: "open", subject: { kind: "session", id: "s1", name: "web" } } },
    });
    render(<DriverBar session={session} />);
    return hub;
  };
  const press = (detail = 1) => act(async () => void fireEvent.click(screen.getByRole("button", { name: "Do it" }), { detail }));

  it("is done as the person, once, where it warns of a charge", async () => {
    const hub = show(WARNED);
    await press(2);
    expect(hub.acceptCharged).not.toHaveBeenCalled();
    await press();
    expect(hub.acceptCharged).toHaveBeenCalledExactlyOnceWith("g1");
    expect(hub.acceptSuggestion).not.toHaveBeenCalled();
  });

  it("says the refusal of a yes whole, and tries no other way", async () => {
    const said = `Only the person whose Desk this is can agree to this. ${"Do it from the session itself, or update Desk. ".repeat(5)}`.trim();
    const hub = show(WARNED);
    hub.acceptCharged.mockRejectedValue(new HubError(409, said));
    await press();
    expect(screen.getByText(said)).toBeTruthy();
    expect(hub.acceptCharged).toHaveBeenCalledTimes(1);
    expect(hub.acceptSuggestion).not.toHaveBeenCalled();
  });

  it("is done as before where it warns of nothing", async () => {
    const hub = show(PLAIN);
    await press();
    expect(hub.acceptSuggestion).toHaveBeenCalledExactlyOnceWith("g1");
    expect(hub.acceptCharged).not.toHaveBeenCalled();
  });
});
