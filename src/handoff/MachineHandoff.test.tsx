// Continue on another computer (DW-857): work handed to a machine is started
// there by Desk as the session whose brief this computer's hub kept, and the
// hub is told whether it started; one that didn't start is said so; a
// machine's session's work continues here in the folder chosen.

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DeskHub } from "../hub/client";
import { useDesk } from "../hub/store";
import type { Session } from "../hub/types";
import { useMachines } from "../machines/engines";
import { fakeNative, foldersTransport, machine, noEngines, withEngine } from "../machines/testing";
import { sessionOf } from "../memory/testing";
import { DEFAULT_HOST, useHost } from "../shell/host";
import { MachineHandoffDialog } from "./MachineHandoff";
import { handOnTo, useMachineHandoff } from "./machineStore";
import { previewOf } from "./testing";

vi.mock("@tauri-apps/plugin-notification", () => ({}));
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
