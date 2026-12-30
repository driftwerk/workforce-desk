import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useCost } from "../cost/ask";
import { CostDialog, GO_AHEAD } from "../cost/CostDialog";
import { HubError } from "../hub/client";
import { useSettings } from "../settings/store";
import { useDesk } from "../hub/store";
import { StartSession } from "./StartSession";
import { useBoard } from "./store";
import { ACME, ticket } from "./testing";

const t = ticket(7, { title: "Fix the flaky payment test on checkout" });
const GROUPS = [
  { id: "g1", name: "Acme", collapsed: false, items: [] as string[] },
  { id: "g2", name: "Side", collapsed: false, items: [] as string[] },
];

let assign: ReturnType<typeof vi.fn>;
beforeEach(() => {
  localStorage.clear();
  assign = vi.fn(async () => ({ ...t, assignee: { kind: "session", id: "s-new", name: "x", engine: "claude" } }));
  useSettings.setState({ groups: GROUPS.map((g) => ({ ...g, items: [] })), ungrouped: { collapsed: false, items: [] }, sessionNames: {} });
  useDesk.setState({ hub: { engines: async () => [], assignTicket: assign } as never, sessions: {} });
  useBoard.setState({ boards: { [ACME.id]: { ...ACME, group: "g1" } }, tickets: { [t.id]: t } });
});
afterEach(cleanup);

const start = () => {
  render(<StartSession ticket={t} onClose={() => {}} />);
  fireEvent.change(screen.getByPlaceholderText("Choose a folder, or type its path"), { target: { value: "/w/repo" } });
};
const chosen = () => screen.getAllByRole("radio", { name: /./ }).find((r) => r.getAttribute("aria-checked") === "true" && ["Acme", "Side", "Ungrouped"].includes(r.textContent ?? ""))?.textContent;

describe("Start a session on a ticket: folders", () => {
  it("offers the folders sessions worked in, newest first and each once, and picking one fills the field", () => {
    const s = (id: string, cwd: string, updatedAt: string) => ({ id, cwd, updatedAt, name: id, engine: "claude" }) as never;
    useDesk.setState({ sessions: { a: s("a", "/w/api", "2026-11-12T08:00:00Z"), b: s("b", "/w/web/", "2026-11-12T09:00:00Z"), c: s("c", "/w/api", "2026-11-11T09:00:00Z") } });
    render(<StartSession ticket={t} onClose={() => {}} />);
    const chips = screen.getAllByRole("radio").filter((r) => r.closest("[aria-label='Recent folders']"));
    expect(chips.map((c) => c.textContent)).toEqual(["web", "api"]);
    fireEvent.click(chips[1]!);
    expect((screen.getByPlaceholderText("Choose a folder, or type its path") as HTMLInputElement).value).toBe("/w/api");
  });
});

describe("Start a session on a ticket: what it goes by", () => {
  const sess = (id: string, cwd: string, engine: string, updatedAt: string) => ({ id, cwd, engine, updatedAt, name: id }) as never;
  const folder = () => (screen.getByPlaceholderText("Choose a folder, or type its path") as HTMLInputElement).value;
  it("takes the folder and engine of the board's newest session when the ticket has none", () => {
    const other = ticket(8, { assignee: { kind: "session", id: "old", name: "old", engine: "codex" } });
    useBoard.setState({ tickets: { [t.id]: t, [other.id]: other } });
    useDesk.setState({ sessions: { old: sess("old", "/w/api", "codex", "2026-11-12T09:00:00Z"), z: sess("z", "/w/elsewhere", "claude", "2026-11-12T10:00:00Z") } });
    render(<StartSession ticket={t} onClose={() => {}} />);
    expect(folder()).toBe("/w/api");
  });
  it("starts an engine this computer has, when the one it went by isn't", async () => {
    const installed = ["claude", "codex"].map((engine) => ({ engine, views: ["chat"], installed: true }));
    useDesk.setState({ hub: { engines: async () => installed, assignTicket: assign } as never, sessions: { z: sess("z", "/w/api", "gemini", "2026-11-12T10:00:00Z") } });
    render(<StartSession ticket={t} onClose={() => {}} />);
    expect((await screen.findByRole("radio", { name: "Claude Code" })).getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByRole("radio", { name: "Gemini CLI" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Start session" }));
    await waitFor(() => expect(assign).toHaveBeenCalled());
    expect(JSON.stringify(assign.mock.calls[0])).toContain('"engine":"claude"');
  });
  it("falls back to what the board's last start used, then asks nothing it can know", async () => {
    useDesk.setState({ sessions: {} });
    localStorage.setItem(`desk.board.start.${t.board}`, JSON.stringify({ cwd: "/w/saved", engine: "claude" }));
    render(<StartSession ticket={t} onClose={() => {}} />);
    expect(folder()).toBe("/w/saved");
    fireEvent.click(screen.getByRole("button", { name: "Start session" }));
    await waitFor(() => expect(JSON.parse(localStorage.getItem(`desk.board.start.${t.board}`)!)).toEqual({ cwd: "/w/saved", engine: "claude" }));
  });
});

describe("Start a session on a ticket", () => {
  it("offers New session's group picker, set to the board's group", () => {
    start();
    expect(screen.getByRole("radiogroup", { name: "Group" })).toBeTruthy();
    expect(chosen()).toBe("Acme");
  });
  it("puts the new session in the chosen group, remembers it for boards without one, and gives it a short name", async () => {
    start();
    fireEvent.click(screen.getByRole("radio", { name: "Side" }));
    fireEvent.click(screen.getByRole("button", { name: "Start session" }));
    await waitFor(() => expect(useSettings.getState().groups.find((g) => g.id === "g2")!.items).toContain("session:s-new"));
    expect(useSettings.getState().sessionNames["s-new"]).toBe("ACM-7 Fix the flaky");
    cleanup();
    useBoard.setState({ boards: { [ACME.id]: { ...ACME, group: null } } });
    start();
    expect(chosen()).toBe("Side");
  });
});

describe("Start a session on a ticket: one that may be charged", () => {
  const WARNING = "Work is held for Fable until 18:00. Nothing was started. A turn there may be charged as extra usage.";
  const to = { newSession: { path: "/w/repo", engine: "claude" } };
  const given = { ...t, assignee: { kind: "session", id: "s-new", name: "x", engine: "claude" } };
  let anyway: ReturnType<typeof vi.fn>;
  let read: ReturnType<typeof vi.fn>;
  const press = (name: string) => act(async () => void fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name })));
  beforeEach(() => {
    anyway = vi.fn(async () => given);
    read = vi.fn(async () => t);
  });
  const engines = async () => [{ engine: "claude", views: ["chat"], installed: true }];
  const begin = async () => {
    const onClose = vi.fn();
    useCost.setState({ asks: [] });
    useDesk.setState({ hub: { engines, assignTicket: assign, assignTicketAnyway: anyway, ticket: read } as never, sessions: {} });
    render(
      <>
        <StartSession ticket={t} onClose={onClose} />
        <CostDialog />
      </>,
    );
    fireEvent.change(screen.getByPlaceholderText("Choose a folder, or type its path"), { target: { value: "/w/repo" } });
    await screen.findByRole("radio", { name: "Claude Code" });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Start session" })));
    return onClose;
  };

  it("shows the hub's warning, and gives it to a new session once on the yes", async () => {
    assign.mockRejectedValue(new HubError(409, WARNING, "at_limit"));
    const onClose = await begin();
    expect(within(screen.getByRole("dialog")).getByText(WARNING)).toBeTruthy();
    expect(anyway).not.toHaveBeenCalled();
    await press(GO_AHEAD);
    expect(assign).toHaveBeenCalledExactlyOnceWith("t7", to);
    expect(anyway).toHaveBeenCalledExactlyOnceWith("t7", to);
    expect(onClose).toHaveBeenCalled();
  });

  it("starts nothing on Cancel, keeping the form and what the board remembers", async () => {
    assign.mockRejectedValue(new HubError(409, WARNING, "at_limit"));
    const onClose = await begin();
    await press("Cancel");
    expect(anyway).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(localStorage.getItem(`desk.board.start.${t.board}`)).toBeNull();
    expect((screen.getByRole("button", { name: "Start session" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("asks nothing where the hub starts it at once", async () => {
    const onClose = await begin();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(assign).toHaveBeenCalledExactlyOnceWith("t7", to);
    expect(anyway).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it("starts nothing where the hub turns the yes down, and says why whole in the form", async () => {
    const over = `Work isn't held for Fable any more, so nothing was started. ${"Start it again and the hub will take it as any other. ".repeat(4)}`.trim();
    assign.mockRejectedValue(new HubError(409, WARNING, "at_limit"));
    anyway.mockRejectedValue(new HubError(409, over));
    const onClose = await begin();
    await press(GO_AHEAD);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("alert").textContent).toBe(over);
    expect(onClose).not.toHaveBeenCalled();
    expect(anyway).toHaveBeenCalledTimes(1);
    expect(read).not.toHaveBeenCalled();
    expect((screen.getByRole("button", { name: "Start session" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("reads the ticket when the answer to the yes never came: given, it is done", async () => {
    assign.mockRejectedValue(new HubError(409, WARNING, "at_limit"));
    anyway.mockRejectedValue(new HubError(504, "timed out"));
    read.mockResolvedValue(given);
    const onClose = await begin();
    await press(GO_AHEAD);
    expect(read).toHaveBeenCalledWith("t7");
    expect(anyway).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalled();
  });

  it("closes the question and says why when the yes failed and the ticket wasn't given", async () => {
    assign.mockRejectedValue(new HubError(409, WARNING, "at_limit"));
    anyway.mockRejectedValue(new HubError(504, "timed out"));
    const onClose = await begin();
    await press(GO_AHEAD);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("alert").textContent).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });
});
