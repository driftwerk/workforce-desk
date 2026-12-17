import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Agent, HubAccount } from "../chat/types";
import { loadSettings, type Settings } from "../platform";
import type { ReminderWire } from "./reminders";

vi.mock("../platform", async (original) => ({
  ...(await original<typeof import("../platform")>()),
  loadSettings: vi.fn(),
  saveSettings: vi.fn(() => Promise.resolve()),
  invoke: vi.fn(() => Promise.resolve(null)),
}));
vi.mock("../restore/boot", () => ({ deskState: { get: () => undefined, set: () => undefined, remove: () => undefined } }));
vi.mock("./reminders", async (original) => ({
  ...(await original<typeof import("./reminders")>()),
  createReminder: vi.fn(() => Promise.resolve({})),
  editReminder: vi.fn(() => Promise.resolve({})),
  deleteReminder: vi.fn(() => Promise.resolve({})),
  listJobs: vi.fn(() => Promise.resolve([{ id: "nightly", name: "Nightly backup" }])),
}));

const { useSettings } = await import("../settings/store");
const { useChat } = await import("../chat/store");
const { ReminderForm } = await import("./ReminderForm");
const { createReminder, deleteReminder, editReminder } = await import("./reminders");
const { resetAlarms, useAlarms } = await import("./store");

const hub = { id: "dw", label: "Driftwerk", url: "https://hub.example", local: true, revision: "1" } as HubAccount;
const ada = { hubId: "dw", id: "ada", name: "Ada" } as Agent;
const bo = { hubId: "dw", id: "bo", name: "Bo" } as Agent;
const older = { theme: "system", voice: false, voiceEngine: "cascade" } as Partial<Settings> as Settings;
const onSaved = vi.fn();
const onClose = vi.fn();

const row = (label: string) => screen.getByRole("group", { name: label });
const sent = (call: typeof createReminder | typeof editReminder) => vi.mocked(call).mock.lastCall!.at(-1) as Record<string, unknown>;

const saved: ReminderWire = {
  id: "r1",
  name: "Render the video",
  message: "Render the video\nIn 4K.",
  enabled: true,
  next_run: "2099-12-16T17:25:00Z",
  reminder: { starts: "2099-12-16T17:30:00", timezone: "Europe/London", early_minutes: 5, repeat: { kind: "weekdays" } },
  alarm: { snoozes: 1 },
};

beforeEach(async () => {
  vi.clearAllMocks();
  resetAlarms();
  useChat.setState({ hubs: [hub], roster: [ada, bo] });
  vi.mocked(loadSettings).mockResolvedValue({ ...older, agentAlarms: { "dw/ada": { position: "bottom_left", snoozes: 3 }, "dw/bo": { size: "large" } } });
  await useSettings.getState().load();
});

afterEach(cleanup);

describe("the reminder form", () => {
  it("makes a reminder for the chosen agent, on its terms, ringing as that agent does", async () => {
    render(<ReminderForm agent={ada} onClose={onClose} onSaved={onSaved} />);
    fireEvent.change(screen.getByLabelText("Whose reminder"), { target: { value: "dw/bo" } });
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Stand-up" } });
    fireEvent.change(screen.getByLabelText("Note"), { target: { value: "Bring the numbers." } });
    fireEvent.change(screen.getByLabelText("Starts"), { target: { value: "2099-01-05" } });
    fireEvent.change(screen.getByLabelText("At"), { target: { value: "09:30" } });
    fireEvent.change(screen.getByLabelText("Go off"), { target: { value: "15" } });
    fireEvent.click(within(screen.getByRole("radiogroup", { name: "Repeats" })).getByRole("radio", { name: "Weekdays" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith([bo]));
    expect(vi.mocked(createReminder).mock.lastCall![1]).toBe("bo");
    expect(sent(createReminder)).toMatchObject({
      title: "Stand-up",
      note: "Bring the numbers.",
      starts: "2099-01-05T09:30:00",
      early_minutes: 15,
      repeat: { kind: "weekdays" },
      alarm: {},
    });
  });

  it("shows each setting as the agent's, changes it for this one alone, and puts it back", async () => {
    render(<ReminderForm agent={ada} onClose={onClose} onSaved={onSaved} />);
    const popsUp = row("Pops up");
    expect(popsUp.textContent).toContain("Bottom left");
    expect(popsUp.textContent).toContain("Ada’s");
    expect(row("Snoozes allowed").textContent).toContain("3");
    expect(screen.getByText("Follows Ada’s reminder settings.")).toBeTruthy();

    fireEvent.click(within(popsUp).getByRole("button", { name: "Change" }));
    fireEvent.change(within(popsUp).getByRole("combobox", { name: "Pops up, for this reminder" }), { target: { value: "center" } });
    expect(popsUp.textContent).toContain("Just this one");
    expect(screen.getByText("1 setting changed for this reminder. The rest follow Ada’s settings.")).toBeTruthy();

    fireEvent.click(within(row("Keeps ringing")).getByRole("button", { name: "Change" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Keeps ringing, for this reminder" }), { target: { value: "0" } });
    fireEvent.click(within(row("Snoozes allowed")).getByRole("button", { name: "Change" }));
    fireEvent.click(within(row("Snoozes allowed")).getByRole("button", { name: "Use Ada’s" }));
    expect(row("Snoozes allowed").textContent).toContain("Ada’s");

    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Render" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(sent(createReminder).alarm).toEqual({ position: "center", repeat_minutes: 0 });
    // The agent's own settings are as they were.
    expect(useSettings.getState().agentAlarms["dw/ada"]).toEqual({ position: "bottom_left", snoozes: 3 });
  });

  it("asks what the agent says once it is said aloud, and tries it as it will ring", () => {
    render(<ReminderForm agent={ada} onClose={onClose} onSaved={onSaved} />);
    expect(screen.queryByLabelText(/What Ada says/)).toBeNull();
    fireEvent.click(within(row("You hear")).getByRole("button", { name: "Change" }));
    fireEvent.change(screen.getByRole("combobox", { name: "You hear, for this reminder" }), { target: { value: "voice" } });
    fireEvent.change(screen.getByLabelText(/What Ada says/), { target: { value: "Time to render." } });
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Render" } });
    fireEvent.click(screen.getByRole("button", { name: /Try it/ }));
    const [r] = useAlarms.getState().ringing;
    expect(r).toMatchObject({ agent: "Ada", position: "bottom_left", sound: "voice", say: "Time to render.", trial: true });
  });

  it("follows a scheduled job, with no time of its own", async () => {
    render(<ReminderForm agent={ada} onClose={onClose} onSaved={onSaved} />);
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Check the backup" } });
    fireEvent.click(within(screen.getByRole("radiogroup", { name: "Repeats" })).getByRole("radio", { name: "When a job finishes" }));
    expect(screen.queryByLabelText("Go off")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/scheduled job/);
    await screen.findByRole("option", { name: "Nightly backup" });
    fireEvent.change(screen.getByLabelText("When this scheduled job finishes"), { target: { value: "nightly" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(sent(createReminder).repeat).toEqual({ kind: "after_job", job: "nightly" });
  });

  it("edits a reminder in place, and deletes it", async () => {
    render(<ReminderForm agent={ada} editing={saved} onClose={onClose} onSaved={onSaved} />);
    expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("Render the video");
    expect((screen.getByLabelText("Go off") as HTMLSelectElement).value).toBe("5");
    expect(row("Snoozes allowed").textContent).toContain("Just this one");
    fireEvent.change(screen.getByLabelText("At"), { target: { value: "18:00" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith([ada]));
    expect(vi.mocked(editReminder).mock.lastCall!.slice(1, 3)).toEqual(["ada", "r1"]);
    expect(sent(editReminder)).toMatchObject({ starts: "2099-12-16T18:00:00", alarm: { snoozes: 1 } });

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(deleteReminder).toHaveBeenCalledWith(hub, "ada", "r1"));
  });

  it("moves a reminder to another agent: made with them, gone from the first", async () => {
    render(<ReminderForm agent={ada} editing={saved} onClose={onClose} onSaved={onSaved} />);
    fireEvent.change(screen.getByLabelText("Whose reminder"), { target: { value: "dw/bo" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith([ada, bo]));
    expect(vi.mocked(createReminder).mock.lastCall![1]).toBe("bo");
    expect(deleteReminder).toHaveBeenCalledWith(hub, "ada", "r1");
    expect(editReminder).not.toHaveBeenCalled();
  });
});
