import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Agent } from "../chat/types";
import { invoke, loadSettings, saveSettings, type Settings } from "../platform";

vi.mock("../platform", async (original) => ({
  ...(await original<typeof import("../platform")>()),
  loadSettings: vi.fn(),
  saveSettings: vi.fn(() => Promise.resolve()),
  invoke: vi.fn(() => Promise.resolve(null)),
}));
vi.mock("../restore/boot", () => ({ deskState: { get: () => undefined, set: () => undefined, remove: () => undefined } }));

const { useSettings } = await import("../settings/store");
const { useDesk } = await import("../hub/store");
const { AgentAlarms, playsOut } = await import("./AgentAlarms");
const { raise, resetAlarms, snooze, useAlarms } = await import("./store");
const { ringing } = await import("./alarm");

const ada = { hubId: "dw", id: "ada", name: "Ada" } as Agent;
const older = { theme: "system", voice: false, voiceEngine: "cascade" } as Partial<Settings> as Settings;
const saved = () => vi.mocked(saveSettings).mock.lastCall![0].agentAlarms;
const radio = (group: string, name: string) => within(screen.getByRole("radiogroup", { name: group })).getByRole("radio", { name });
const picked = (group: string) => {
  const on = within(screen.getByRole("radiogroup", { name: group })).getByRole("radio", { checked: true });
  return on.getAttribute("aria-label") ?? on.textContent;
};

beforeEach(async () => {
  resetAlarms();
  useDesk.setState({ detached: false });
  vi.mocked(loadSettings).mockResolvedValue({ ...older, agentAlarms: { "dw/ada": { position: "center", sound: "loud" } as never } });
  await useSettings.getState().load();
});

afterEach(cleanup);

describe("an agent's Reminders settings", () => {
  it("shows the agent's own way over Desk's, keeping only what this Desk can ring", () => {
    expect(useSettings.getState().agentAlarms).toEqual({ "dw/ada": { position: "center" } });
    render(<AgentAlarms agent={ada} />);
    expect(screen.getByRole("switch", { name: /Pop up Ada’s reminders/ }).getAttribute("aria-checked")).toBe("true");
    expect(picked("Where it pops up")).toBe("Middle");
    expect(picked("Size")).toBe("Regular");
    expect((screen.getByRole("combobox", { name: "On which screen" }) as HTMLSelectElement).value).toBe("desk");
    expect(picked("What you hear")).toBe("Alarm only");
    expect(picked("Keep ringing for")).toBe("1 min");
    expect(picked("Snooze for")).toBe("5 min");
    expect(screen.getByRole("group", { name: "Snoozes allowed" }).textContent).toContain("3");
  });

  it("saves each choice as the agent's own", () => {
    render(<AgentAlarms agent={ada} />);
    fireEvent.click(radio("Where it pops up", "Bottom left"));
    fireEvent.click(radio("Size", "Large"));
    fireEvent.change(screen.getByRole("combobox", { name: "On which screen" }), { target: { value: "every" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "Show over full-screen apps" }));
    fireEvent.click(radio("What you hear", "Alarm, then Ada says it"));
    fireEvent.click(radio("Ada’s alarm sound", "Klaxon: Hard to ignore"));
    fireEvent.change(screen.getByRole("combobox", { name: "What Ada says" }), { target: { value: "title_and_note" } });
    fireEvent.click(radio("Keep ringing for", "5 min"));
    fireEvent.click(screen.getByRole("checkbox", { name: "Start soft and get louder" }));
    fireEvent.click(radio("Snooze for", "15 min"));
    fireEvent.click(screen.getByRole("button", { name: "Fewer snoozes" }));
    expect(saved()).toEqual({
      "dw/ada": {
        position: "bottom_left",
        size: "large",
        screen: "every",
        overFullScreen: true,
        sound: "tone_then_voice",
        tone: "klaxon",
        says: "title_and_note",
        repeatMinutes: 5,
        louder: true,
        snoozeMinutes: 15,
        snoozes: 2,
      },
    });
  });

  it("lets you hear each sound, and keeps snoozes within none and nine", () => {
    vi.mocked(loadSettings).mockResolvedValue({ ...older, agentAlarms: { "dw/ada": { snoozes: 9 } } });
    return useSettings
      .getState()
      .load()
      .then(() => {
        render(<AgentAlarms agent={ada} />);
        fireEvent.click(screen.getByRole("button", { name: "Play Tide" }));
        expect(invoke).toHaveBeenLastCalledWith("voice_alarm", expect.objectContaining({ tone: "tide", gain: 1 }));
        expect((screen.getByRole("button", { name: "More snoozes" }) as HTMLButtonElement).disabled).toBe(true);
      });
  });

  it("hides the sounds where none is heard, the words where no voice is, and everything but the switch when off", () => {
    render(<AgentAlarms agent={ada} />);
    expect(screen.queryByRole("combobox", { name: "What Ada says" })).toBeNull();
    fireEvent.click(radio("What you hear", "Ada says it"));
    expect(screen.queryByRole("radiogroup", { name: "Ada’s alarm sound" })).toBeNull();
    expect(screen.getByRole("combobox", { name: "What Ada says" })).toBeTruthy();
    fireEvent.click(screen.getByRole("switch", { name: /Pop up Ada’s reminders/ }));
    expect(saved()?.["dw/ada"]).toMatchObject({ ring: false });
    expect(screen.queryByRole("radiogroup", { name: "Where it pops up" })).toBeNull();
  });

  it("tries one now, as one of the agent's own would, whose snooze lasts seconds", () => {
    render(<AgentAlarms agent={ada} />);
    fireEvent.click(screen.getByRole("button", { name: "Try it now" }));
    const [r] = useAlarms.getState().ringing;
    expect(r).toMatchObject({ agent: "Ada", position: "center", trial: true, say: "A test reminder" });
    snooze(r!.id);
    expect(useAlarms.getState().snoozed[0]!.due - Date.now()).toBeLessThanOrEqual(4_000);
  });

  it("lists the agent's snoozed reminders, focus going to its Reminders heading once the last is dismissed", () => {
    raise(ringing({}, { id: "dw/ada/m1", kind: "reminder", agent: "Ada", agentKey: "dw/ada", text: "\u{1f514} Reminder: Stretch", alarm: { name: "Stretch" } }, Date.now())!);
    snooze("dw/ada/m1");
    render(<AgentAlarms agent={ada} />);
    const dismissIt = screen.getByRole("button", { name: "Dismiss “Stretch”" });
    act(() => dismissIt.focus());
    fireEvent.click(dismissIt);
    expect(useAlarms.getState().snoozed).toEqual([]);
    expect(screen.queryByText("Snoozed")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Reminders" }));
  });

  it("goes back to ringing as Desk does, forgetting the agent's own", () => {
    render(<AgentAlarms agent={ada} />);
    fireEvent.click(screen.getByRole("button", { name: "Ring as Desk does" }));
    expect(saved()).toEqual({});
    expect(screen.queryByRole("button", { name: "Ring as Desk does" })).toBeNull();
  });
});

describe("how it plays out", () => {
  it("pops up, comes back after each snooze, and rings the last time with Dismiss only", () => {
    expect(playsOut({ snoozes: 2, snoozeMinutes: 10 }).map((s) => [s.when, s.what])).toEqual([
      ["When it fires", "Pops up · 2 snoozes left"],
      ["+10 min", "Back · 1 left"],
      ["+20 min", "Back · no snoozes left, Dismiss only"],
    ]);
    expect(playsOut({ snoozes: 0, snoozeMinutes: 10 }).map((s) => s.what)).toEqual(["Pops up", "No Snooze button: Dismiss only"]);
  });
});
