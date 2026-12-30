import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChat } from "../chat/store";
import type { UsageCheck, UsageChecks } from "../hub/types";
import { useCost } from "../cost/ask";
import { CostDialog, GO_AHEAD } from "../cost/CostDialog";
import { CheckNow, SHOWN_MS } from "./CheckNow";
import { SETTLE_MS, useFloor } from "./store";
import { fakeFetch, fakeHub, hub, type FakeHub } from "./testing";


const check = (name: string, over: Partial<UsageCheck> = {}): UsageCheck => ({
  kind: "claude",
  name,
  state: "room",
  said: `${name} has room: 5-hour 12%, weekly 40%`,
  windows: [{ usedPercent: 40, resetsAt: null, minutes: 10_080 }],
  until: null,
  ...over,
});

const WORK = check("Work");
const PERSONAL = check("Personal", { state: "full", said: "Personal is full until 18:00", until: "2026-10-29T18:00:00Z" });
const CODEX = check("This Mac’s Codex", { kind: "chatgpt", state: "unread", said: "Desk couldn’t read This Mac’s Codex sign-in just now" });

let hubs: Record<string, FakeHub>;
let fetch: ReturnType<typeof fakeFetch>;

/** A hub answering `checks`, those of the kind asked of alone. */
const answering = (...checks: UsageCheck[]) =>
  vi.fn(async (kind: string | null): Promise<UsageChecks> => ({ checks: checks.filter((c) => !kind || c.kind === kind) }));

const setUp = (fakes: Record<string, Partial<FakeHub>>) => {
  hubs = Object.fromEntries(Object.entries(fakes).map(([id, over]) => [id, fakeHub(over)]));
  fetch = fakeFetch(hubs);
  vi.stubGlobal("fetch", fetch);
  useChat.setState({ hubs: Object.keys(fakes).map((id) => hub(id)) });
};

const routes = () => fetch.mock.calls.map(([url, init]) => `${init?.method ?? "GET"} ${new URL(url).hostname.replace(/\.test$/, "")} ${new URL(url).pathname}`);

const press = async () => {
  fireEvent.click(screen.getByRole("button", { name: "Check now" }));
  await act(async () => {});
};

const lines = () =>
  within(screen.getByRole("status", { name: "What the check found" }))
    .queryAllByRole("listitem")
    .map((li) => [li.textContent, li.className]);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  useFloor.setState({ hubs: {}, deciding: {}, problems: {}, answered: {}, heard: {} });
});
afterEach(async () => {
  await act(() => vi.runOnlyPendingTimersAsync());
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Check now", () => {
  it("says it is checking while the hub reads every login, then what each came to, marked by how it stands", async () => {
    let answer!: (c: UsageChecks) => void;
    setUp({ local: { check: vi.fn(() => new Promise<UsageChecks>((r) => (answer = r))) } });
    render(<CheckNow hubIds={["local"]} />);
    await press();
    expect(routes()).toEqual(["POST local /api/desk/usage/check"]);
    const busy = screen.getByRole("button", { name: "Checking…" });
    expect((busy as HTMLButtonElement).disabled).toBe(true);
    expect(lines()).toEqual([]);
    await act(async () => answer({ checks: [WORK, PERSONAL, CODEX] }));
    expect(lines()).toEqual([
      [WORK.said, "small state-done"],
      [PERSONAL.said, "small state-blocked"],
      [CODEX.said, "small muted"],
    ]);
    expect((screen.getByRole("button", { name: "Check now" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("reads the usage shown again once it has checked", async () => {
    setUp({ local: { check: answering(WORK) } });
    render(<CheckNow hubIds={["local"]} />);
    await press();
    await act(() => vi.advanceTimersByTimeAsync(SETTLE_MS + 1));
    expect(routes()).toContain("GET local /api/desk/usage");
  });

  it("shows what it found for a minute, the minute counted again by another check", async () => {
    setUp({ local: { check: answering(WORK) } });
    render(<CheckNow hubIds={["local"]} />);
    await press();
    await act(() => vi.advanceTimersByTimeAsync(SHOWN_MS - 1_000));
    await press();
    await act(() => vi.advanceTimersByTimeAsync(SHOWN_MS - 1_000));
    expect(lines()).toHaveLength(1);
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(lines()).toEqual([]);
  });

  it("asks its hubs to read the plans of its kind alone", async () => {
    setUp({ local: { check: answering(WORK, CODEX) } });
    render(<CheckNow hubIds={["local"]} kind="claude" />);
    await press();
    expect(hubs.local!.check).toHaveBeenCalledWith("claude");
    expect(lines().map(([text]) => text)).toEqual([WORK.said]);
  });

  it("says plainly why it couldn't check", async () => {
    setUp({ local: { check: vi.fn(async () => Promise.reject(new Error("panicked at src/desk/usage.rs:88"))) } });
    render(<CheckNow hubIds={["local"]} />);
    await press();
    expect(lines()).toEqual([["Desk couldn’t check the plans just now: Something broke while Desk was doing that.", "small state-blocked"]]);
    expect(screen.getByRole("button", { name: "Check now" })).toBeTruthy();
    hubs.local!.down = true;
    await press();
    expect(lines().map(([text]) => text)).toEqual(["Desk couldn’t check the plans just now: Desk can’t reach your agents right now."]);
  });

  it("says when its hub is too old to check, and when there is nothing to check", async () => {
    setUp({ local: { check: null }, b: { check: answering() } });
    const { rerender } = render(<CheckNow hubIds={["local"]} />);
    await press();
    expect(lines().map(([text]) => text)).toEqual(["This hub can’t check its plans yet: it needs an update."]);
    rerender(<CheckNow hubIds={["b"]} />);
    await press();
    expect(lines().map(([text]) => text)).toEqual(["There are no plans to check."]);
  });

  it("checks every hub given, naming one that failed and leaving out one too old to check", async () => {
    setUp({ local: { check: answering(WORK) }, b: { check: vi.fn(async () => Promise.reject(new Error("No answer."))) }, c: { check: null } });
    render(<CheckNow hubIds={["local", "b", "c"]} />);
    await press();
    expect(routes().filter((r) => r.startsWith("POST"))).toEqual(["POST local /api/desk/usage/check", "POST b /api/desk/usage/check", "POST c /api/desk/usage/check"]);
    const said = lines().map(([text]) => text);
    expect(said).toHaveLength(2);
    expect(said[0]).toBe(WORK.said);
    expect(said[1]).toMatch(/^Desk couldn’t check the plans on Hub b just now: /);
  });

  it("says the hubs need an update when none of them could check", async () => {
    setUp({ local: { check: null }, b: { check: null } });
    render(<CheckNow hubIds={["local", "b"]} />);
    await press();
    expect(lines().map(([text]) => text)).toEqual(["These hubs can’t check their plans yet: they need an update."]);
  });

  it("drops what a hub paired again meanwhile answered", async () => {
    let answer!: (c: UsageChecks) => void;
    setUp({ local: { check: vi.fn(() => new Promise<UsageChecks>((r) => (answer = r))) } });
    render(<CheckNow hubIds={["local"]} />);
    await press();
    useChat.setState({ hubs: [hub("local", { revision: "t-again" })] });
    await act(async () => answer({ checks: [WORK] }));
    expect(lines()).toEqual([]);
    expect(screen.getByRole("button", { name: "Check now" })).toBeTruthy();
  });

  it("isn't offered without a hub to check", () => {
    setUp({});
    render(<CheckNow hubIds={[]} />);
    expect(screen.queryByRole("button", { name: "Check now" })).toBeNull();
  });
});

describe("a full login, checked all the same", () => {
  const FULL = { ...PERSONAL, askAnyway: { account: null } };
  const EMPTY = check("Personal", { said: "Personal has room: 5-hour 3%, weekly 9%" });
  const click = async (name: string) => {
    fireEvent.click(screen.getByRole("button", { name }));
    await act(() => vi.advanceTimersByTimeAsync(0));
  };
  const show = async (over: Partial<FakeHub>) => {
    useCost.setState({ asks: [] });
    setUp({ local: over });
    render(
      <>
        <CheckNow hubIds={["local"]} />
        <CostDialog />
      </>,
    );
    await press();
  };
  const texts = () => lines().map(([text]) => text);

  it("is offered only for an entry that says it can be", async () => {
    await show({ check: answering(WORK, PERSONAL, FULL) });
    expect(screen.getAllByRole("button", { name: "Check anyway…" })).toHaveLength(1);
  });

  it("is asked about first, and its answer takes the entry's place", async () => {
    const checkAnyway = vi.fn(async (_body: unknown) => EMPTY);
    await show({ check: answering(WORK, FULL), checkAnyway });
    await click("Check anyway…");
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain(FULL.said);
    expect(dialog.textContent).toContain("Checking it now may be charged as extra usage.");
    await click("Cancel");
    expect(checkAnyway).not.toHaveBeenCalled();
    expect(routes()).not.toContain("POST local /api/desk/accounts/check");
    await click("Check anyway…");
    await click(GO_AHEAD);
    expect(checkAnyway).toHaveBeenCalledExactlyOnceWith({ account: null, mayCost: true });
    expect(texts()).toEqual([WORK.said, EMPTY.said]);
  });

  it("keeps what was found while its dialog is open, and for a minute after", async () => {
    await show({ check: answering(FULL) });
    await click("Check anyway…");
    await act(() => vi.advanceTimersByTimeAsync(3 * SHOWN_MS));
    expect(lines()).toHaveLength(1);
    await click("Cancel");
    await act(() => vi.advanceTimersByTimeAsync(SHOWN_MS - 1_000));
    expect(lines()).toHaveLength(1);
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(lines()).toEqual([]);
  });

  it("sends nothing to a hub paired again while its dialog was open, and says so", async () => {
    const checkAnyway = vi.fn(async (_body: unknown) => EMPTY);
    await show({ check: answering(FULL), checkAnyway });
    await click("Check anyway…");
    act(() => useChat.setState({ hubs: [hub("local", { revision: "t-again" })] }));
    await click(GO_AHEAD);
    expect(checkAnyway).not.toHaveBeenCalled();
    expect(routes()).not.toContain("POST local /api/desk/accounts/check");
    expect(screen.getByRole("dialog").textContent).toContain("The connection was set up again since that check. Nothing was sent. Press Check now first.");
  });

  it("shows why the hub refused, and leaves the entry as it was", async () => {
    const checkAnyway = vi.fn((_body: unknown) => Promise.reject<UsageCheck>(new Error("Its sign-in changed just now.")));
    await show({ check: answering(FULL), checkAnyway });
    await click("Check anyway…");
    await click(GO_AHEAD);
    expect(screen.getByRole("dialog").textContent).toContain("Its sign-in changed just now.");
    expect(checkAnyway).toHaveBeenCalledTimes(1);
    await click("Cancel");
    expect(texts()[0]).toContain(FULL.said);
  });
});
