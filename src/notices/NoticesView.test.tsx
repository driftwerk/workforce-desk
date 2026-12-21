import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HubAccount } from "../chat/types";
import { HubError } from "../hub/client";
import { plainError } from "../ui/plainError";
import { notice, NoticesHub } from "../testing/noticesHub";

vi.mock("../restore/boot", () => ({ deskState: { get: () => undefined, set: () => undefined, remove: () => undefined } }));
vi.mock("../alarms/open", () => ({ openNotice: vi.fn() }));
vi.mock("../shell/navigate", () => ({ openTarget: vi.fn() }));
const hubs = vi.hoisted(() => new Map<string, NoticesHub>());
vi.mock("../hub/client", async (original) => ({
  ...(await original<typeof import("../hub/client")>()),
  hubCall: vi.fn(async (hub: { id: string }, method: string, path: string, body?: unknown) => hubs.get(hub.id)!.answer(method, path, body)),
}));

const { useChat } = await import("../chat/store");
const { useHost } = await import("../shell/host");
const { openNotice } = await import("../alarms/open");
const { openTarget } = await import("../shell/navigate");
const { useFocus } = await import("../shell/focus");
const { useUi } = await import("../shell/ui");
const { resetNotices, useNotices } = await import("./sync");
const { resetAlarms, useAlarms } = await import("../alarms/store");
const { AgentHistory, askAbout, chipsOf, merged, NoticesView, waitsOn } = await import("./NoticesView");

const NOW = Date.parse("2026-12-18T14:00:00Z");
const HOUR = 3_600_000;
const dw = { id: "dw", url: "http://dw", label: "DW", local: true } as HubAccount;
const pw = { id: "pw", url: "http://pw", label: "PW", local: false } as HubAccount;
let here: NoticesHub;
let there: NoticesHub;
const settled = () => act(async () => new Promise((r) => setTimeout(r, 0)));
const titles = () => screen.queryAllByRole("button", { name: /^Open: / }).map((b) => b.getAttribute("aria-label")!.slice("Open: ".length));
const shown = async () => {
  render(<NoticesView />);
  await settled();
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  here = new NoticesHub(dw);
  there = new NoticesHub(pw);
  hubs.set("dw", here).set("pw", there);
  resetNotices();
  resetAlarms();
  useHost.setState({ computerName: "Desk Mac" });
  useChat.setState({
    hubs: [dw, pw],
    roster: [{ hubId: "dw", id: "ada", name: "Ada" } as never, { hubId: "pw", id: "scout", name: "Scout" } as never],
    hubFeatures: { dw: new Set(["desk.notices", "desk.notices.history"]), pw: new Set(["desk.notices"]) },
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.mocked(openNotice).mockClear();
  vi.mocked(openTarget).mockClear();
});

describe("Notifications history", () => {
  it("lists every agent's on every hub, newest first, by day", async () => {
    here.notices.push(notice("a", NOW - HOUR, { title: "Merged" }), notice("c", NOW - 26 * HOUR, { title: "Nightly" }));
    there.notices.push(notice("b", NOW - 2 * HOUR, { agent_id: "scout", title: "Rolled back", importance: "important" }));
    await shown();
    expect(titles()).toEqual(["Merged", "Rolled back", "Nightly"]);
    expect(screen.getByText("Today")).toBeTruthy();
    expect(screen.getByText("Yesterday")).toBeTruthy();
    const row = screen.getByRole("listitem", { name: "Scout · PW: Rolled back" });
    expect(row.className).toContain("unseen");
    expect(within(row).getByText("Important")).toBeTruthy();
  });

  it("shows what you choose, on the hub of the agent you choose", async () => {
    here.notices.push(notice("a", NOW - HOUR, { title: "Merged" }), notice("h", NOW - 2 * HOUR, { title: "Quiet", held: "quiet" }));
    there.notices.push(notice("b", NOW - 2 * HOUR, { agent_id: "scout", title: "Rolled back" }));
    await shown();
    fireEvent.click(screen.getByRole("radio", { name: "Held back" }));
    await settled();
    expect(titles()).toEqual(["Quiet"]);
    fireEvent.click(screen.getByRole("radio", { name: "All" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Whose" }), { target: { value: "pw/scout" } });
    await settled();
    expect(titles()).toEqual(["Rolled back"]);
    expect(here.calls.at(-1)!.path).not.toContain("agent=scout");
    expect(there.calls.at(-1)!.path).toContain("agent=scout");
  });

  it("opens one where it says, telling its hub from this computer", async () => {
    here.notices.push(notice("a", NOW - HOUR, { title: "Merged", open: { url: "https://x.dev/pr/1" } }));
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Open: Merged" }));
    await settled();
    expect(openNotice).toHaveBeenCalledWith({ agentKey: "dw/ada", messageId: "m-a", open: { url: "https://x.dev/pr/1" } });
    expect(here.notices[0]).toMatchObject({ state: "opened", acted_on: "Desk Mac" });
  });

  it("marks every one seen on every hub, and counts what waits", async () => {
    here.notices.push(notice("a", NOW - HOUR));
    there.notices.push(notice("b", NOW - HOUR, { agent_id: "scout" }));
    await shown();
    expect(screen.getByText("2 unseen")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Mark all seen" }));
    await settled();
    expect([...here.notices, ...there.notices].map((n) => n.state)).toEqual(["seen", "seen"]);
    expect(useNotices.getState().unseen).toEqual({ dw: 0, pw: 0 });
  });

  it("deletes one from History where its hub lets you, leaving the agent's own record", async () => {
    here.notices.push(notice("a", NOW - HOUR, { title: "Merged" }), notice("b", NOW - 2 * HOUR, { title: "Built" }));
    there.notices.push(notice("c", NOW - HOUR, { agent_id: "scout", title: "Rolled back" }));
    await shown();
    expect(screen.queryByRole("button", { name: "Delete: Rolled back" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Delete: Merged" }));
    await settled();
    expect(here.calls.some((c) => c.method === "DELETE" && c.path === "/api/desk/notices/a")).toBe(true);
    expect(titles()).toEqual(["Rolled back", "Built"]);
    expect(here.notices.map((n) => n.id)).toEqual(["a", "b"]);
  });

  it("takes one deleted on another computer as deleted, and says why one couldn't be", async () => {
    here.notices.push(notice("a", NOW - HOUR, { title: "Merged" }), notice("b", NOW - 2 * HOUR, { title: "Built" }));
    await shown();
    here.removed.add("a");
    fireEvent.click(screen.getByRole("button", { name: "Delete: Merged" }));
    await settled();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(titles()).toEqual(["Built"]);
    const answer = here.answer.bind(here);
    vi.spyOn(here, "answer").mockImplementation((method, path, body) => {
      if (method === "DELETE") throw new HubError(500, "the ledger is locked");
      return answer(method, path, body);
    });
    fireEvent.click(screen.getByRole("button", { name: "Delete: Built" }));
    await settled();
    expect(screen.getByRole("alert").textContent).toBe(plainError(new HubError(500, "the ledger is locked")));
    expect(titles()).toEqual(["Built"]);
  });

  it("clears only the agent you choose, once you say so, and never every agent at once", async () => {
    here.notices.push(notice("a", NOW - HOUR, { title: "Merged" }), notice("b", NOW - 2 * HOUR, { agent_id: "bob", title: "Bob's" }));
    there.notices.push(notice("c", NOW - HOUR, { agent_id: "scout", title: "Rolled back" }));
    await shown();
    expect(screen.queryByRole("button", { name: "Clear all" })).toBeNull();
    fireEvent.change(screen.getByRole("combobox", { name: "Whose" }), { target: { value: "dw/ada" } });
    await settled();
    fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
    const ask = screen.getByRole("dialog", { name: "Clear your History?" });
    expect(ask.textContent).toContain("Every notification and reminder from Ada");
    expect(here.removed.size).toBe(0);
    await act(async () => fireEvent.click(within(ask).getByRole("button", { name: "Clear all" })));
    await settled();
    expect(here.calls.find((c) => c.path === "/api/desk/notices/clear")!.body).toEqual({ agent: "ada" });
    expect(there.calls.some((c) => c.path === "/api/desk/notices/clear")).toBe(false);
    expect(here.listed.map((n) => n.id)).toEqual(["b"]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("asks the agent about one: its conversation opens with it quoted, nothing sent", async () => {
    here.notices.push(notice("a", NOW - HOUR, { title: "Merged", body: "PR 412\nand 413" }));
    there.notices.push(notice("c", NOW - HOUR, { agent_id: "gone", title: "Old" }));
    await shown();
    expect(screen.queryByRole("button", { name: /^Ask gone/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Ask Ada about: Merged" }));
    expect(openTarget).toHaveBeenCalledWith({ kind: "agent", key: "dw/ada" });
    expect(useUi.getState().agentTabs["dw/ada"]).toBe("chat");
    expect(useFocus.getState()).toMatchObject({ where: "agent:dw/ada", insert: askAbout(here.notices[0]!) });
    expect(askAbout(here.notices[0]!)).toMatch(/^About the notification you sent me .+:\n> Merged\n> PR 412\n> and 413\n\n$/);
    expect(here.calls.every((c) => c.method === "GET" || c.path.includes("promises"))).toBe(true);
  });

  it("shows the reminders that went off beside the notifications", async () => {
    here.notices.push(notice("r", NOW - HOUR, { kind: "reminder", title: "Stretch" }));
    await shown();
    expect(within(screen.getByRole("listitem", { name: "Ada: Stretch" })).getByText("Reminder")).toBeTruthy();
    expect(askAbout(here.notices[0]!)).toMatch(/^About the reminder you sent me/);
  });

  it("reads older ones only as far as every hub has been read", () => {
    const read = (hub: HubAccount, at: number[], more: boolean) => ({ hub, notices: at.map((t, i) => notice(`${hub.id}${i}`, t)), more });
    const rows = merged([read(dw, [NOW - HOUR, NOW - 5 * HOUR], true), read(pw, [NOW - 2 * HOUR, NOW - 9 * HOUR], false)]);
    expect(rows.map((r) => r.notice.id)).toEqual(["dw0", "pw0", "dw1"]);
  });
});

describe("what a notification's row says became of it", () => {
  it("says who did what, where, and why it was held", () => {
    const at = new Date(NOW - HOUR).toISOString();
    expect(chipsOf(notice("a", NOW - HOUR), NOW, false)).toEqual([{ text: "Unseen", tone: "sig" }]);
    expect(chipsOf(notice("a", NOW - 25 * HOUR), NOW, false)).toEqual([{ text: "Missed", tone: null }]);
    expect(chipsOf(notice("a", NOW - 25 * HOUR), NOW, true)).toEqual([{ text: "Missed · Desk was closed", tone: null }]);
    expect(chipsOf(notice("a", NOW - HOUR), NOW, true)).toEqual([{ text: "Unseen", tone: "sig" }]);
    expect(chipsOf(notice("a", NOW - HOUR, { state: "dismissed", acted_on: "Studio Mac", acted_at: at }), NOW, false)).toEqual([{ text: "Dismissed on Studio Mac", tone: null }]);
    expect(chipsOf(notice("a", NOW - HOUR, { held: "limited", importance: "important" }), NOW, false).map((c) => c.text)).toEqual(["Important", "Held · over the limit"]);
    expect(chipsOf(notice("a", NOW - HOUR, { held: "quiet", state: "seen", acted_at: at }), NOW, false)[1]!.text).toMatch(/^Seen /);
    expect(chipsOf(notice("a", NOW - HOUR, { kind: "reminder" }), NOW, false).map((c) => c.text)).toEqual(["Reminder", "Unseen"]);
  });


  it("says one was missed while Desk was closed only when it was sent while Desk was away", async () => {
    here.notices.push(notice("rang", NOW - 25 * HOUR, { title: "Rang" }), notice("away", NOW - 26 * HOUR, { title: "Away" }));
    useAlarms.setState({ away: [{ key: "dw/away", sentAt: NOW - 26 * HOUR }] });
    await shown();
    expect(screen.getByRole("listitem", { name: "Ada: Rang" }).textContent).toContain("Missed");
    expect(screen.getByRole("listitem", { name: "Ada: Rang" }).textContent).not.toContain("Desk was closed");
    expect(screen.getByRole("listitem", { name: "Ada: Away" }).textContent).toContain("Missed · Desk was closed");
  });
});

describe("an agent's Notifications tab", () => {
  const ada = { hubId: "dw", id: "ada", name: "Ada" } as never;

  it("lists only that agent's, counts only theirs, and clears only theirs", async () => {
    here.notices.push(notice("a", NOW - HOUR, { title: "Merged" }), notice("b", NOW - 2 * HOUR, { agent_id: "bob", title: "Bob's" }));
    there.notices.push(notice("c", NOW - HOUR, { agent_id: "ada", title: "Elsewhere" }));
    render(<AgentHistory agent={ada} />);
    await settled();
    expect(titles()).toEqual(["Merged"]);
    expect(screen.getByText("1 unseen")).toBeTruthy();
    expect(screen.queryByText("Ada", { selector: ".notice-from" })).toBeNull();
    expect(there.calls).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
    const ask = screen.getByRole("dialog", { name: "Clear your History?" });
    expect(ask.textContent).toContain("Every notification and reminder from Ada");
    await act(async () => fireEvent.click(within(ask).getByRole("button", { name: "Clear all" })));
    await settled();
    expect(here.calls.find((c) => c.path === "/api/desk/notices/clear")!.body).toEqual({ agent: "ada" });
    expect(here.listed.map((n) => n.id)).toEqual(["b"]);
    expect(screen.getByText(/^Nothing yet/)).toBeTruthy();
  });

  it("offers no deleting on a hub too old to", async () => {
    there.notices.push(notice("c", NOW - HOUR, { agent_id: "scout", title: "Rolled back" }));
    render(<AgentHistory agent={{ hubId: "pw", id: "scout", name: "Scout" } as never} />);
    await settled();
    expect(titles()).toEqual(["Rolled back"]);
    expect(screen.queryByRole("button", { name: "Clear all" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Delete:/ })).toBeNull();
  });
});

describe("Waiting to tell you", () => {
  const promise = { id: "p1", agent_id: "ada", title: "PRs merged", condition: { prs: { repo: "acme/web", numbers: [412, 413, 415] } }, state: "waiting" as const, created_at: new Date(NOW - HOUR).toISOString(), expires_at: new Date(NOW + 70 * HOUR).toISOString() };

  it("is hidden where no hub makes promises", async () => {
    await shown();
    expect(screen.queryByRole("heading", { name: "Waiting to tell you" })).toBeNull();
  });

  it("lists what each agent waits on, and cancels one", async () => {
    here.promises = [promise, { ...promise, id: "p2", state: "told" }];
    await shown();
    const list = screen.getByRole("heading", { name: "Waiting to tell you" }).parentElement!;
    expect(list.textContent).toContain("Ada waits on #412, #413 and #415 merged in acme/web");
    fireEvent.click(within(list).getByRole("button", { name: "Cancel: PRs merged" }));
    await settled();
    expect(here.promises[0]!.state).toBe("cancelled");
    expect(within(list).queryByRole("button", { name: "Cancel: PRs merged" })).toBeNull();
  });

  it("says each condition in words", () => {
    expect(waitsOn({ ci: { repo: "acme/web", branch: "main" } })).toBe("CI on main in acme/web finishing");
    expect(waitsOn({ ticket: { tracker: "linear", id: "DW-932", state: "Done" } })).toBe("DW-932 reaching Done");
    expect(waitsOn({ check: { prompt: "…", every_minutes: 15 } })).toBe("a check every 15 min");
    expect(waitsOn({})).toBe("something it checks");
  });
});
