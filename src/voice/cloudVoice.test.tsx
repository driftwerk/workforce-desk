import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useChat } from "../chat/store";
import { cloudVoiceProblem, failureKey, whoseVoice, type CloudVoiceProblem } from "./cloudVoice";
import { useVoiceStore } from "./store";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve()) }));
const picked = vi.hoisted(() => vi.fn());
vi.mock("../rooms/AgentPanel", () => ({ openAgentSettings: picked }));

import { CloudVoiceNote } from "./CloudVoiceNote";

const robin = (reason: CloudVoiceProblem["reason"], detail = "fish audio speech returned 400 Bad Request: Reference not found"): CloudVoiceProblem => ({
  agent: "local/robin",
  provider: "fish_audio",
  voice: "81ed0d86d52c4e929e67b69d4e4fdfba",
  reason,
  detail,
});
const fixes = { pickVoice: () => undefined, addKey: () => undefined };

afterEach(() => {
  cleanup();
  useVoiceStore.setState({ cloudVoice: null });
});

describe("a cloud voice that couldn't speak", () => {
  it("is said in plain words for each reason, naming whose voice it was", () => {
    const gone = cloudVoiceProblem(robin("gone"), "Robin", fixes);
    expect(gone.plain).toBe("Robin’s Fish Audio voice no longer exists on Fish Audio, so Desk’s own voice read Robin’s reply instead. Pick another voice.");
    expect(gone.fix?.label).toBe("Pick a new voice");
    expect(gone.details).toContain("Reference not found");

    const denied = cloudVoiceProblem(robin("no-access"), "Robin", fixes);
    expect(denied.plain).toContain("Fish Audio won’t let Desk use Robin’s voice: it’s private to another account");
    expect(denied.fix?.label).toBe("Pick a new voice");

    const down = cloudVoiceProblem(robin("unavailable"), "Robin", fixes);
    expect(down.plain).toBe(
      "Fish Audio isn’t serving Robin’s voice right now, so Desk’s own voice read Robin’s reply instead. It may pass, and the voice is tried again on the next reply; if it keeps failing, pick another voice.",
    );
    expect(down.fix?.label).toBe("Pick a new voice");

    expect(cloudVoiceProblem(robin("no-key"), "Robin", fixes).fix?.label).toBe("Add the key");
    for (const p of [gone, denied, down]) expect(p.plain).not.toMatch(/400|403|503|reference_id|fish_audio/);
  });

  it("says the voice without a name when whose it was isn't known", () => {
    expect(cloudVoiceProblem({ ...robin("gone"), agent: null }, null, fixes).plain).toMatch(/^The Fish Audio voice no longer exists/);
  });

  it("is the speaking agent's, else the one agent with that voice", () => {
    const failed = robin("gone");
    const fish = (voice: string) => ({ provider: "fish_audio", voice }) as const;
    expect(whoseVoice(failed, "local/desk", {})).toBe("local/desk");
    expect(whoseVoice(failed, null, { "local/robin": fish(failed.voice!), "local/desk": fish("802e") })).toBe("local/robin");
    expect(whoseVoice(failed, null, { "local/robin": fish(failed.voice!), "local/scout": fish(failed.voice!) })).toBeNull();
    expect(whoseVoice(failed, null, {})).toBeNull();
  });

  it("is one failure per agent, voice and reason", () => {
    expect(failureKey(robin("gone"))).toBe(failureKey(robin("gone", "other words")));
    expect(failureKey(robin("gone"))).not.toBe(failureKey(robin("unavailable")));
    expect(failureKey(robin("gone"))).not.toBe(failureKey({ ...robin("gone"), agent: "local/desk" }));
  });

  it("shows as a note that opens the agent's voice, then goes", () => {
    act(() => useChat.setState({ roster: [{ name: "Robin", id: "robin", hubId: "local" } as never] }));
    act(() => useVoiceStore.setState({ cloudVoice: robin("gone") }));
    render(<CloudVoiceNote />);
    expect(screen.getByRole("alert").textContent).toContain("Fish Audio voice no longer exists on Fish Audio");
    fireEvent.click(screen.getByText("Pick a new voice"));
    expect(picked).toHaveBeenCalledWith("local/robin");
    expect(useVoiceStore.getState().cloudVoice).toBeNull();
  });
});
