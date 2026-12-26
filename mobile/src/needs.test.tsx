import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computer, item, need, nobody, request, session, workspace } from "../dev/data";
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
/** Long enough for a button to take a tap. */
const still = () => pass(700);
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
  vi.spyOn(Event.prototype, "timeStamp", "get").mockImplementation(() => performance.now());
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

  it("stays in its place, busy, while its answer is on its way, and says why when it isn’t taken", async () => {
    const hub = adds(hubOf({ needs: [need("a", { ask: "read the inbox", since: ago(60_000) }), need("b", { ask: "send an email", since: ago(120_000) })] }));
    const route = "POST /api/desk/needs/decide";
    let release = () => undefined as void;
    hub.holds.set(route, new Promise((done) => (release = done)));
    hub.fails.set(route, { status: 500, body: { error: "It couldn’t be kept." } });
    await open();
    await card("Wants to read the inbox");
    await still();
    const allow = within(await card("Wants to read the inbox")).getByRole<HTMLButtonElement>("button", { name: "Allow once" });
    fireEvent.click(allow);
    hub.people.sam!.needs = [need("b", { ask: "send an email", since: ago(120_000) })];
    await act(async () => void (await (await import("./live")).readNeeds("mac")));
    expect(cards()).toEqual(["Wants to read the inbox", "Wants to send an email"]);
    expect(allow.disabled).toBe(true);
    hub.people.sam!.needs = [need("a", { ask: "read the inbox", since: ago(60_000) }), need("b", { ask: "send an email", since: ago(120_000) })];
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
    await still();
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
    await still();
    fireEvent.click(page().getByRole("button", { name: "Wake" }));
    await waitFor(() => expect(document.querySelector(".over")).toBeNull());
    expect(cards()).toEqual(["Rename the service"]);
  });
});

describe("what isn’t needed", () => {
  const sent = (route: string) => native.asked.filter((a) => a.method === "POST" && a.path === route).length;
  const ASIDE = "/api/desk/needs/aside";
  const inCard = async (name: string, button: string) => fireEvent.click(within(await card(name)).getByRole("button", { name: button }));

  it("is set aside from its card, and listed again from its folded group", async () => {
    const hub = adds(hubOf({ needs: [question("Which shops"), question("Which port")] }));
    await open();
    await card("Which shops?");
    await still();
    await inCard("Which shops?", "Not needed");
    await screen.findByText("1 waiting");
    expect(hub.people.sam!.setAside?.map((n) => n.id)).toEqual(["Which shops"]);
    expect(cards()).toEqual(["Which port?"]);
    press(/^Not needed 1/);
    await still();
    await inCard("Which shops?", "Undo");
    await screen.findByText("2 waiting");
    expect(headings()).toEqual(["Questions and decisions 2"]);
  });

  it("goes by what another device set aside or took back", async () => {
    const hub = adds(hubOf({ setAside: [question("Which shops")] }));
    await open();
    await screen.findByText("Nothing needs you");
    press(/^Not needed 1/);
    await card("Which shops?");
    act(() => hub.change("sam", ({ setAside }) => ({ needs: setAside!, setAside: [] })));
    await screen.findByText("1 waiting");
    expect(headings()).toEqual(["Questions and decisions 1"]);
  });

  it("takes its copy on the list with it, from its own page too", async () => {
    const who = { kind: "session" as const, id: "s1", name: "s1", engine: "claude" as const };
    const hub = adds(hubOf({ needs: [question("Which shops", { who, answer: { kind: "terminal" } })], items: [item("copy", { session: "s1", title: "Which shops?" })] }));
    await open();
    fireEvent.click(within(await card("Which shops?")).getByRole("button", { name: /Question/ }));
    await still();
    fireEvent.click(page().getByRole("button", { name: "Not needed" }));
    await screen.findByText("Nothing needs you");
    expect(hub.people.sam!.items).toEqual([]);
  });

  it("is never what has to be decided, wherever it is, nor offered where its computer can’t keep it", async () => {
    adds(hubOf({ needs: [run("push", "git push"), need("t", { ask: "run make", answer: { kind: "terminal" } }), question("Which shops")] }));
    const old = hubOf({ needs: [question("Which port")] });
    old.features.delete("desk.needs.aside");
    adds(old, { name: "Two" }, "two");
    await open();
    await card("Which port?");
    await card("Which shops?");
    expect(screen.getAllByRole("button", { name: "Not needed" }).map((b) => b.closest(".need")!.getAttribute("aria-label"))).toEqual(["Which shops?"]);
  });

  it("stays, as it is now, when it asks something else by then, and says why when it couldn’t be asked", async () => {
    const own = { who: { kind: "session" as const, id: "s1", name: "s1", engine: "claude" as const }, answer: { kind: "terminal" as const } };
    const copy = item("copy", { session: "s1", title: "Which shops?" });
    const hub = adds(hubOf({ needs: [question("Which shops", own)], items: [copy] }));
    await open();
    await card("Which shops?");
    await still();
    hub.people.sam!.needs = [question("Which shops", { ...own, ask: "Which shop first?", revision: "r2" })];
    await inCard("Which shops?", "Not needed");
    expect(within(await card("Which shop first?")).getByRole("alert").textContent).toBe("This changed since you first saw it.");
    expect(hub.people.sam!.setAside).toBeUndefined();
    expect(hub.people.sam!.items).toEqual([copy]);
    hub.fails.set(`POST ${ASIDE}`, { status: 500, body: { error: "It couldn’t be kept." } });
    await still();
    await inCard("Which shop first?", "Not needed");
    expect(await screen.findByText(/couldn’t be kept/)).toBeDefined();
    expect(sent(ASIDE)).toBe(1);
  });

  it("stays, saying why, while its copy on the list couldn’t be settled", async () => {
    const who = { kind: "session" as const, id: "s1", name: "s1", engine: "claude" as const };
    const hub = adds(hubOf({ needs: [question("Which shops", { who })], items: [item("copy", { session: "s1", title: "Which shops?" })] }));
    hub.fails.set("POST /api/desk/needs-you/copy/dismiss", { status: 500, body: { error: "It couldn’t be settled." } });
    await open();
    await card("Which shops?");
    await still();
    await inCard("Which shops?", "Not needed");
    expect(await screen.findByText(/couldn’t be settled/)).toBeDefined();
    expect([cards(), sent(ASIDE)]).toEqual([["Which shops?"], 0]);
  });

  it("is dismissed in the session that asked it, with its copy on the list, whatever its computer keeps", async () => {
    const who = (id: string) => ({ who: { kind: "session" as const, id, name: id, engine: "claude" as const } });
    const asked = { why: "It asks something.", ask: "Which port?", options: null, denied: null };
    const hub = adds(
      hubOf({
        sessions: [session("s1"), session("s2", { state: "asking", asked })],
        needs: [need("line:q1", { kind: "question", ask: "Which shops?", answer: { kind: "reply" }, ...who("s1") }), need("question:t2", { kind: "question", ask: "Which port?", answer: { kind: "reply" }, ...who("s2") })],
        items: [item("copy", { session: "s1", title: "Which shops?" })],
      }),
    );
    hub.features.delete("desk.needs.aside");
    await open();
    await card("Which shops?");
    await still();
    expect(screen.queryByRole("button", { name: "Not needed" })).toBeNull();
    await inCard("Which shops?", "Dismiss");
    await screen.findByText("1 waiting");
    await still();
    await inCard("Which port?", "Dismiss");
    await screen.findByText("Nothing needs you");
    expect([sent("/api/desk/line/q1/dismiss"), sent("/api/desk/sessions/s2/asked/dismiss"), sent(ASIDE), hub.people.sam!.items]).toEqual([1, 1, 0, []]);
  });

  const ofSession = (id: string) => ({ who: { kind: "session" as const, id, name: id, engine: "claude" as const }, answer: { kind: "reply" as const } });

  it("takes a question its computer dismissed with its copy as done", async () => {
    const hub = adds(hubOf({ sessions: [session("s1")], needs: [question("Which shops", { ...ofSession("s1"), id: "line:q1" })], items: [item("copy", { session: "s1", title: "Which shops?" })] }));
    hub.fails.set("POST /api/desk/line/q1/dismiss", { status: 409, body: { error: "The person set that question aside." } });
    await open();
    await card("Which shops?");
    await still();
    await inCard("Which shops?", "Dismiss");
    await waitFor(() => expect(hub.people.sam!.items).toEqual([]));
    await still();
    expect([sent("/api/desk/line/q1/dismiss"), screen.queryByText(/already answered/), screen.queryByRole("alert")]).toEqual([1, null, null]);
  });

  it("says that a question without a copy was already answered, when it was", async () => {
    const hub = adds(hubOf({ sessions: [session("s1")], needs: [question("Which shops", { ...ofSession("s1"), id: "line:q1" })] }));
    hub.fails.set("POST /api/desk/line/q1/dismiss", { status: 409, body: { error: "Already answered: the first answer to that question stands." } });
    await open();
    await card("Which shops?");
    await still();
    await inCard("Which shops?", "Dismiss");
    expect(await screen.findByText(/already answered/)).toBeDefined();
    expect(sent("/api/desk/line/q1/dismiss")).toBe(1);
  });

  it("leaves be what the session asks by then instead", async () => {
    const asked = { why: "It asks something.", ask: "Which port?", options: null, denied: null };
    const hub = adds(hubOf({ sessions: [session("s2", { state: "asking", asked })], needs: [question("Which port", { ...ofSession("s2"), id: "question:t2" })] }));
    await open();
    await card("Which port?");
    await still();
    hub.people.sam!.needs = [question("Which day", { ...ofSession("s2"), id: "question:t3" })];
    await inCard("Which port?", "Dismiss");
    await card("Which day?");
    expect([sent("/api/desk/sessions/s2/asked/dismiss"), hub.people.sam!.needs.map((n) => n.id)]).toEqual([0, ["question:t3"]]);
  });

  it("leaves it be too when it asks that as Dismiss gets there", async () => {
    const asked = { why: "It asks something.", ask: "Which port?", options: null, denied: null };
    const hub = adds(hubOf({ sessions: [session("s2", { state: "asking", asked })], needs: [question("Which port", { ...ofSession("s2"), id: "question:t2" })] }));
    const dismiss = "/api/desk/sessions/s2/asked/dismiss";
    await open();
    await card("Which port?");
    await still();
    vi.spyOn(hub.fails, "get").mockImplementation((route) => {
      if (route === `POST ${dismiss}`) hub.people.sam!.needs = [question("Which day", { ...ofSession("s2"), id: "question:t3" })];
      return undefined;
    });
    await inCard("Which port?", "Dismiss");
    await card("Which day?");
    expect([sent(dismiss), hub.people.sam!.needs.map((n) => n.id)]).toEqual([1, ["question:t3"]]);
  });

  it("takes with a copy listed in its place the question it answers", async () => {
    const own = { ...ofSession("s1"), answer: { kind: "terminal" as const } };
    const copy = item("copy", { session: "s1", title: "Which shops?", choices: [{ label: "All", then: "", suggested: true }] });
    const hub = adds(hubOf({ needs: [question("Which shops", own)], items: [copy] }));
    await open();
    fireEvent.click(within(await card("Which shops?")).getAllByRole("button")[0]!);
    await still();
    fireEvent.click(page().getByRole("button", { name: "Dismiss" }));
    await screen.findByText("Nothing needs you");
    expect([hub.people.sam!.items, hub.people.sam!.setAside?.map((n) => n.id)]).toEqual([[], ["Which shops"]]);
  });

  it("is read in a workspace, and undone in Desk", async () => {
    joins({ needs: [], setAside: [question("Which plan")] });
    await open();
    await screen.findByRole("button", { name: /^Not needed 1/ });
    press(/^Not needed 1/);
    const shown = within(await card("Which plan?"));
    expect(shown.queryByRole("button")).toBeNull();
    expect(shown.getByText("Undo this in Desk on your computer.")).toBeDefined();
  });
});

describe("a tap on an answer", () => {
  const ROW = 200;
  const DECIDE = "/api/desk/needs/decide";
  const two = (): Need[] => [run("lint", "npm run lint", { since: ago(60_000) }), run("deploy", "npm run deploy", { since: ago(120_000) })];
  const given = () => native.asked.filter((a) => a.method === "POST" && a.path.startsWith(DECIDE)).map((a) => (a.body as { at: { approvalId: string; sessionId: string } }).at.sessionId);
  const touch = (button: HTMLElement): void => {
    fireEvent.pointerDown(button, { isPrimary: true });
    fireEvent.pointerUp(button, { isPrimary: true });
    fireEvent.click(button);
  };
  /** Taps where the first card's answer is: whatever is there now. */
  const tap = (): void => {
    const button = [...document.querySelectorAll<HTMLElement>(".need")].map((c) => within(c).queryByRole("button", { name: "Allow once" })).find((b) => b && b.getBoundingClientRect().top === 0);
    if (button) touch(button);
  };
  const asksOther = (hub: SharedHub): void =>
    act(() => hub.change("sam", () => ({ needs: [{ ...two()[0]!, ask: "Run rm -rf build?", request: request("rm -rf build", { revision: "r2" }) }] })));

  beforeEach(() => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const at = this.tagName === "BUTTON" ? [...document.querySelectorAll(".need")].indexOf(this.closest(".need")!) : 0;
      return new DOMRect(0, Math.max(0, at) * ROW, 100, 50);
    });
  });

  const opened = async (needs = two()): Promise<SharedHub> => {
    const hub = adds(hubOf({ needs }));
    await open();
    await card("Run npm run lint");
    await still();
    return hub;
  };

  it.each([0, 150, 400])("never answers what takes the place of what was answered, tapped again after %i ms", async (ms) => {
    await opened();
    // Real time that went by on a slow machine would count as well.
    vi.setTimerTickMode("manual");
    tap();
    await pass(ms);
    tap();
    await pass(1_000);
    expect(given()).toEqual(["lint"]);
  });

  it("answers the next one a second later", async () => {
    await opened();
    tap();
    await pass(1_000);
    tap();
    await pass(100);
    expect(given()).toEqual(["lint", "deploy"]);
  });

  it("isn’t taken by one that moved there as another was answered elsewhere, nor by one that just came", async () => {
    const hub = await opened();
    act(() => hub.change("sam", () => ({ needs: two().slice(1) })));
    await waitFor(() => expect(cards()).toEqual(["Run npm run deploy"]));
    tap();
    await pass(100);
    expect(given()).toEqual([]);
    await still();
    act(() => hub.change("sam", () => ({ needs: [run("format", "npm run format", { since: ago(1_000) }), ...two().slice(1)] })));
    await waitFor(() => expect(cards()).toHaveLength(2));
    tap();
    await pass(100);
    expect(given()).toEqual([]);
    await still();
    tap();
    await pass(100);
    expect(given()).toEqual(["format"]);
  });

  it("isn’t taken by one that asks something else now", async () => {
    const hub = await opened();
    act(() => hub.change("sam", () => ({ needs: [{ ...two()[0]!, ask: "Run rm -rf build?", request: request("rm -rf build", { revision: "r2" }) }] })));
    await waitFor(() => expect(screen.getByText("rm -rf build")).toBeDefined());
    tap();
    await pass(100);
    expect(given()).toEqual([]);
  });

  it("isn’t taken by the page of one that was just opened, nor by the list under a page that just went", async () => {
    await opened();
    touch(screen.getByText("npm run lint"));
    touch(page().getByRole("button", { name: "Allow once" }));
    await pass(100);
    expect(given()).toEqual([]);
    await still();
    touch(page().getByRole("button", { name: "Allow once" }));
    await waitFor(() => expect(document.querySelector(".over")).toBeNull());
    tap();
    await pass(100);
    expect(given()).toEqual(["lint"]);
  });

  it("isn’t taken by one that moved with the whole page, as when a bar comes above it", async () => {
    await opened();
    const [allow] = screen.getAllByRole("button", { name: "Allow once" });
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 60, 100, 50));
    touch(allow!);
    await pass(100);
    expect(given()).toEqual([]);
    await still();
    touch(allow!);
    await pass(100);
    expect(given()).toEqual(["lint"]);
  });

  it("isn’t taken when it was made too early and heard late", async () => {
    const hub = await opened();
    act(() => hub.change("sam", () => ({ needs: two().slice(1) })));
    await waitFor(() => expect(cards()).toEqual(["Run npm run deploy"]));
    await pass(850);
    const stamps = vi.spyOn(Event.prototype, "timeStamp", "get").mockImplementation(() => performance.now() - 800);
    tap();
    stamps.mockImplementation(() => performance.now());
    await pass(100);
    expect(given()).toEqual([]);
    tap();
    await pass(100);
    expect(given()).toEqual(["deploy"]);
  });

  it("isn’t taken when the finger came down elsewhere, before that was asked", async () => {
    const hub = await opened();
    fireEvent.pointerDown(document.querySelector(".tabbed h1")!, { isPrimary: true });
    asksOther(hub);
    await waitFor(() => expect(screen.getByText("rm -rf build")).toBeDefined());
    await still();
    fireEvent.click(screen.getByRole("button", { name: "Allow once" }));
    await pass(100);
    expect(given()).toEqual([]);
    tap();
    await pass(100);
    expect(given()).toEqual(["lint"]);
  });

  it("is told on its card that it asks something else now, until that’s opened", async () => {
    const hub = await opened();
    const said = () => within(document.querySelector<HTMLElement>(".tabbed .need")!).queryByRole("alert")?.textContent;
    expect(said()).toBeUndefined();
    asksOther(hub);
    const command = await screen.findByText("rm -rf build");
    expect(said()).toBe("This changed since you first saw it.");
    touch(command);
    expect(said()).toBeUndefined();
  });

  it("is told so for as long as it isn’t opened: from another tab, and under Older", async () => {
    const hub = await opened();
    const said = async (): Promise<string | null | undefined> => within(await card("Approve deleting build")).queryByRole("alert")?.textContent;
    const changed = "This changed since you first saw it.";
    asksOther(hub);
    expect(await said()).toBe(changed);
    const tabs = within(screen.getByRole("navigation"));
    fireEvent.click(tabs.getByRole("button", { name: /Chat/ }));
    expect(screen.queryByRole("region", { name: "Approve deleting build" })).toBeNull();
    fireEvent.click(tabs.getByRole("button", { name: /Needs you/ }));
    expect(await said()).toBe(changed);
    act(() => hub.change("sam", ({ needs }) => ({ needs: needs.map((n) => ({ ...n, since: ago(9 * DAY) })) })));
    fireEvent.click(await screen.findByRole("button", { name: /^Older/ }));
    expect(await said()).toBe(changed);
    fireEvent.click(screen.getByText("rm -rf build"));
    expect(await said()).toBeUndefined();
  });

  it("isn’t told so of one that went and came again", async () => {
    const hub = await opened();
    act(() => hub.change("sam", () => ({ needs: [] })));
    await waitFor(() => expect(cards()).toEqual([]));
    asksOther(hub);
    expect(within(await card("Approve deleting build")).queryByRole("alert")).toBeNull();
  });

  it("leaves VoiceOver on the next card, not on its answer", async () => {
    await opened();
    const allow = within(await card("Run npm run lint")).getByRole("button", { name: "Allow once" });
    allow.focus();
    fireEvent.click(allow);
    await waitFor(() => expect(cards()).toEqual(["Run npm run deploy"]));
    expect(document.activeElement).toBe(await card("Run npm run deploy"));
  });

  it("leaves VoiceOver on the page’s title once nothing is left", async () => {
    const hub = await opened(two().slice(0, 1));
    within(await card("Run npm run lint")).getByRole("button", { name: "Allow once" }).focus();
    act(() => hub.change("sam", () => ({ needs: [] })));
    await waitFor(() => expect(cards()).toEqual([]));
    expect(document.activeElement?.tagName).toBe("H1");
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

  it("isn’t known to be nothing while a list it turned out to keep wasn’t asked for", async () => {
    const works = joins({ keepsList: true, needs: [] });
    works.items = [item("i", { title: "Pick a name" })];
    const said = works.as();
    let hello = () => undefined as void;
    const held = () => {
      let resolve = () => undefined as void;
      return { promise: new Promise<void>((done) => (resolve = done)), resolve: () => resolve() };
    };
    const [floor, list] = [held(), held()];
    native.hubs.set("works", {
      ...said,
      fetch: async (method, path, body) => {
        await (path.startsWith(FLOOR) ? floor.promise : path.startsWith(LIST) ? list.promise : null);
        return said.fetch(method, path, body);
      },
      socket: (path, say) => {
        if (path !== "/ws/desk") return said.socket(path, say);
        hello = () => void said.socket(path, say);
        return () => undefined;
      },
    });
    await open();
    const { readNeeds, useLive } = await import("./live");
    const known: string[] = [];
    useLive.subscribe((s) => s.fresh.works && known.push(`${s.fresh.works.needs} ${s.desks.works?.items?.length ?? "no list"}`));
    const read = readNeeds("works");
    await pass(10);
    act(() => hello());
    await pass(10);
    floor.resolve();
    await act(async () => void (await read));
    expect(screen.queryByText("Nothing needs you")).toBeNull();
    list.resolve();
    await card("Pick a name");
    expect(known.filter((k) => k === "read no list")).toEqual([]);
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
