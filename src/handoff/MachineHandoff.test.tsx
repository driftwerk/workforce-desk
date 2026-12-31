// Continue on another computer (DW-857): work handed to a machine is started
// there by Desk as the session whose brief this computer's hub kept, and the
// hub is told whether it started; one that didn't start is said so; a
// machine's session's work continues here in the folder chosen.

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GO_AHEAD } from "../cost/CostDialog";
import { HubError, type DeskHub } from "../hub/client";
import { useDesk } from "../hub/store";
import type { HandoffPreview, Session } from "../hub/types";
import { useMachines } from "../machines/engines";
import { fakeNative, foldersTransport, machine, noEngines, withEngine } from "../machines/testing";
import { sessionOf } from "../memory/testing";
import { useUnderWay } from "../session/underWay";
import { DEFAULT_HOST, useHost } from "../shell/host";
import { MachineHandoffDialog } from "./MachineHandoff";
import { handOnTo, useMachineHandoff } from "./machineStore";
import { previewOf } from "./testing";

vi.mock("../platform", () => ({
  machinesList: vi.fn(async () => []),
  onMachinesChanged: vi.fn(async () => () => {}),
  machinePluginDir: vi.fn(async () => null),
  machineHome: vi.fn(async () => "/home/dev"),
  inApp: false,
  pickFolder: vi.fn(async () => null),
  claudePluginDir: vi.fn(async () => null),
  programsUnder: vi.fn(async () => []),
  saveSettings: vi.fn(async () => {}),
}));

const HERE = sessionOf({ id: "s1", name: "acme-api", cwd: "/dev/acme-api", live: true, state: "idle" });
const THERE: Session = { ...sessionOf({ id: "s7", name: "vel-15", cwd: "/home/dev/acme-api", live: true, state: "idle" }), machine: "devbox" };

const kept = {
  machine: "devbox",
  start: { id: "n1", engine: "claude", name: "acme-api", cwd: "/home/dev", goal: "Make sign-in safe", prompt: "Call Desk's `brief` tool first.", model: null, group: "g-acme" },
  included: previewOf().included,
  said: "Handed over: the goal.",
  egress: "The brief goes to Anthropic, through Claude Code.",
};

let home: Record<string, ReturnType<typeof vi.fn>>;
let there: { start: ReturnType<typeof vi.fn>; engines: ReturnType<typeof vi.fn> };
const opened: (string | null)[] = [];

beforeEach(() => {
  opened.length = 0;
  useUnderWay.setState({ doing: {}, allow: {}, hold: {} });
  useHost.setState(DEFAULT_HOST);
  home = {
    handoffPreview: vi.fn(async () => previewOf({ engine: "claude" })),
    machineHandoffPreview: vi.fn(async () => previewOf({ engine: "claude" })),
    handoffToMachine: vi.fn(async () => kept),
    handoffStarted: vi.fn(async () => ({ notes: [] })),
    machineHandoff: vi.fn(async () => ({ session: sessionOf({ id: "s2", name: "vel-15" }), included: previewOf().included, said: "Handed over: the goal.", egress: "", notes: ["vel-15 keeps running on devbox"] })),
    lineage: vi.fn(async () => ({ work: "s1", from: null, handedTo: null, sessions: ["s1"] })),
  };
  there = { start: vi.fn(async () => ({ id: "n1" })), engines: vi.fn(async () => null) };
  noEngines();
  withEngine("devbox", there as unknown as DeskHub);
  useDesk.setState({ hub: home as unknown as DeskHub, sessions: { s1: HERE, "devbox/s7": THERE }, open: (id: string | null) => void opened.push(id) });
  useMachines.setState({ listed: true, machines: [machine({ id: "devbox" }), machine({ id: "buildbox", state: { kind: "unreachable" } })] });
});
afterEach(() => {
  act(() => useMachineHandoff.getState().close());
  cleanup();
});

const native = () => fakeNative({ transport: vi.fn(() => foldersTransport({ home: "/home/dev", folders: [] }, [])) }).native;

it("offers this computer's sessions the machines that are ready, and a machine's this computer", () => {
  const machines = useMachines.getState().machines;
  expect(handOnTo(HERE, machines)).toEqual(["devbox"]);
  expect(handOnTo(THERE, machines)).toEqual(["local"]);
});

it("starts the session on the machine as the one whose brief was kept, and says it started", async () => {
  render(<MachineHandoffDialog machineNative={native()} />);
  act(() => useMachineHandoff.getState().open({ key: "s1", to: "devbox" }));
  await waitFor(() => expect(home.handoffPreview).toHaveBeenCalledWith("s1", { engine: "claude", machine: "devbox" }));
  const go = await screen.findByRole("button", { name: "Continue on devbox" });
  await waitFor(() => expect((go as HTMLButtonElement).disabled).toBe(false));
  await act(async () => fireEvent.click(go));
  await waitFor(() => expect(home.handoffStarted).toHaveBeenCalledWith("s1", "n1", true));
  expect(home.handoffToMachine).toHaveBeenCalledWith("s1", expect.objectContaining({ engine: "claude", machine: "devbox", folder: "/home/dev" }));
  expect(there.start).toHaveBeenCalledWith(expect.objectContaining({ id: "n1", handed: true, engine: "claude", cwd: "/home/dev", prompt: "Call Desk's `brief` tool first." }));
  expect(opened).toEqual(["devbox/n1"]);
});

it("tells the hub a session that didn't start on the machine didn't, and says why", async () => {
  there.start.mockRejectedValueOnce(new Error("devbox has no Claude Code."));
  render(<MachineHandoffDialog machineNative={native()} />);
  act(() => useMachineHandoff.getState().open({ key: "s1", to: "devbox" }));
  const go = await screen.findByRole("button", { name: "Continue on devbox" });
  await waitFor(() => expect((go as HTMLButtonElement).disabled).toBe(false));
  await act(async () => fireEvent.click(go));
  await waitFor(() => expect(home.handoffStarted).toHaveBeenCalledWith("s1", "n1", false));
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(opened).toEqual([]);
});

it("continues a machine's session here, in the folder chosen", async () => {
  render(<MachineHandoffDialog machineNative={native()} />);
  act(() => useMachineHandoff.getState().open({ key: "devbox/s7", to: "local" }));
  await waitFor(() => expect(home.machineHandoffPreview).toHaveBeenCalledWith("devbox", "s7", { engine: "claude" }));
  fireEvent.change(screen.getByRole("textbox", { name: /Folder on/ }), { target: { value: "/Users/me/acme-api" } });
  const go = screen.getByRole("button", { name: /^Continue on / });
  await waitFor(() => expect((go as HTMLButtonElement).disabled).toBe(false));
  await act(async () => fireEvent.click(go));
  await waitFor(() => expect(home.machineHandoff).toHaveBeenCalledWith("devbox", "s7", expect.objectContaining({ engine: "claude", folder: "/Users/me/acme-api" })));
  expect(opened).toEqual(["s2"]);
});

describe("continuing here where it may be charged", () => {
  const WARNING = `This computer's sign-in is held for Fable until 18:00. ${"Its extra usage can't be read just now. ".repeat(5)}A turn there may be charged as extra usage.`;
  const SENDS = { engine: "claude", folder: "/Users/me/acme-api", goal: THERE.goal || undefined, egressConfirmed: true };
  const button = (name: string | RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;
  const press = (name: string | RegExp, detail = 1) => act(async () => void fireEvent.click(button(name), { detail }));
  const PLAIN = /^Continue on /;
  const show = async () => {
    home.machineHandoffAnyway = vi.fn(home.machineHandoff!.getMockImplementation()!);
    render(<MachineHandoffDialog machineNative={native()} />);
    act(() => useMachineHandoff.getState().open({ key: "devbox/s7", to: "local" }));
    fireEvent.change(await screen.findByRole("textbox", { name: /Folder on/ }), { target: { value: "/Users/me/acme-api" } });
  };
  const ready = (name: string | RegExp) => waitFor(() => expect(button(name).disabled).toBe(false));

  it("shows the preview's warning whole, and one press of its button sends one yes", async () => {
    home.machineHandoffPreview!.mockResolvedValue(previewOf({ engine: "claude", mayCharge: WARNING }));
    await show();
    await ready(GO_AHEAD);
    expect(screen.getByText(WARNING)).toBeTruthy();
    expect(screen.queryByRole("button", { name: PLAIN })).toBeNull();
    await press(GO_AHEAD);
    expect(home.machineHandoffAnyway).toHaveBeenCalledExactlyOnceWith("devbox", "s7", SENDS);
    expect(home.machineHandoff).not.toHaveBeenCalled();
    expect(opened).toEqual(["s2"]);
  });

  it("sends nothing on Cancel", async () => {
    home.machineHandoffPreview!.mockResolvedValue(previewOf({ engine: "claude", mayCharge: WARNING }));
    await show();
    await ready(GO_AHEAD);
    await press("Cancel");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect([home.machineHandoff!.mock.calls, home.machineHandoffAnyway!.mock.calls]).toEqual([[], []]);
  });

  it("goes as it did where the hub says nothing of a charge", async () => {
    await show();
    await ready(PLAIN);
    expect(screen.queryByRole("alert")).toBeNull();
    await press(PLAIN);
    expect(home.machineHandoff).toHaveBeenCalledExactlyOnceWith("devbox", "s7", SENDS);
    expect(home.machineHandoffAnyway).not.toHaveBeenCalled();
  });

  it("turns the hub's refusal into the question, never the second click of a double click into the yes", async () => {
    await show();
    home.machineHandoff!.mockRejectedValueOnce(new HubError(409, WARNING, "at_limit"));
    await ready(PLAIN);
    button(PLAIN).focus();
    await press(PLAIN);
    expect(screen.getByText(WARNING)).toBeTruthy();
    expect(document.activeElement).toBe(button("Cancel"));
    await press(GO_AHEAD, 2);
    expect(home.machineHandoffAnyway).not.toHaveBeenCalled();
    await press(GO_AHEAD);
    expect(home.machineHandoffAnyway).toHaveBeenCalledTimes(1);
  });

  it("drops the warning once the hub turns its yes down, says why whole, and asks as at first", async () => {
    const over = `This login isn't held any more, so nothing was started. ${"Go on again and the hub will take it as any other. ".repeat(4)}`.trim();
    home.machineHandoffPreview!.mockResolvedValue(previewOf({ engine: "claude", mayCharge: WARNING }));
    await show();
    home.machineHandoffAnyway!.mockRejectedValueOnce(new HubError(409, over));
    await ready(GO_AHEAD);
    await press(GO_AHEAD);
    expect(screen.getByRole("alert").textContent).toBe(over);
    expect(screen.queryByRole("button", { name: GO_AHEAD })).toBeNull();
    expect(document.activeElement).toBe(button("Cancel"));
    expect(opened).toEqual([]);
    await press(PLAIN);
    expect(home.machineHandoff).toHaveBeenCalledTimes(1);
    expect(home.machineHandoffAnyway).toHaveBeenCalledTimes(1);
  });

  it("counts a warning for the engine it was of alone, also while the next is read", async () => {
    let answer!: (p: HandoffPreview) => void;
    home.machineHandoffPreview!.mockResolvedValueOnce(previewOf({ engine: "claude", mayCharge: WARNING })).mockImplementationOnce(() => new Promise((r) => (answer = r)));
    await show();
    await ready(GO_AHEAD);
    fireEvent.click(screen.getByRole("radio", { name: "Codex" }));
    expect(screen.queryByRole("button", { name: GO_AHEAD })).toBeNull();
    await act(async () => answer(previewOf()));
    await ready(PLAIN);
    await press(PLAIN);
    expect(home.machineHandoff).toHaveBeenCalledTimes(1);
    expect(home.machineHandoffAnyway).not.toHaveBeenCalled();
  });
});

it("says a machine's refusal whole, tells the hub it didn't start and offers no yes", async () => {
  const said = `This computer's sign-in is held for Fable. Nothing was started. ${"Choose another engine, or wait. ".repeat(8)}`.trim();
  there.start.mockRejectedValueOnce(new HubError(409, said, "at_limit"));
  render(<MachineHandoffDialog machineNative={native()} />);
  act(() => useMachineHandoff.getState().open({ key: "s1", to: "devbox" }));
  const go = (await screen.findByRole("button", { name: "Continue on devbox" })) as HTMLButtonElement;
  await waitFor(() => expect(go.disabled).toBe(false));
  await act(async () => void fireEvent.click(go));
  expect(home.handoffStarted).toHaveBeenCalledWith("s1", "n1", false);
  expect((await screen.findByRole("alert")).textContent).toBe(said);
  expect(screen.queryByRole("button", { name: GO_AHEAD })).toBeNull();
  expect(there.start).toHaveBeenCalledTimes(1);
});
