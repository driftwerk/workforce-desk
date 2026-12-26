import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computer, item, need, nobody, request, workspace } from "../dev/data";
import { SharedHub, type Person } from "../dev/hub";
import { StubNative } from "../dev/native";
import { RemoteHub } from "../dev/remote";
import type { Need } from "../../src/hub/types";
import type { Computer } from "./native";

let native: StubNative;
let stop: () => void;

const DAY = 86_400_000;
const FLOOR = "/api/desk/floor";
const LIST = "/api/desk/needs-you";
const ago = (ms: number): string => new Date(Date.now() - ms).toISOString();

const hubOf = (person: Partial<Person>): SharedHub => new SharedHub({ sam: { ...nobody(), ...person } });

const adds = (hub: SharedHub, over: Partial<Computer> = {}, id = "mac"): SharedHub => {
  native.add(computer(id, over), hub.as("sam"));
  return hub;
};

const joins = (over: Partial<RemoteHub> = {}): RemoteHub => {
  const hub = Object.assign(new RemoteHub("works", undefined, () => native.cut("works")), over);
  native.hubs.set("works", hub.as());
  native.setWorkspaces({ hubs: [workspace("works")] });
  return hub;
};

const open = async (): Promise<void> => {
  const [{ App }, { listenToComputers }, { followDesks }, { restoreTheme }, { listenToWorkspaces }] = await Promise.all([
    import("./App"),
    import("./computers"),
    import("./live"),
    import("./theme"),
    import("./workspaces"),
  ]);
  restoreTheme();
  stop = followDesks();
  await Promise.all([listenToComputers(), listenToWorkspaces()]);
  await act(async () => void render(<App />));
  fireEvent.click(within(await screen.findByRole("navigation")).getByRole("button", { name: /Needs you/ }));
};

const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const card = (name: string) => screen.findByRole("region", { name });
const cards = (): string[] => [...document.querySelectorAll(".tabbed .need")].map((c) => c.getAttribute("aria-label")!);
const headings = (): (string | null)[] => [...document.querySelectorAll(".tabbed .heading")].map((h) => h.textContent);
const press = (name: string | RegExp): boolean => fireEvent.click(screen.getByRole("button", { name }));
const page = () => within(document.querySelector<HTMLElement>(".over")!);
const reads = (route: string, place = "mac"): number => native.asked.filter((a) => a.computer === place && a.method === "GET" && a.path.startsWith(route)).length;

const run = (id: string, command: string, over: Partial<Need> = {}): Need =>
  need(id, {
    ask: `Run ${command}?`,
    who: { kind: "session", id, name: id, engine: "claude" },
    request: request(command),
    answer: { kind: "decide", at: { kind: "session", sessionId: id, approvalId: "p" } },
    ...over,
  });

const question = (id: string, over: Partial<Need> = {}): Need => need(id, { kind: "question", ask: `${id}?`, answer: { kind: "reply" }, ...over });

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.stubGlobal("ResizeObserver", class {
    observe(): void {}
    disconnect(): void {}
  });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }));
  native = new StubNative().install();
});
afterEach(() => {
  cleanup();
  stop?.();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Needs you", () => {
  it("groups what came in the last day by kind, across places, and folds the older and the snoozed", async () => {
    adds(
      hubOf({
        needs: [run("push", "git push origin main", { since: ago(60_000) }), question("Which shops", { since: ago(120_000) })],
        items: [
          item("reply", { kind: "followup", title: "Reply to the auditors" }),
          item("late", { title: "**Waiting on you:** merge `#341`?", since: ago(9 * DAY) }),
          item("later", { title: "Rename the service", state: "snoozed", snoozedUntil: ago(-DAY) }),
        ],
      }),
    );
    adds(hubOf({ needs: [need("inbox", { since: ago(30_000), ask: "read the inbox" })] }), { name: "Two" }, "two");
    await open();
    await card("Wants to read the inbox");
    await card("Reply to the auditors");
    expect(headings().slice(0, 3)).toEqual(["Approvals 2", "Questions and decisions 1", "Follow-ups 1"]);
    expect(cards()).toEqual(["Wants to read the inbox", "Approve pushing main to origin", "Which shops?", "Reply to the auditors"]);
    expect(screen.getByText("5 waiting")).toBeDefined();
    expect(screen.getByRole("button", { name: /^Older than a day/ }).getAttribute("aria-expanded")).toBe("false");
    press(/^Older than a day/);
    press(/^Snoozed/);
    expect(cards().slice(4)).toEqual(["Waiting on you: merge #341?", "Rename the service"]);
  });

  it("titles a command by what allowing it does, and shows the command itself with it", async () => {
    adds(hubOf({ needs: [run("merge", "gh pr merge 362 --squash")] }));
    await open();
    const shown = within(await card("Approve merging #362"));
    expect(shown.getByText("gh pr merge 362 --squash").tagName).toBe("CODE");
    expect(shown.getByRole("button", { name: "Allow once" })).toBeDefined();
  });

  it("shows in full what its title says in other words", async () => {
    adds(hubOf({ needs: [need("r", { ask: "run `gh pr merge 12`" })], items: [item("i", { title: "Read [the plan](https://example.com/plan)" })] }));
    await open();
    expect(within(await card("Approve merging #12")).getByText("Wants to run `gh pr merge 12`")).toBeDefined();
    expect(within(await card("Read the plan")).getByText("Read [the plan](https://example.com/plan)")).toBeDefined();
  });

  it("leaves out what the list settled since the floor was read", async () => {
    const at = { kind: "batch" as const, batch: "b", requestIds: ["r"] };
    adds(
      hubOf({
        needs: [need("batch", { ask: "archive 12 emails", answer: { kind: "decide", at } })],
        items: [item("i", { approval: { batch: "b", card: "c", since: "" }, state: "answered", settledAt: ago(-60_000) }), item("k", { title: "Still here" })],
      }),
    );
    await open();
    await card("Still here");
    expect(cards()).toEqual(["Still here"]);
  });

  it("is out of the list while its answer is on its way, and back, saying why, when it isn’t taken", async () => {
    const hub = adds(hubOf({ needs: [need("a", { ask: "read the inbox" }), need("b", { ask: "send an email" })] }));
    const route = "POST /api/desk/needs/decide";
    let release = () => undefined as void;
    hub.holds.set(route, new Promise((done) => (release = done)));
    hub.fails.set(route, { status: 500, body: { error: "It couldn’t be kept." } });
    await open();
    fireEvent.click(within(await card("Wants to read the inbox")).getByRole("button", { name: "Allow once" }));
    expect(cards()).toEqual(["Wants to send an email"]);
    expect(screen.getByText("1 waiting")).toBeDefined();
    await act(async () => release());
    expect(within(await card("Wants to read the inbox")).getByRole("alert")).toBeDefined();
  });

  it("goes by the phone’s clock, whatever the computer’s says", async () => {
    const hub = hubOf({});
    hub.ahead = 2 * 3_600_000;
    hub.people.sam!.needs = [need("old", { ask: "read the inbox", since: ago(DAY + 60_000 - hub.ahead) })];
    adds(hub);
    await open();
    expect(await screen.findByRole("button", { name: /^Older than a day/ })).toBeDefined();
    expect(cards()).toEqual([]);
  });

  it("moves what turns a day old under Older while it’s shown", async () => {
    adds(hubOf({ needs: [need("a", { ask: "read the inbox", since: ago(DAY - 30_000) })] }));
    await open();
    await card("Wants to read the inbox");
    act(() => native.set("mac", { link: "asleep" }));
    await pass(61_000);
    expect(cards()).toEqual([]);
    expect(screen.getByRole("button", { name: /^Older than a day/ })).toBeDefined();
  });

  it("wakes what was snoozed, saying when it would be back", async () => {
    const hub = adds(
      hubOf({
        needs: [need("batch", { ask: "archive 12 emails", answer: { kind: "decide", at: { kind: "batch", batch: "b", requestIds: ["r"] } } })],
        items: [item("i", { approval: { batch: "b", card: "c", since: "" }, state: "snoozed", snoozedUntil: ago(-DAY) })],
      }),
    );
    await open();
    fireEvent.click(await screen.findByRole("button", { name: /^Snoozed/ }));
    const put = within(await card("Wants to archive 12 emails"));
    expect(put.getByText(/^Back /)).toBeDefined();
    expect(put.queryByRole("button", { name: /Allow|Approve/ })).toBeNull();
    fireEvent.click(put.getByRole("button", { name: "Wake" }));
    await waitFor(() => expect(hub.people.sam!.items[0]!.state).toBe("open"));
    expect(await within(await card("Wants to archive 12 emails")).findByRole("button", { name: "Allow once" })).toBeDefined();
    expect(screen.queryByRole("button", { name: /^Snoozed/ })).toBeNull();
  });

  it("wakes it from its own page too", async () => {
    adds(hubOf({ items: [item("i", { title: "Rename the service", state: "snoozed", snoozedUntil: ago(-DAY) })] }));
    await open();
    fireEvent.click(await screen.findByRole("button", { name: /^Snoozed/ }));
    fireEvent.click(await screen.findByText("Rename the service"));
    expect(page().queryByRole("button", { name: "Dismiss" })).toBeNull();
    fireEvent.click(page().getByRole("button", { name: "Wake" }));
    await waitFor(() => expect(document.querySelector(".over")).toBeNull());
    expect(cards()).toEqual(["Rename the service"]);
  });
});

describe("what waits on the person in a workspace", () => {
  const THERE = "Answer it in Desk on your computer.";

  it("is listed with the computers’, naming the workspace, and read there without answers", async () => {
    adds(hubOf({ needs: [need("a", { ask: "read the inbox" })] }));
    joins({ needs: [run("deploy", "npm run deploy")] });
    await open();
    const shown = within(await card("Run npm run deploy"));
    expect(shown.getByText(/Example Works/)).toBeDefined();
    expect(shown.getByText(THERE)).toBeDefined();
    expect(shown.queryByRole("button", { name: /Allow|allow/ })).toBeNull();
    expect(screen.getByText("2 waiting")).toBeDefined();
    fireEvent.click(shown.getByText("Run npm run deploy"));
    expect(page().getByText("npm run deploy").tagName).toBe("PRE");
    expect(page().queryByRole("button", { name: /Allow|allow/ })).toBeNull();
    expect(page().getByText(THERE)).toBeDefined();
  });

  it("comes in as the workspace says it moved", async () => {
    const hub = joins();
    await open();
    await waitFor(() => expect(reads(FLOOR, "works")).toBeGreaterThan(0));
    act(() => hub.asks({ needs: [question("Which plan")] }));
    await card("Which plan?");
  });

  it("takes the list only where the workspace keeps one, and a refusal of it for none, quietly", async () => {
    const hub = joins({ needs: [question("Which plan")] });
    await open();
    await card("Which plan?");
    expect(reads(LIST, "works")).toBe(0);
    hub.keepsList = true;
    act(() => native.cut("works"));
    await waitFor(() => expect(reads(LIST, "works")).toBe(1), { timeout: 5_000 });
    await pass(10);
    expect(native.checked).toEqual([]);
    expect(screen.queryByText(/couldn’t be read/)).toBeNull();
    expect(screen.getByText("1 waiting")).toBeDefined();
    act(() => hub.asks({ items: [item("i", { title: "Pick a name", choices: [{ label: "Harbour", suggested: true }] })] }));
    const shown = within(await card("Pick a name"));
    expect(shown.queryByRole("button", { name: /^Harbour/ })).toBeNull();
    expect(shown.getByText(THERE)).toBeDefined();
  });

  it("is nothing where the workspace has no floor, which is no fault", async () => {
    joins({ needs: null });
    adds(hubOf({}));
    await open();
    expect(await screen.findByText("Nothing needs you")).toBeDefined();
    expect(native.checked).toEqual([]);
  });

  it("keeps what it last listed until the workspace says whether it keeps a list", async () => {
    const works = joins({ keepsList: true, items: [item("i", { title: "Pick a name" })] });
    native.saved.set("works/desk", JSON.stringify({ items: works.items, agents: [] }));
    const quiet = works.as();
    native.hubs.set("works", { ...quiet, socket: (path, say) => (path === "/ws/desk" ? () => undefined : quiet.socket(path, say)) });
    await open();
    await pass(1_000);
    expect(cards()).toEqual(["Pick a name"]);
    expect(screen.queryByText("Nothing needs you")).toBeNull();
  });

  it("is known to have been nothing in a workspace without a floor that is then away", async () => {
    joins({ needs: null });
    await open();
    await pass(100);
    act(() => native.setWorkspace("works", { state: "offline" }));
    expect(await screen.findByText("Nothing waited on you there when it was last seen.")).toBeDefined();
  });

  it("is said to be unknown when it couldn’t be read", async () => {
    adds(hubOf({}));
    const works = joins().as();
    native.hubs.set("works", { ...works, fetch: (method, path, body) => (path.startsWith(FLOOR) ? { status: 500, body: { error: "down" } } : works.fetch(method, path, body)) });
    await open();
    expect(await screen.findByText("What waits on you on Example Works couldn’t be read.")).toBeDefined();
    expect(screen.queryByText("Nothing needs you")).toBeNull();
  });

  it("leaves its agents as they were", async () => {
    joins({ needs: [question("Which plan")] });
    await open();
    await card("Which plan?");
    fireEvent.click(within(screen.getByRole("navigation")).getByRole("button", { name: /Chat/ }));
    await screen.findByText(/^Say something to/);
    expect(screen.queryByText(/Working/)).toBeNull();
  });
});

describe("coming back to the front", () => {
  const suspended = async (meanwhile: () => void = () => undefined): Promise<void> => {
    const sight = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    meanwhile();
    vi.setSystemTime(Date.now() + 20_000);
    sight.mockRestore();
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
  };

  it("reads a computer again whose link stayed up", async () => {
    const hub = adds(hubOf({}));
    await open();
    await screen.findByText("Nothing needs you");
    await suspended(() => (hub.people.sam!.needs = [need("a", { ask: "read the inbox" })]));
    await pass(2_000);
    expect(cards()).toEqual(["Wants to read the inbox"]);
  });

  it("reads it once when its link is made again", async () => {
    adds(hubOf({}));
    await open();
    await screen.findByText("Nothing needs you");
    const before = reads(FLOOR);
    await suspended();
    act(() => native.set("mac", { link: "connecting" }));
    await pass(50);
    act(() => native.set("mac", { link: "online" }));
    await pass(5_000);
    expect(reads(FLOOR) - before).toBe(1);
  });

  it("reads it once when its link says something first", async () => {
    const hub = adds(hubOf({}));
    await open();
    await screen.findByText("Nothing needs you");
    const before = reads(FLOOR);
    await suspended();
    act(() => hub.change("sam", () => ({ needs: [need("a")] })));
    await pass(5_000);
    expect(reads(FLOOR) - before).toBe(1);
  });
});
