import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HubError } from "../hub/client";
import { askCost, orAsk, orAskToStart, useCost } from "./ask";
import { CostDialog, GO_AHEAD, MAY_BE_CHARGED } from "./CostDialog";

const LONG = `Work is at its limit until 18:00, and its extra usage is on. ${"What is sent there may be charged as extra usage. ".repeat(6)}`.trim();
const atLimit = (said = LONG) => new HubError(409, said, "at_limit");

beforeEach(() => useCost.setState({ asks: [] }));
afterEach(cleanup);

const dialog = () => screen.getByRole("dialog");
const press = (name: string) => act(async () => void fireEvent.click(within(dialog()).getByRole("button", { name })));

/** `orAsk` under way, with what it came to. */
const start = async (first: () => Promise<string>, anyway: () => Promise<string>) => {
  render(<CostDialog />);
  const came: { is?: unknown; failed?: unknown } = {};
  await act(async () => {
    void orAsk(first, anyway).then(
      (is) => (came.is = is),
      (e: unknown) => (came.failed = e),
    );
  });
  return came;
};

describe("what may be charged", () => {
  it("is asked with the hub's own words, whole, Cancel having the focus, and sent once on the yes", async () => {
    const anyway = vi.fn(async () => "moved");
    const came = await start(() => Promise.reject(atLimit()), anyway);
    expect(LONG.length).toBeGreaterThan(200);
    expect(within(dialog()).getByRole("heading").textContent).toBe(MAY_BE_CHARGED);
    expect(within(dialog()).getByText(LONG)).toBeTruthy();
    expect(document.activeElement?.textContent).toBe("Cancel");
    expect(anyway).not.toHaveBeenCalled();
    await press(GO_AHEAD);
    expect(anyway).toHaveBeenCalledTimes(1);
    expect(came.is).toEqual({ done: "moved", closed: false });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it.each(["Cancel", "Escape", "Close"])("sends nothing on %s", async (how) => {
    const anyway = vi.fn(async () => "moved");
    const came = await start(() => Promise.reject(atLimit()), anyway);
    if (how === "Escape") await act(async () => void fireEvent.keyDown(document.activeElement!, { key: "Escape" }));
    else await press(how);
    expect(anyway).not.toHaveBeenCalled();
    expect(came.is).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("isn't asked about where the hub went ahead, or refused for anything else", async () => {
    const anyway = vi.fn(async () => "moved");
    expect((await start(async () => "moved", anyway)).is).toEqual({ done: "moved", closed: false });
    cleanup();
    for (const e of [new HubError(409, "It is in a turn."), new HubError(409, "Taken.", "worktree_taken"), new HubError(403, "Not yours.")]) {
      expect((await start(() => Promise.reject(e), anyway)).failed).toBe(e);
      expect(screen.queryByRole("dialog")).toBeNull();
      cleanup();
    }
    expect(anyway).not.toHaveBeenCalled();
  });

  it("shows a new refusal after the yes, and sends nothing again by itself", async () => {
    const again = "Work is at its limit, and Desk can't read whether its extra usage is on. ".repeat(4).trim();
    const anyway = vi.fn(() => Promise.reject<string>(atLimit(again)));
    await start(() => Promise.reject(atLimit()), anyway);
    within(dialog()).getByRole("button", { name: GO_AHEAD }).focus();
    await press(GO_AHEAD);
    expect(dialog().textContent).toContain(again);
    expect(anyway).toHaveBeenCalledTimes(1);
    expect(document.activeElement?.textContent).toBe("Cancel");
  });

  it("takes the second click of a double click for no yes to a refusal that came between", async () => {
    const anyway = vi.fn(() => Promise.reject<string>(atLimit("Another warning.")));
    await start(() => Promise.reject(atLimit()), anyway);
    await press(GO_AHEAD);
    const accept = within(dialog()).getByRole("button", { name: GO_AHEAD }) as HTMLButtonElement;
    expect(accept.disabled).toBe(false);
    await act(async () => void fireEvent.click(accept, { detail: 2 }));
    expect(anyway).toHaveBeenCalledTimes(1);
    await act(async () => void fireEvent.click(accept, { detail: 1 }));
    expect(anyway).toHaveBeenCalledTimes(2);
  });

  it("takes nothing back when closed while it runs: what came of it is still told", async () => {
    let answer!: (s: string) => void;
    const came = await start(
      () => Promise.reject(atLimit()),
      () => new Promise((r) => (answer = r)),
    );
    await press(GO_AHEAD);
    expect((within(dialog()).getByRole("button", { name: `${GO_AHEAD}…` }) as HTMLButtonElement).disabled).toBe(true);
    await press("Cancel");
    expect(came).toEqual({});
    await act(async () => answer("moved"));
    expect(came.is).toEqual({ done: "moved", closed: true });
  });

  it("asks one at a time, each for itself", async () => {
    render(<CostDialog />);
    const [one, two] = [vi.fn(async () => 1), vi.fn(async () => 2)];
    await act(async () => {
      void askCost(["The first."], one);
      void askCost(["The second."], two);
    });
    expect(dialog().textContent).toContain("The first.");
    await press(GO_AHEAD);
    expect([one.mock.calls.length, two.mock.calls.length]).toEqual([1, 0]);
    expect(dialog().textContent).toContain("The second.");
    await press("Cancel");
    expect(two).not.toHaveBeenCalled();
  });
});

describe("a start that may be charged", () => {
  const begin = async (anyway: () => Promise<string>) => {
    render(<CostDialog />);
    const came: { is?: unknown; failed?: unknown } = {};
    await act(async () => {
      void orAskToStart(() => Promise.reject<string>(atLimit()), anyway).then(
        (is) => (came.is = is),
        (e: unknown) => (came.failed = e),
      );
    });
    return came;
  };

  it("is done on the yes, and comes to nothing without one", async () => {
    const anyway = vi.fn(async () => "started");
    const yes = await begin(anyway);
    await press(GO_AHEAD);
    expect(yes.is).toEqual({ done: "started" });
    cleanup();
    const no = await begin(anyway);
    await press("Cancel");
    expect(no.is).toBeNull();
    expect(anyway).toHaveBeenCalledTimes(1);
  });

  it.each([new HubError(403, "Only the person can agree to that."), atLimit("Another warning.")])("keeps a refusal of the yes in the dialog", async (refused) => {
    const came = await begin(() => Promise.reject(refused));
    await press(GO_AHEAD);
    expect(dialog().textContent).toContain(refused.message);
    expect(came).toEqual({});
  });

  it.each([new HubError(504, "timed out"), new TypeError("gone"), new HubError(400, "/w is not a folder"), new HubError(409, "It isn't held any more.")])("closes on any other failure, so its button can't start a second", async (e) => {
    const anyway = vi.fn(() => Promise.reject<string>(e));
    const came = await begin(anyway);
    await press(GO_AHEAD);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(came.failed).toBe(e);
    expect(anyway).toHaveBeenCalledTimes(1);
  });
});
