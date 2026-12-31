import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useCost } from "../cost/ask";
import { CostDialog, GO_AHEAD } from "../cost/CostDialog";
import { HubError, type DeskHub } from "../hub/client";
import type { Caps, EngineAccount, EngineInfo, View } from "../hub/types";
import { useDesk } from "../hub/store";
import { installCli } from "../platform";
import { isModelName, NewSession, noneOf, whyNotStart } from "./NewSession";

vi.mock("../platform", () => ({
  machinesList: vi.fn(async () => []),
  onMachinesChanged: vi.fn(async () => () => {}),
  machinePluginDir: vi.fn(async () => null),
  inApp: false,
  pickFolder: vi.fn(async () => null),
  claudePluginDir: vi.fn(async () => "/Applications/Desk.app/Contents/Resources/claude-plugin"),
  programsUnder: vi.fn(async () => []),
  installCli: vi.fn(async () => {}),
  onInstallProgress: vi.fn(async () => () => {}),
  subscribe: (p: Promise<() => void>) => () => void p.then((f) => f()),
}));

afterEach(() => {
  cleanup();
  localStorage.clear();
});

it("starts a session with Desk's plugin folder, so Claude Code reports its plan's usage", async () => {
  const start = vi.fn(() => Promise.resolve({ id: "s-1" }));
  useDesk.setState({
    hub: { start, engines: vi.fn(async () => null) } as unknown as DeskHub,
    openId: null,
  });
  const onClose = vi.fn();
  render(<NewSession onClose={onClose} />);
  fireEvent.change(screen.getByLabelText("Folder"), {
    target: { value: "/work/atlas" },
  });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Start" })));
  expect(start).toHaveBeenCalledWith(
    expect.objectContaining({
      cwd: "/work/atlas",
      name: "atlas",
      env: {
        CLAUDE_CODE_PLUGIN_DIRS: "/Applications/Desk.app/Contents/Resources/claude-plugin",
      },
    }),
  );
  expect(useDesk.getState().openId).toBe("s-1");
  expect(onClose).toHaveBeenCalled();
});

const engine = (e: Partial<EngineInfo> & Pick<EngineInfo, "engine" | "title">): EngineInfo => ({
  program: e.engine,
  installed: true,
  version: "1.0.0",
  signIn: { state: "unknown" },
  views: [],
  caps: {},
  ...e,
});

const terminalCaps = (approvals: Caps["approvals"], notes: string[] = []): Partial<Record<View, Caps>> => ({
  terminal: {
    state: "hooks",
    approvals,
    resume: "byId",
    interrupt: "keys",
    plan: null,
    notes,
  },
});

it("offers the engines the hub starts, and approvals in Desk only where the engine answers there", async () => {
  const start = vi.fn(() => Promise.resolve({ id: "s-2" }));
  const engines = vi.fn(async () => [
    engine({
      engine: "claude",
      title: "Claude Code",
      views: ["terminal"],
      caps: terminalCaps("desk"),
    }),
    engine({
      engine: "codex",
      title: "Codex",
      views: ["terminal"],
      caps: terminalCaps("terminal", ["Codex asks its approvals in its own terminal."]),
    }),
    engine({ engine: "gemini", title: "Gemini CLI" }),
    engine({
      engine: "devin",
      title: "Devin",
      installed: false,
      views: ["terminal"],
      caps: terminalCaps("none"),
    }),
  ]);
  useDesk.setState({
    hub: { start, engines } as unknown as DeskHub,
    openId: null,
  });
  render(<NewSession onClose={vi.fn()} />);
  await act(async () => {});
  const offered = screen.getAllByRole("radio", { name: /Code|Codex|Gemini|Devin/ }).map((b) => b.textContent);
  expect(offered).toEqual(["Claude Code", "Codex"]);
  expect(screen.getByRole("radiogroup", { name: "Approvals" })).toBeTruthy();
  fireEvent.click(screen.getByRole("radio", { name: "Codex" }));
  expect(screen.queryByRole("radiogroup", { name: "Approvals" })).toBeNull();
  expect(screen.getByText("Codex asks its approvals in its own terminal.")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Folder"), {
    target: { value: "/work/atlas" },
  });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Start" })));
  expect(start).toHaveBeenCalledWith(expect.objectContaining({ engine: "codex", approvals: undefined }));
});

it("starts Codex with Approve for me only when asked, and only where the hub offers it", async () => {
  const start = vi.fn(() => Promise.resolve({ id: "s-3" }));
  const caps = terminalCaps("terminal");
  const engines = vi.fn(async () => [
    engine({ engine: "claude", title: "Claude Code", views: ["terminal"], caps: terminalCaps("desk") }),
    engine({ engine: "codex", title: "Codex", views: ["terminal"], caps: { terminal: { ...caps.terminal!, approveForMe: true } } }),
  ]);
  useDesk.setState({ hub: { start, engines } as unknown as DeskHub, openId: null });
  render(<NewSession onClose={vi.fn()} />);
  await act(async () => {});
  expect(screen.queryByRole("radio", { name: "Approve for me" })).toBeNull();
  fireEvent.click(screen.getByRole("radio", { name: "Codex" }));
  expect(screen.getByRole("radio", { name: "Ask me" }).getAttribute("aria-checked")).toBe("true");
  fireEvent.click(screen.getByRole("radio", { name: "Approve for me" }));
  expect(screen.getByText(/Codex’s own reviewer answers what it asks/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Folder"), { target: { value: "/work/atlas" } });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Start" })));
  expect(start).toHaveBeenCalledWith(expect.objectContaining({ engine: "codex", approveForMe: true }));
});

it("starts Codex in Fast mode only when asked, saying it uses the plan sooner, and only where the hub offers it", async () => {
  const start = vi.fn(() => Promise.resolve({ id: "s-4" }));
  const caps = terminalCaps("terminal");
  const engines = vi.fn(async () => [
    engine({ engine: "claude", title: "Claude Code", views: ["terminal"], caps: terminalCaps("desk") }),
    engine({ engine: "codex", title: "Codex", views: ["terminal"], caps: { terminal: { ...caps.terminal!, fast: true } } }),
  ]);
  useDesk.setState({ hub: { start, engines } as unknown as DeskHub, openId: null });
  render(<NewSession onClose={vi.fn()} />);
  await act(async () => {});
  expect(screen.queryByRole("radio", { name: "Fast" })).toBeNull();
  fireEvent.click(screen.getByRole("radio", { name: "Codex" }));
  expect(screen.getByRole("radio", { name: "Standard" }).getAttribute("aria-checked")).toBe("true");
  expect(screen.queryByText(/uses up your plan’s limits sooner/)).toBeNull();
  fireEvent.click(screen.getByRole("radio", { name: "Fast" }));
  expect(screen.getByText(/uses up your plan’s limits sooner/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Folder"), { target: { value: "/work/atlas" } });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Start" })));
  expect(start).toHaveBeenCalledWith(expect.objectContaining({ engine: "codex", fast: true }));
});

it("starts Codex at the usual speed unless Fast is chosen", async () => {
  const start = vi.fn(() => Promise.resolve({ id: "s-5" }));
  const caps = terminalCaps("terminal");
  const engines = vi.fn(async () => [engine({ engine: "codex", title: "Codex", views: ["terminal"], caps: { terminal: { ...caps.terminal!, fast: true } } })]);
  useDesk.setState({ hub: { start, engines } as unknown as DeskHub, openId: null });
  render(<NewSession onClose={vi.fn()} />);
  await act(async () => {});
  fireEvent.change(screen.getByLabelText("Folder"), { target: { value: "/work/atlas" } });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Start" })));
  expect(start).toHaveBeenCalledWith(expect.objectContaining({ engine: "codex", fast: undefined }));
});

it("starts a session on the model chosen for its engine, and offers the choice only where the hub runs it", async () => {
  const start = vi.fn(() => Promise.resolve({ id: "s-6" }));
  const engines = vi.fn(async () => [
    engine({ engine: "claude", title: "Claude Code", views: ["terminal"], caps: terminalCaps("desk") }),
    engine({ engine: "codex", title: "Codex", views: ["terminal"], caps: terminalCaps("terminal") }),
  ]);
  const features = vi.fn(async () => ["fresh-worktree", "session-model"]);
  useDesk.setState({ hub: { start, engines, features } as unknown as DeskHub, openId: null });
  render(<NewSession onClose={vi.fn()} />);
  await act(async () => {});
  const picker = screen.getByRole("combobox", { name: "Model" }) as HTMLSelectElement;
  expect(picker.value).toBe("");
  expect([...picker.options].map((o) => o.textContent)).toEqual(["Engine default", "Opus", "Sonnet", "Haiku", "Other…"]);
  fireEvent.change(picker, { target: { value: "sonnet" } });
  expect(screen.getByText(/Claude Code · Sonnet/)).toBeTruthy();
  // Codex's names aren't Claude Code's: it starts on its own default.
  fireEvent.click(screen.getByRole("radio", { name: "Codex" }));
  expect((screen.getByRole("combobox", { name: "Model" }) as HTMLSelectElement).value).toBe("");
  fireEvent.click(screen.getByRole("radio", { name: "Claude Code" }));
  expect((screen.getByRole("combobox", { name: "Model" }) as HTMLSelectElement).value).toBe("sonnet");
  fireEvent.change(screen.getByLabelText("Folder"), { target: { value: "/work/atlas" } });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Start" })));
  expect(start).toHaveBeenCalledWith(expect.objectContaining({ engine: "claude", model: "sonnet" }));
});

it("takes a model's exact id with Other…", async () => {
  const start = vi.fn(() => Promise.resolve({ id: "s-7" }));
  const engines = vi.fn(async () => [engine({ engine: "codex", title: "Codex", views: ["terminal"], caps: terminalCaps("terminal") })]);
  const features = vi.fn(async () => ["session-model"]);
  useDesk.setState({ hub: { start, engines, features } as unknown as DeskHub, openId: null });
  render(<NewSession onClose={vi.fn()} />);
  await act(async () => {});
  fireEvent.change(screen.getByRole("combobox", { name: "Model" }), { target: { value: "\u0000other" } });
  const field = screen.getByLabelText("Model: the model's exact id");
  fireEvent.change(field, { target: { value: " gpt-6.1-sol " } });
  fireEvent.keyDown(field, { key: "Enter" });
  expect((screen.getByRole("combobox", { name: "Model" }) as HTMLSelectElement).value).toBe("gpt-6.1-sol");
  fireEvent.change(screen.getByLabelText("Folder"), { target: { value: "/work/atlas" } });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Start" })));
  expect(start).toHaveBeenCalledWith(expect.objectContaining({ engine: "codex", model: "gpt-6.1-sol" }));
});

it("offers no model where the hub would start on its engine's default anyway, and sends none", async () => {
  const start = vi.fn(() => Promise.resolve({ id: "s-8" }));
  const engines = vi.fn(async () => [engine({ engine: "claude", title: "Claude Code", views: ["terminal"], caps: terminalCaps("desk") })]);
  const features = vi.fn(async () => ["fresh-worktree"]);
  useDesk.setState({ hub: { start, engines, features } as unknown as DeskHub, openId: null });
  render(<NewSession onClose={vi.fn()} />);
  await act(async () => {});
  expect(screen.queryByRole("combobox", { name: "Model" })).toBeNull();
  fireEvent.change(screen.getByLabelText("Folder"), { target: { value: "/work/atlas" } });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Start" })));
  expect(start).toHaveBeenCalledWith(expect.not.objectContaining({ model: expect.anything() }));
});

const account = (id: string, name: string, isDefault = false): EngineAccount => ({
  id,
  engine: "claude",
  name,
  isDefault,
  signedIn: true,
  sessions: [],
  createdAt: "2026-11-03T09:00:00Z",
});

it("starts Claude Code on the default account, another the person picks, or this computer's sign-in", async () => {
  const start = vi.fn(() => Promise.resolve({ id: "s-4" }));
  const caps = terminalCaps("desk");
  const engines = vi.fn(async () => [
    engine({ engine: "claude", title: "Claude Code", views: ["terminal"], caps: { terminal: { ...caps.terminal!, accounts: "token" } } }),
    engine({ engine: "codex", title: "Codex", views: ["terminal"], caps: terminalCaps("terminal") }),
  ]);
  const accounts = vi.fn(async () => ({ accounts: [account("a-p", "Personal"), account("a-w", "Work", true)], store: "the keychain", signIns: [] }));
  useDesk.setState({ hub: { start, engines, accounts } as unknown as DeskHub, openId: null });
  render(<NewSession onClose={vi.fn()} />);
  await act(async () => {});
  const picker = screen.getByRole("radiogroup", { name: "Account" });
  expect([...picker.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Work", "Personal", "This computer’s sign-in"]);
  expect(screen.getByRole("radio", { name: "Work" }).getAttribute("aria-checked")).toBe("true");
  fireEvent.change(screen.getByLabelText("Folder"), { target: { value: "/work/atlas" } });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Start" })));
  expect(start).toHaveBeenLastCalledWith(expect.objectContaining({ engine: "claude", account: "a-w" }));
  fireEvent.click(screen.getByRole("radio", { name: "This computer’s sign-in" }));
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Start" })));
  expect(start).toHaveBeenLastCalledWith(expect.objectContaining({ account: null }));
  // Codex runs on its own sign-in: no picker, nothing sent.
  fireEvent.click(screen.getByRole("radio", { name: "Codex" }));
  expect(screen.queryByRole("radiogroup", { name: "Account" })).toBeNull();
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Start" })));
  expect(start).toHaveBeenLastCalledWith(expect.objectContaining({ engine: "codex", account: undefined }));
});

/** Devin as the hub sends it: a terminal engine on hooks, approvals in
 *  Desk, no Approve for me or Fast, and its card's notes. */
const DEVIN_NOTES = ["The first time in a folder, Devin asks in its terminal whether to trust it.", "Messages from Desk are typed in when Devin is idle."];
const devinEngine = (over: Partial<EngineInfo> = {}): EngineInfo =>
  engine({
    engine: "devin",
    title: "Devin",
    program: "/Users/x/.local/bin/devin",
    version: "3000.12.57",
    signIn: { state: "in", via: "vendor", who: "sam@example.com", plan: null },
    views: ["terminal"],
    caps: { terminal: { ...terminalCaps("desk", DEVIN_NOTES).terminal!, approveForMe: false, fast: false, accounts: "none", line: "paste", steer: "none" } },
    ...over,
  });

it("starts Devin like its siblings: approvals in Desk, its notes, and no Approve for me or Speed", async () => {
  const start = vi.fn(() => Promise.resolve({ id: "s-dv" }));
  const engines = vi.fn(async () => [
    engine({ engine: "claude", title: "Claude Code", views: ["terminal"], caps: terminalCaps("desk") }),
    engine({ engine: "codex", title: "Codex", views: ["terminal"], caps: { terminal: { ...terminalCaps("terminal").terminal!, approveForMe: true, fast: true } } }),
    devinEngine(),
  ]);
  useDesk.setState({ hub: { start, engines } as unknown as DeskHub, openId: null });
  render(<NewSession onClose={vi.fn()} />);
  await act(async () => {});
  expect(screen.getAllByRole("radio", { name: /Code|Codex|Devin/ }).map((b) => b.textContent)).toEqual(["Claude Code", "Codex", "Devin"]);
  fireEvent.click(screen.getByRole("radio", { name: "Devin" }));
  for (const n of DEVIN_NOTES) expect(screen.getByText(n)).toBeTruthy();
  const approvals = screen.getAllByRole("radiogroup", { name: "Approvals" });
  expect(approvals).toHaveLength(1);
  expect(approvals[0]!.textContent).toBe("In DeskIn the terminal");
  expect(screen.queryByRole("radio", { name: "Approve for me" })).toBeNull();
  expect(screen.queryByRole("radiogroup", { name: "Speed" })).toBeNull();
  fireEvent.change(screen.getByLabelText("Folder"), { target: { value: "/work/atlas" } });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Start" })));
  expect(start).toHaveBeenCalledWith(expect.objectContaining({ engine: "devin", approvals: "desk", approveForMe: undefined, fast: undefined }));
});

it("doesn't offer a Devin the hub can't start, or one that isn't installed", async () => {
  const engines = vi.fn(async () => [engine({ engine: "claude", title: "Claude Code", views: ["terminal"], caps: terminalCaps("desk") }), devinEngine({ views: [] })]);
  useDesk.setState({ hub: { start: vi.fn(), engines } as unknown as DeskHub, openId: null });
  const { unmount } = render(<NewSession onClose={vi.fn()} />);
  await act(async () => {});
  expect(screen.queryByRole("radio", { name: "Devin" })).toBeNull();
  unmount();
  engines.mockImplementation(async () => [engine({ engine: "claude", title: "Claude Code", views: ["terminal"], caps: terminalCaps("desk") }), devinEngine({ installed: false })]);
  render(<NewSession onClose={vi.fn()} />);
  await act(async () => {});
  expect(screen.queryByRole("radio", { name: "Devin" })).toBeNull();
});

it("says Devin isn't signed in, and signs it in to Devin in place", async () => {
  const startEngineSignIn = vi.fn(async () => ({ id: "dv-1", engine: "devin", state: "starting" }));
  const engines = vi.fn(async () => [devinEngine({ signIn: { state: "out" } })]);
  useDesk.setState({ hub: { start: vi.fn(), engines, startEngineSignIn, engineSignIn: startEngineSignIn, cancelEngineSignIn: vi.fn(async () => {}) } as unknown as DeskHub, openId: null });
  render(<NewSession onClose={vi.fn()} />);
  await act(async () => {});
  const fix = screen.getByRole("group", { name: "Devin isn’t signed in" });
  expect(fix.textContent).toContain("a session would stop at its sign-in");
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Sign in to Devin…" })));
  expect(startEngineSignIn).toHaveBeenCalledWith("devin");
  expect(screen.getByText("Starting Devin’s sign-in…")).toBeTruthy();
});

it("offers Install for Devin beside Claude Code and Codex when nothing is installed", async () => {
  const engines = vi.fn(async () => [
    engine({ engine: "claude", title: "Claude Code", installed: false, views: ["terminal"] }),
    engine({ engine: "codex", title: "Codex", installed: false, views: ["terminal"] }),
    devinEngine({ installed: false }),
  ]);
  useDesk.setState({ hub: { start: vi.fn(), engines } as unknown as DeskHub, openId: null });
  render(<NewSession onClose={vi.fn()} />);
  await act(async () => {});
  const fix = screen.getByRole("group", { name: "Nothing to start a session with" });
  expect(fix.textContent).toMatch(/None of Claude Code, Codex or Devin is installed on /);
  expect(Array.from(fix.querySelectorAll("button")).map((b) => b.textContent)).toEqual(["Install Claude Code", "Install Codex", "Install Devin"]);
  expect(screen.getByText("Install Claude Code, Codex or Devin above, then start.")).toBeTruthy();
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Install Devin" })));
  expect(installCli).toHaveBeenCalledWith("devin");
});

it("names what isn't installed in plain words", () => {
  expect(noneOf(["Devin"])).toBe("Devin isn’t");
  expect(noneOf(["Claude Code", "Codex"])).toBe("Neither Claude Code nor Codex is");
  expect(whyNotStart({ hub: true, folder: "", remote: false, where: "", noFolder: false, cantSignIn: null, starting: false, noEngine: true })?.words).toBe(
    "Install Claude Code or Codex above, then start.",
  );
});

it("reads a model's name as the hub does", () => {
  for (const ok of ["opus", "gpt-6.1-sol", "claude-opus-5-5[1m]", "us.anthropic.claude-sonnet-4-5:0"]) expect(isModelName(ok)).toBe(true);
  for (const bad of ["-p", "opus --x", "a\"b", "", "é"]) expect(isModelName(bad)).toBe(false);
  expect(isModelName("x[1m]", "devin")).toBe(false);
  expect(isModelName("swe-1.6", "devin")).toBe(true);
});

it("keeps a folder's model only for the engine it was said for, and its default as said", async () => {
  const start = vi.fn(() => Promise.resolve({ id: "s-9" }));
  const engines = vi.fn(async () => [
    engine({ engine: "claude", title: "Claude Code", views: ["terminal"], caps: terminalCaps("desk") }),
    engine({ engine: "codex", title: "Codex", views: ["terminal"], caps: terminalCaps("terminal") }),
  ]);
  localStorage.setItem("desk.newSession", JSON.stringify({ folders: [["local\n/work/atlas", { engine: "claude", model: "opus" }]] }));
  // A hub that offers no model: Codex started there keeps no Claude model.
  useDesk.setState({ hub: { start, engines, features: vi.fn(async () => []) } as unknown as DeskHub, openId: null });
  const r = render(<NewSession onClose={vi.fn()} />);
  await act(async () => {});
  fireEvent.change(screen.getByLabelText("Folder"), { target: { value: "/work/atlas" } });
  fireEvent.click(screen.getByRole("radio", { name: "Codex" }));
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Start" })));
  const kept = JSON.parse(localStorage.getItem("desk.newSession")!).folders.find(([f]: [string]) => f === "local\n/work/atlas")[1];
  expect(kept).toEqual(expect.objectContaining({ engine: "codex" }));
  expect("model" in kept).toBe(false);
  r.unmount();
});

describe("a start that may be charged", () => {
  const WARNING = `Work is held for Fable until 18:00. Nothing was started. ${"Choose another login or engine, or wait. ".repeat(5)}A turn there may be charged as extra usage.`;
  const heldHub = (more: Record<string, unknown> = {}) => ({
    start: vi.fn(() => Promise.reject(new HubError(409, WARNING, "at_limit"))),
    startAnyway: vi.fn(async (): Promise<unknown> => ({ id: "s-9" })),
    sessions: vi.fn(async (): Promise<unknown[]> => []),
    engines: vi.fn(async () => null),
    ...more,
  });
  const begin = async (hub: ReturnType<typeof heldHub>) => {
    useCost.setState({ asks: [] });
    useDesk.setState({ hub: hub as unknown as DeskHub, openId: null, error: null });
    const onClose = vi.fn();
    render(
      <>
        <NewSession onClose={onClose} />
        <CostDialog />
      </>,
    );
    fireEvent.change(screen.getByLabelText("Folder"), { target: { value: "/work/atlas" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Start" })));
    return onClose;
  };
  const press = (name: string) => act(async () => void fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name })));

  it("shows the hub's warning whole and starts it once, with the same ask, on the yes", async () => {
    const hub = heldHub();
    const onClose = await begin(hub);
    expect(within(screen.getByRole("dialog")).getByText(WARNING)).toBeTruthy();
    expect(hub.startAnyway).not.toHaveBeenCalled();
    await press(GO_AHEAD);
    expect(hub.start).toHaveBeenCalledTimes(1);
    expect(hub.startAnyway).toHaveBeenCalledTimes(1);
    expect(hub.startAnyway.mock.calls[0]).toEqual(hub.start.mock.calls[0]);
    expect(JSON.stringify(hub.start.mock.calls)).not.toMatch(/mayCost|warnsOfCost/);
    expect(useDesk.getState().openId).toBe("s-9");
    expect(onClose).toHaveBeenCalled();
  });

  it("starts nothing on Cancel, and leaves the form as it was to be changed", async () => {
    const hub = heldHub();
    const onClose = await begin(hub);
    await press("Cancel");
    expect(hub.startAnyway).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(useDesk.getState().openId).toBeNull();
    expect((screen.getByLabelText("Folder") as HTMLInputElement).value).toBe("/work/atlas");
    expect((screen.getByRole("button", { name: "Start" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("asks nothing where the hub starts it at once", async () => {
    const hub = heldHub({ start: vi.fn(async () => ({ id: "s-1" })) });
    await begin(hub);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(hub.startAnyway).not.toHaveBeenCalled();
    expect(useDesk.getState().openId).toBe("s-1");
  });

  it("starts nothing where the hub turns the yes down, says why whole, and asks as at first when tried again", async () => {
    const over = `Work isn't held for Fable any more, so nothing was started. ${"Start it again and the hub will take it as any other. ".repeat(4)}`.trim();
    const hub = heldHub({ startAnyway: vi.fn(() => Promise.reject(new HubError(409, over))) });
    const onClose = await begin(hub);
    await press(GO_AHEAD);
    expect(over.length).toBeGreaterThan(200);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText(over)).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    expect(useDesk.getState().openId).toBeNull();
    expect(hub.startAnyway).toHaveBeenCalledTimes(1);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Start" })));
    expect(hub.start).toHaveBeenCalledTimes(2);
    expect(hub.startAnyway).toHaveBeenCalledTimes(1);
  });

  it("looks for the session when the answer to the yes never came, and starts no second", async () => {
    const hub = heldHub({ startAnyway: vi.fn(() => Promise.reject(new HubError(504, "timed out"))) });
    hub.sessions.mockResolvedValueOnce([]).mockResolvedValue([{ id: "s-9", name: "atlas", cwd: "/work/atlas" }]);
    await begin(hub);
    await press(GO_AHEAD);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(hub.startAnyway).toHaveBeenCalledTimes(1);
    expect(useDesk.getState().openId).toBe("s-9");
  });
});
