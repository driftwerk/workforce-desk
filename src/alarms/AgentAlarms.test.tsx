import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Agent } from "../chat/types";
import { loadSettings, saveSettings, type Settings } from "../platform";

vi.mock("../platform", async (original) => ({
  ...(await original<typeof import("../platform")>()),
  loadSettings: vi.fn(),
  saveSettings: vi.fn(() => Promise.resolve()),
}));
vi.mock("../restore/boot", () => ({ deskState: { get: () => undefined, set: () => undefined, remove: () => undefined } }));

const { useSettings } = await import("../settings/store");
const { useDesk } = await import("../hub/store");
const { AgentAlarms } = await import("./AgentAlarms");
const { resetAlarms, useAlarms } = await import("./store");

const ada = { hubId: "dw", id: "ada", name: "Ada" } as Agent;
const older = { theme: "system", voice: false, voiceEngine: "cascade" } as Partial<Settings> as Settings;
const saved = () => vi.mocked(saveSettings).mock.lastCall![0].agentAlarms;

beforeEach(async () => {
  resetAlarms();
  useDesk.setState({ detached: false });
  vi.mocked(loadSettings).mockResolvedValue({ ...older, agentAlarms: { "dw/ada": { position: "center", sound: "loud" } as never } });
  await useSettings.getState().load();
});

afterEach(cleanup);

describe("an agent's reminders and alarms", () => {
  it("shows the agent's own way over Desk's, keeping only what this Desk can ring", () => {
    expect(useSettings.getState().agentAlarms).toEqual({ "dw/ada": { position: "center" } });
    render(<AgentAlarms agent={ada} />);
    expect(screen.getByRole("switch", { name: /Ring for their reminders/ }).getAttribute("aria-checked")).toBe("true");
    expect((screen.getByRole("combobox", { name: "Where the popup shows" }) as HTMLSelectElement).value).toBe("center");
    expect((screen.getByRole("combobox", { name: "What you hear" }) as HTMLSelectElement).value).toBe("tone");
    expect((screen.getByRole("spinbutton", { name: /^Snoozes allowed/ }) as HTMLInputElement).value).toBe("3");
  });

  it("saves each change as the agent's own, and never a number it can't ring", () => {
    render(<AgentAlarms agent={ada} />);
    fireEvent.change(screen.getByRole("combobox", { name: "What you hear" }), { target: { value: "tone_then_voice" } });
    fireEvent.change(screen.getByRole("spinbutton", { name: /Keeps sounding for/ }), { target: { value: "5" } });
    fireEvent.change(screen.getByRole("spinbutton", { name: /^Snoozes allowed/ }), { target: { value: "99" } });
    expect(saved()).toEqual({ "dw/ada": { position: "center", sound: "tone_then_voice", repeatMinutes: 5 } });
  });

  it("hides the tone where none is heard, and everything but the switch when it doesn't ring", () => {
    render(<AgentAlarms agent={ada} />);
    fireEvent.change(screen.getByRole("combobox", { name: "What you hear" }), { target: { value: "voice" } });
    expect(screen.queryByRole("combobox", { name: "Alarm tone" })).toBeNull();
    fireEvent.click(screen.getByRole("switch", { name: /Ring for their reminders/ }));
    expect(saved()?.["dw/ada"]).toMatchObject({ ring: false });
    expect(screen.queryByRole("combobox", { name: "Where the popup shows" })).toBeNull();
  });

  it("rings one now to try, as one of the agent's own would", () => {
    render(<AgentAlarms agent={ada} />);
    fireEvent.click(screen.getByRole("button", { name: "Try it" }));
    expect(useAlarms.getState().ringing).toEqual([expect.objectContaining({ agent: "Ada", position: "center", say: "This is how Ada’s reminders ring." })]);
  });

  it("goes back to ringing as Desk does, forgetting the agent's own", () => {
    render(<AgentAlarms agent={ada} />);
    fireEvent.click(screen.getByRole("button", { name: "Ring as Desk does" }));
    expect(saved()).toEqual({});
    expect(screen.queryByRole("button", { name: "Ring as Desk does" })).toBeNull();
  });
});
