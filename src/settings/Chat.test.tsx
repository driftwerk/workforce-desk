import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadSettings, saveSettings, type Settings } from "../platform";
import { Chat } from "./Chat";
import { useSettings } from "./store";
import { useChat } from "../chat/store";
import { useOverview } from "../overview/store";
import { useBossUpdatesOf } from "../rooms/bossState";
import { setUpdatesShown } from "../crew/updatesShown";
import { openAgent } from "../rooms/AgentPanel";

vi.mock("../rooms/AgentPanel", () => ({ openAgent: vi.fn() }));
vi.mock("../crew/updatesShown", () => ({ setUpdatesShown: vi.fn() }));
vi.mock("../rooms/bossState", async (orig) => {
  const m = await orig<typeof import("../rooms/bossState")>();
  return { ...m, useBossUpdates: (key: string | null) => m.useBossUpdatesOf((s) => (key ? s[key] : undefined)) };
});
vi.mock("../platform", async (orig) => ({ ...(await orig<typeof import("../platform")>()), loadSettings: vi.fn(), saveSettings: vi.fn(() => Promise.resolve()) }));

const older = { theme: "system", voice: false, voiceEngine: "cascade" } as Partial<Settings> as Settings;

afterEach(cleanup);

describe("Settings → Chat", () => {
  it("turns emoticons into emoji unless turned off, older settings files included, and saves the choice", async () => {
    vi.mocked(loadSettings).mockResolvedValue(older);
    await useSettings.getState().load();
    expect(useSettings.getState().emoticons).toBe(true);
    render(<Chat />);
    const toggle = screen.getByRole("switch", { name: /Turn emoticons into emoji as you type/ });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(toggle);
    expect(useSettings.getState().emoticons).toBe(false);
    expect(vi.mocked(saveSettings).mock.lastCall![0]).toMatchObject({ emoticons: false });
    vi.mocked(loadSettings).mockResolvedValue({ ...older, emoticons: false });
    await useSettings.getState().load();
    expect(useSettings.getState().emoticons).toBe(false);
  });

  it("chooses what shows while agents work: Normal unless changed, and saved", async () => {
    vi.mocked(loadSettings).mockResolvedValue(older);
    await useSettings.getState().load();
    expect(useSettings.getState().chatActivity).toBe("normal");
    render(<Chat />);
    const group = screen.getByRole("radiogroup", { name: "Activity while agents work" });
    expect(screen.getByRole("radio", { name: "Normal (default)" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("radio", { name: "Quiet" }));
    expect(useSettings.getState().chatActivity).toBe("quiet");
    expect(vi.mocked(saveSettings).mock.lastCall![0]).toMatchObject({ chatActivity: "quiet" });
    fireEvent.click(screen.getByRole("radio", { name: "Everything" }));
    expect(useSettings.getState().chatActivity).toBe("everything");
    expect(group.querySelectorAll("[role='radio']")).toHaveLength(3);
    vi.mocked(loadSettings).mockResolvedValue({ ...older, chatActivity: "loud" as Settings["chatActivity"] });
    await useSettings.getState().load();
    expect(useSettings.getState().chatActivity).toBe("normal");
  });

  it("points to the boss's own Updates for its working notes, saying what they are, rather than choosing them here", async () => {
    vi.mocked(loadSettings).mockResolvedValue(older);
    await useSettings.getState().load();
    const { rerender } = render(<Chat />);
    expect(screen.queryByRole("button", { name: /Updates/ })).toBeNull();
    act(() => {
      useChat.setState({
        hubs: [{ id: "local", label: "This computer", url: "http://127.0.0.1:1", local: true, revision: "t" }],
        roster: [{ hubId: "local", id: "desk", name: "Desk", model: null, provider: null, isDefault: true }],
      });
      useOverview.setState({ manager: { agentId: "desk", level: "act" } });
      useBossUpdatesOf.setState({ "local/desk": { settings: { working_notes: "important" }, preset: null, options: ["working_notes"], nextRoundup: null, held: { roundup: 0, kept: 0, needsYou: 0 }, quietNow: false, store: "config" } });
    });
    rerender(<Chat />);
    expect(screen.getByText(/Desk: Important only/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open Desk’s Updates ›" }));
    expect(setUpdatesShown).toHaveBeenCalledWith("local/desk", true);
    expect(openAgent).toHaveBeenCalledWith("local/desk");
  });
});
