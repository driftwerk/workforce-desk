import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BatchRequest, BatchView, DecisionResult, ViewField } from "./batch";

vi.mock("../hubs/surface", () => ({
  readBatch: vi.fn(),
  decideApprovals: vi.fn(),
  approvalState: vi.fn(),
  decideApproval: vi.fn(),
  readBankAsk: vi.fn(),
  allowBank: vi.fn(),
}));

const { allowBank, decideApprovals, readBankAsk, readBatch } = await import("../hubs/surface");
const { useChat } = await import("./store");
const { useFloor } = await import("../floor/store");
const { useUi } = await import("../shell/ui");
const { BatchCard } = await import("./BatchCard");
const { HubError } = await import("../hub/client");

const batch = { id: "b1", since: "2026-12-22T06:10:00Z", card: "c1" };
const ME = "p1";

const request = (id: string, fields: ViewField[], over: Partial<BatchRequest> = {}): BatchRequest => ({
  request_id: id,
  status: "pending",
  fields,
  reason: "Writes to your books",
  created_at: "2026-12-22T06:10:00Z",
  resolved_by: null,
  resolved_at: null,
  ...over,
});

const line = (i: number): ViewField[] => [
  { label: "Date", value: `${i} Dec 2026`, kind: "date" },
  { label: "On the bank statement", value: `CARD PAYMENT ${i}`, kind: "mono" },
  { label: "Amount", value: `£${i}.50`, kind: "amount" },
  { label: "Explained as", value: i % 2 ? "Travel" : "Software", kind: "tag" },
];

const books = (requests: BatchRequest[]): BatchView => ({
  agent: { id: "robin", name: "Robin" },
  action: { one: "explain a bank transaction", many: "explain {n} bank transactions", service: "FreeAgent" },
  connection: "Acme Ltd",
  undo: "undoable",
  from: "the scheduled job “Daily books”",
  columns: ["Date", "On the bank statement", "Amount", "Explained as"],
  requests,
  trustable: false,
  trusted_until: null,
});

const twelve = (over: (i: number) => Partial<BatchRequest> = () => ({})) =>
  books(Array.from({ length: 12 }, (_, i) => request(`r${i + 1}`, line(i + 1), over(i + 1))));

const resolved = (status: "approved" | "denied", by = ME) => ({ status, resolved_by: by, resolved_at: "2026-12-22T06:29:00Z" });

const results = (ids: readonly string[], status: DecisionResult["status"]): DecisionResult[] => ids.map((request_id) => ({ request_id, status }));

/** The hub saying your floor changed: the floor is read again. */
const floorMoved = (at: string) =>
  act(async () => useFloor.setState({ hubs: { dw: { state: "ready", floor: null, usage: null, offset: 0, stale: false, at } } }));

const show = async (view: BatchView | null) => {
  vi.mocked(readBatch).mockResolvedValue(view);
  render(<BatchCard hubId="dw" batch={batch} said="Robin wants to explain a bank transaction in FreeAgent." />);
  await act(async () => {});
};

const card = () => screen.getByRole("group", { name: "Robin’s requests" });
const bodyRows = () => within(card()).getAllByRole("row").slice(1);
const sent = () => vi.mocked(decideApprovals).mock.calls.map(([, decisions]) => decisions);
const trustSent = () => vi.mocked(decideApprovals).mock.calls.map(([, , trust]) => trust);
const TRUST = "Don’t ask again today when Robin wants to explain bank transactions in FreeAgent";
const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

beforeEach(() => {
  useChat.setState({
    hubs: [{ id: "dw", label: "Driftwerk", url: "https://dw.example", local: false, revision: "t" }],
    me: { dw: { id: ME, name: null, picture: null } },
  });
  useFloor.setState({ hubs: {} });
  vi.mocked(readBatch).mockReset();
  vi.mocked(decideApprovals).mockReset();
  vi.mocked(readBankAsk).mockReset();
  vi.mocked(allowBank).mockReset();
});
afterEach(cleanup);

describe("a batch's card", () => {
  it("says what the agent wants in words, and lists its requests as a table, six at first", async () => {
    await show(twelve());
    expect(readBatch).toHaveBeenCalledWith(expect.objectContaining({ id: "dw" }), batch);
    const text = card().textContent!;
    expect(text).toContain("Robin wants to explain 12 bank transactions in FreeAgent.");
    expect(text).toContain("From the scheduled job “Daily books”. Writes to your books");
    expect(text).toContain("Changes Acme Ltd in FreeAgent · new requests from Robin join this card");
    expect(text).toContain("12 of 12 selected");
    expect(text).not.toMatch(/freeagent\.|r1\b|b1/);
    expect(within(card()).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["", "Date", "On the bank statement", "Amount", "Explained as"]);
    expect(bodyRows()).toHaveLength(6);
    expect(within(bodyRows()[0]!).getAllByRole("cell").map((c) => c.textContent)).toEqual(["", "1 Dec 2026", "CARD PAYMENT 1", "£1.50", "Travel"]);
    fireEvent.click(screen.getByRole("button", { name: "Show 6 more" }));
    expect(bodyRows()).toHaveLength(12);
    fireEvent.click(screen.getByRole("button", { name: "Show fewer" }));
    expect(bodyRows()).toHaveLength(6);
    expect(within(card()).getAllByRole("button").map((b) => b.textContent)).toEqual(["Show 6 more", "Deny all", "Approve selected (12)", "Approve all 12"]);
  });

  it("approves only the requests left ticked, and dims the rest", async () => {
    await show(twelve());
    fireEvent.click(screen.getByRole("checkbox", { name: /Select Date: 2 Dec 2026/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Select Date: 4 Dec 2026/ }));
    expect(card().textContent).toContain("10 of 12 selected");
    expect(bodyRows()[1]!.className).toBe("approval-row-off");
    expect((screen.getByRole("checkbox", { name: "Select all" }) as HTMLInputElement).indeterminate).toBe(true);
    const ticked = ["r1", "r3", ...Array.from({ length: 8 }, (_, i) => `r${i + 5}`)];
    vi.mocked(decideApprovals).mockResolvedValue(results(ticked, "approved"));
    vi.mocked(readBatch).mockResolvedValue(twelve((i) => (i === 2 || i === 4 ? {} : resolved("approved"))));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Approve selected (10)" })));
    expect(sent()).toEqual([ticked.map((request_id) => ({ request_id, choice: "allow_once" }))]);
    expect(screen.getByRole("status").textContent).toBe("You approved 10.");
    expect(card().textContent).toContain("0 of 2 selected");
    expect(screen.getByRole("button", { name: "Approve all 2" })).toBeTruthy();
  });

  it("selects none, then all again, from the header's tick box", async () => {
    await show(twelve());
    const all = screen.getByRole("checkbox", { name: "Select all" });
    fireEvent.click(all);
    expect(card().textContent).toContain("0 of 12 selected");
    expect(screen.getByRole("button", { name: "Approve selected (0)" }).getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(all);
    expect(card().textContent).toContain("12 of 12 selected");
  });

  it("approves all, and folds to what became of them where focus was", async () => {
    await show(twelve());
    vi.mocked(decideApprovals).mockResolvedValue(results([], "approved"));
    vi.mocked(readBatch).mockResolvedValue(twelve((i) => resolved(i > 10 ? "denied" : "approved")));
    const approve = screen.getByRole("button", { name: "Approve all 12" });
    approve.focus();
    await act(async () => fireEvent.click(approve));
    expect(sent()[0]!.map((d) => d.choice)).toEqual(Array(12).fill("allow_once"));
    const folded = screen.getByRole("status");
    expect(folded.textContent).toBe(`You approved 10 and denied 2 at ${clock("2026-12-22T06:29:00Z")}.`);
    expect(document.activeElement).toBe(folded);
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("denies all that wait", async () => {
    await show(twelve((i) => (i === 1 ? resolved("approved") : {})));
    vi.mocked(decideApprovals).mockResolvedValue([]);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Deny all" })));
    expect(sent()[0]).toEqual(Array.from({ length: 11 }, (_, i) => ({ request_id: `r${i + 2}`, choice: "deny_once" })));
    expect(within(bodyRows()[0]!).getAllByRole("cell")[0]!.textContent).toBe("Approved");
  });

  it("folds when its requests were answered elsewhere, read again when the hub says your floor changed", async () => {
    await show(twelve());
    vi.mocked(readBatch).mockResolvedValue(twelve((i) => resolved(i > 3 ? "approved" : "denied", "p2")));
    await floorMoved("2026-12-22T06:29:01Z");
    expect(screen.getByRole("status").textContent).toBe(`9 approved and 3 denied at ${clock("2026-12-22T06:29:00Z")}.`);
    expect(screen.queryByRole("button")).toBeNull();
    expect(readBatch).toHaveBeenCalledTimes(2);
    await floorMoved("2026-12-22T06:40:00Z");
    expect(readBatch).toHaveBeenCalledTimes(2);
  });

  it("shows a request that joins, ticked, keeping what you unticked", async () => {
    await show(twelve());
    fireEvent.click(screen.getByRole("checkbox", { name: /Select Date: 1 Dec 2026/ }));
    const joined = twelve();
    vi.mocked(readBatch).mockResolvedValue({ ...joined, requests: [...joined.requests, request("r13", line(13))] });
    await floorMoved("2026-12-22T06:30:00Z");
    expect(card().textContent).toContain("Robin wants to explain 13 bank transactions in FreeAgent.");
    expect(card().textContent).toContain("12 of 13 selected");
    fireEvent.click(screen.getByRole("button", { name: "Show 7 more" }));
    expect((screen.getByRole("checkbox", { name: /Select Date: 13 Dec 2026/ }) as HTMLInputElement).checked).toBe(true);
  });

  it("says what didn't go through, and what was answered already", async () => {
    await show(twelve());
    vi.mocked(decideApprovals).mockResolvedValue([
      ...results(["r1", "r2"], "already_resolved"),
      { request_id: "r3", status: "not_an_approver" },
      { request_id: "r4", status: "failed", error: "could not record the decision; retry" },
      ...results(Array.from({ length: 8 }, (_, i) => `r${i + 5}`), "approved"),
    ]);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Approve all 12" })));
    expect(screen.getByRole("status").textContent).toBe("You approved 8. 2 were answered already.");
    expect(screen.getByRole("alert").textContent).toBe("2 couldn’t be answered: it isn’t yours to answer; the hub couldn’t record it, so try again.");
  });

  it("alerts you when the decision couldn't be sent, and keeps its buttons", async () => {
    await show(twelve());
    vi.mocked(decideApprovals).mockRejectedValue(new Error("Desk said no."));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Deny all" })));
    expect(screen.getByRole("alert").textContent).toBe("Desk said no.");
    expect(screen.getByRole("button", { name: "Deny all" }).getAttribute("aria-disabled")).toBe("false");
  });

  it("shows a single request as one line, to approve or deny", async () => {
    await show({
      agent: { id: "scout", name: "Scout" },
      action: { one: "update an issue", many: "update {n} issues", service: "Linear" },
      connection: "Platform team",
      undo: "undoable",
      from: null,
      columns: ["Issue", "State"],
      requests: [request("q1", [{ label: "Issue", value: "Flaky login test", kind: "text" }, { label: "State", value: "Done", kind: "tag" }], { reason: "" })],
      trustable: false,
      trusted_until: null,
    });
    const one = screen.getByRole("group", { name: "Scout’s requests" });
    expect(one.textContent).toContain("Scout wants to update an issue in Linear.");
    expect(one.textContent).toContain("Issue: Flaky login test · State: Done");
    expect(one.textContent).not.toContain("linear.issue_update");
    expect(screen.queryByRole("table")).toBeNull();
    expect(within(one).getAllByRole("button").map((b) => b.textContent)).toEqual(["Deny", "Approve"]);
    vi.mocked(decideApprovals).mockResolvedValue(results(["q1"], "approved"));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Approve" })));
    expect(sent()).toEqual([[{ request_id: "q1", choice: "allow_once" }]]);
  });

  it("shows a command whole, and never makes approving what can't be undone the easy answer", async () => {
    const command = "rm -rf build && npm run release -- --tag next --message 'a long release note that goes well past where other values are cut short'";
    await show({
      agent: { id: "scout", name: "Scout" },
      action: { one: "run a command", many: "run {n} commands", service: "" },
      connection: "acme-web",
      undo: "irreversible",
      from: "the monitor “Nightly release”",
      columns: ["Command", "Folder"],
      requests: [request("q1", [{ label: "Command", value: command, kind: "full" }, { label: "Folder", value: "~/code/acme-web", kind: "text" }])],
      trustable: false,
      trusted_until: null,
    });
    const one = screen.getByRole("group", { name: "Scout’s requests" });
    expect(one.textContent).toContain("Scout wants to run a command.");
    expect(one.querySelector("code")!.textContent).toBe(command);
    expect(one.textContent).toContain("Changes acme-web · new requests from Scout join this card · Can’t be undone");
    expect(screen.getByRole("button", { name: "Approve" }).className).toBe("btn");
  });

  it("says the hub's words until it is read, and that nothing waits when the hub has no such batch", async () => {
    vi.mocked(readBatch).mockReturnValue(new Promise(() => {}));
    render(<BatchCard hubId="dw" batch={batch} said="Robin wants to explain a bank transaction in FreeAgent." />);
    expect(screen.getByRole("group", { name: "Approval" }).textContent).toContain("Robin wants to explain a bank transaction in FreeAgent.Reading its requests…");
    cleanup();
    await show(null);
    expect(screen.getByRole("group", { name: "Approval" }).textContent).toContain("Nothing here waits on you.");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("offers no trust for the day where the action can't be trusted", async () => {
    await show(twelve());
    expect(screen.queryByRole("checkbox", { name: TRUST })).toBeNull();
    vi.mocked(decideApprovals).mockResolvedValue([]);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Approve all 12" })));
    expect(trustSent()).toEqual([undefined]);
  });

  it("offers to not ask again today, unticked, and trusts only when ticked and approving", async () => {
    await show({ ...twelve(), trustable: true });
    const box = screen.getByRole("checkbox", { name: TRUST }) as HTMLInputElement;
    expect(box.checked).toBe(false);
    vi.mocked(decideApprovals).mockResolvedValue([]);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Approve selected (12)" })));
    fireEvent.click(box);
    expect(box.checked).toBe(true);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Deny all" })));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Approve all 12" })));
    expect(trustSent()).toEqual([undefined, undefined, { batch: "b1", time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone }]);
  });

  it("unticks the trust for the day when the hub refuses it, having decided nothing", async () => {
    await show({ ...twelve(), trustable: true });
    const box = screen.getByRole("checkbox", { name: TRUST }) as HTMLInputElement;
    fireEvent.click(box);
    vi.mocked(decideApprovals).mockRejectedValue(new HubError(403, "this action can't be trusted for the day"));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Approve all 12" })));
    expect(box.checked).toBe(false);
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Approve all 12" })).toBeTruthy();
  });

  it("shows what didn't go through after it folds: decided, but not trusted for the day", async () => {
    await show({ ...twelve(), trustable: true });
    fireEvent.click(screen.getByRole("checkbox", { name: TRUST }));
    vi.mocked(decideApprovals).mockRejectedValue(new HubError(500, "the decisions were recorded, but not the trust for today; retry it"));
    vi.mocked(readBatch).mockResolvedValue({ ...twelve(() => resolved("approved")), trustable: true });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Approve all 12" })));
    expect(screen.getByRole("status").textContent).toBe(`You approved 12 at ${clock("2026-12-22T06:29:00Z")}.`);
    expect(screen.getByRole("alert")).toBeTruthy();
  });

  it("says in its folded line that the agent won't ask again today, while it is trusted", async () => {
    const answered = twelve(() => resolved("approved"));
    await show({ ...answered, trustable: true, trusted_until: new Date(Date.now() + 3_600_000).toISOString() });
    expect(screen.getByRole("status").textContent).toBe(`You approved 12 at ${clock("2026-12-22T06:29:00Z")}. Robin won’t ask again today for this.`);
    cleanup();
    await show({ ...answered, trustable: true, trusted_until: "2026-12-21T00:00:00Z" });
    expect(screen.getByRole("status").textContent).toBe(`You approved 12 at ${clock("2026-12-22T06:29:00Z")}.`);
  });

  it("approves selected rows answered elsewhere meanwhile as answered already, and keeps focus on its buttons", async () => {
    await show(twelve());
    fireEvent.click(screen.getByRole("checkbox", { name: "Select all" }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Select Date: 1 Dec 2026/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Select Date: 2 Dec 2026/ }));
    vi.mocked(decideApprovals).mockResolvedValue([{ request_id: "r1", status: "approved" }, { request_id: "r2", status: "already_resolved" }]);
    vi.mocked(readBatch).mockResolvedValue(twelve((i) => (i === 1 ? resolved("approved") : i === 2 ? resolved("denied", "p2") : {})));
    const approve = screen.getByRole("button", { name: "Approve selected (2)" });
    approve.focus();
    await act(async () => fireEvent.click(approve));
    expect(screen.getByRole("status").textContent).toBe("You approved 1. 1 was answered already.");
    expect(card().textContent).toContain("0 of 10 selected");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Approve selected (0)" }));
  });

  it("sends a decision once however quickly it's pressed again", async () => {
    await show(twelve());
    let answer = (_: DecisionResult[]) => {};
    vi.mocked(decideApprovals).mockReturnValue(new Promise((done) => (answer = done)));
    const approve = screen.getByRole("button", { name: "Approve all 12" });
    fireEvent.click(approve);
    fireEvent.click(approve);
    fireEvent.click(screen.getByRole("button", { name: "Deny all" }));
    expect(approve.getAttribute("aria-disabled")).toBe("true");
    await act(async () => answer(results([], "approved")));
    expect(decideApprovals).toHaveBeenCalledTimes(1);
  });

  it("says the fold in the status line it always had, when answered elsewhere", async () => {
    await show(twelve());
    const status = screen.getByRole("status");
    vi.mocked(readBatch).mockResolvedValue(twelve(() => resolved("denied", "p2")));
    await floorMoved("2026-12-22T06:29:01Z");
    expect(screen.getByRole("status")).toBe(status);
    expect(status.textContent).toBe(`12 denied at ${clock("2026-12-22T06:29:00Z")}.`);
  });

  it("says when its requests couldn't be read, and reads them again on Try again", async () => {
    vi.mocked(readBatch).mockRejectedValue(new Error("The hub didn’t answer."));
    render(<BatchCard hubId="dw" batch={batch} said="Robin wants to explain a bank transaction in FreeAgent." />);
    await act(async () => {});
    const group = screen.getByRole("group", { name: "Approval" });
    expect(group.textContent).toContain("Its requests couldn’t be read.");
    expect(group.textContent).not.toContain("Reading its requests…");
    expect(screen.getByRole("alert").textContent).toContain("Try again");
    vi.mocked(readBatch).mockResolvedValue(twelve());
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Try again" })));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "Approve all 12" })).toBeTruthy();
  });

  it("asks a helper's grant in words, with Allow, No and, for an admin, Allow for everyone", async () => {
    const helper = (everyone: boolean, over: Partial<BatchRequest> = {}): BatchView => ({
      ...books([
        request(
          "g1",
          [
            { label: "Helper", value: "pr-board", kind: "mono" },
            { label: "Only reads", value: "Yes", kind: "tag" },
          ],
          {
            reason: "Robin made a helper, pr-board, that reads pull requests from GitHub. Allow it?\nIt may use:\n• github.pulls_list (only reads)\nIt only reads.\nWho can use it: yours, visible to private.",
            ...over,
          },
        ),
      ]),
      action: { one: "let the helper pr-board use its tools", many: "let {n} helpers use their tools", service: "" },
      connection: null,
      from: null,
      columns: ["Helper", "Only reads"],
      grant: { everyone },
    });
    await show(helper(false));
    const text = card().textContent!;
    expect(text).toContain("Robin made a helper, pr-board, that reads pull requests from GitHub. Allow it?");
    expect(text).toContain("• github.pulls_list (only reads)");
    expect(text).toContain("Who can use it: yours, visible to private.");
    expect(text).not.toMatch(/cmd:|wants to let/);
    expect(within(card()).getAllByRole("button").map((b) => b.textContent)).toEqual(["No", "Allow"]);
    vi.mocked(decideApprovals).mockResolvedValue(results(["g1"], "approved"));
    vi.mocked(readBatch).mockResolvedValue(helper(false, resolved("approved")));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Allow" })));
    expect(sent()).toEqual([[{ request_id: "g1", choice: "allow_once" }]]);
    expect(trustSent()).toEqual([undefined]);
    cleanup();
    vi.mocked(decideApprovals).mockReset();
    await show(helper(true));
    expect(within(card()).getAllByRole("button").map((b) => b.textContent)).toEqual(["No", "Allow for everyone", "Allow"]);
    vi.mocked(decideApprovals).mockResolvedValue(results(["g1"], "approved"));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Allow for everyone" })));
    expect(sent()).toEqual([[{ request_id: "g1", choice: "allow_always" }]]);    cleanup();
    const two = helper(false);
    await show({ ...two, requests: [...two.requests, { ...two.requests[0]!, request_id: "g2", reason: "Robin made a helper, ci-board. Allow it?" }] });
    expect(card().textContent).toContain("Robin wants to let 2 helpers use their tools.");
    expect(card().textContent).not.toContain("Allow it?");
  });

  it("asks a helper's bank access by ticking the accounts it may read, Allow waiting for a tick", async () => {
    const reader = (over: Partial<BatchRequest> = {}): BatchView => ({
      ...books([
        request("k1", [{ label: "Helper", value: "expenses", kind: "mono" }], {
          reason: "Robin made a helper, expenses, that totals suppliers. Allow it?\nIt may use:\n• bank.transactions (reads your bank: only the accounts you tick)",
          ...over,
        }),
      ]),
      action: { one: "let the helper expenses use its tools", many: "let {n} helpers use their tools", service: "" },
      connection: null,
      from: null,
      columns: ["Helper"],
      grant: { everyone: false, bank: true },
    });
    vi.mocked(readBankAsk).mockResolvedValue({
      question: "Robin made a helper, expenses. Allow it?",
      lines: [],
      accounts: [
        { connection: "revolut", account: "a1", label: "Business •••• 1111", type: "checking", currency: "GBP" },
        { connection: "revolut", account: "a2", label: "Personal •••• 2222", type: "checking", currency: "GBP" },
      ],
    });
    await show(reader());
    expect(readBankAsk).toHaveBeenCalledWith(expect.objectContaining({ id: "dw" }), "k1");
    expect(card().textContent).toContain("• bank.transactions (reads your bank: only the accounts you tick)");
    expect(card().textContent).not.toMatch(/£|balance/i);
    const allow = screen.getByRole("button", { name: "Allow" });
    expect(allow.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(allow);
    expect(allowBank).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("checkbox", { name: /Business •••• 1111/ }));
    vi.mocked(allowBank).mockResolvedValue("approved");
    vi.mocked(readBatch).mockResolvedValue(reader(resolved("approved")));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Allow 1 account" })));
    expect(vi.mocked(allowBank).mock.calls).toEqual([[expect.objectContaining({ id: "dw" }), "k1", [expect.objectContaining({ connection: "revolut", account: "a1" })]]]);
    expect(decideApprovals).not.toHaveBeenCalled();
  });

  it("says in words why a helper's bank access wasn't allowed, and No still turns it down", async () => {
    vi.mocked(readBankAsk).mockResolvedValue({
      question: "",
      lines: [],
      accounts: [{ connection: "revolut", account: "a1", label: "Business •••• 1111", type: "checking", currency: "GBP" }],
    });
    vi.mocked(allowBank).mockRejectedValue(new Error("One of the ticked accounts isn't one of your bank accounts now."));
    await show({
      ...books([request("k1", [{ label: "Helper", value: "expenses", kind: "mono" }])]),
      grant: { everyone: false, bank: true },
    });
    fireEvent.click(screen.getByRole("checkbox", { name: /Business •••• 1111/ }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Allow 1 account" })));
    expect(screen.getByRole("alert").textContent).toContain("isn't one of your bank accounts now");
    vi.mocked(decideApprovals).mockResolvedValue(results(["k1"], "denied"));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "No" })));
    expect(sent()).toEqual([[{ request_id: "k1", choice: "deny_once" }]]);
  });

  it("offers Reconnect when its workspace isn't connected any more", () => {
    const opened = vi.fn();
    useUi.setState({ openSettings: opened } as never);
    render(<BatchCard hubId="gone" batch={batch} said="Robin wants to explain a bank transaction in FreeAgent." />);
    expect(readBatch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Reconnect" }));
    expect(opened).toHaveBeenCalledWith("hubs");
  });
});
