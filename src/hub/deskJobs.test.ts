import { afterEach, describe, expect, it, vi } from "vitest";
import type { HubAccount } from "../chat/types";
import { deskCall, HubError } from "./client";
import { takeDeskJobs, type DeskJob } from "./deskJobs";

vi.mock("./client", async (original) => ({
  ...(await original<typeof import("./client")>()),
  deskCall: vi.fn(),
}));

const hub = { id: "local", label: "This computer", url: "http://127.0.0.1:1", local: true, revision: "t" } as HubAccount;
const job: DeskJob<"speed"> = { id: "j 1", kind: "speed", agent: "sarah", session: "dm", input: { change: "slower" }, at: "2026-12-08T09:00:00Z" };

afterEach(() => vi.mocked(deskCall).mockReset());

describe("an agent's calls that Desk does", () => {
  it("are asked for at their path, each answered there, until stopped", async () => {
    let stopped = false;
    vi.mocked(deskCall).mockImplementation(async (_hub, method) => {
      if (method === "GET") {
        if (vi.mocked(deskCall).mock.calls.length > 1) stopped = true;
        return { jobs: [job] };
      }
      return undefined;
    });
    const answer = vi.fn(async () => ({ ok: true, body: { speed: 0.85 } }));
    takeDeskJobs(hub, "/api/me/desk-voice-jobs", answer, () => stopped);
    await vi.waitFor(() => expect(stopped).toBe(true));
    await vi.waitFor(() => expect(answer).toHaveBeenCalledTimes(2));
    expect(answer).toHaveBeenCalledWith("local", job);
    expect(vi.mocked(deskCall).mock.calls.slice(0, 2)).toEqual([
      [hub, "GET", "/api/me/desk-voice-jobs?wait=25"],
      [hub, "POST", "/api/me/desk-voice-jobs/j%201", { ok: true, body: { speed: 0.85 } }],
    ]);
  });

  it("wait long before asking a hub from before them again", async () => {
    vi.useFakeTimers();
    try {
      let stopped = false;
      vi.mocked(deskCall).mockRejectedValue(new HubError(404, "no such route"));
      takeDeskJobs(hub, "/api/me/desk-voice-jobs", vi.fn(), () => stopped);
      await vi.advanceTimersByTimeAsync(9 * 60_000);
      expect(deskCall).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(deskCall).toHaveBeenCalledTimes(2);
      stopped = true;
      await vi.advanceTimersByTimeAsync(10 * 60_000);
    } finally {
      vi.useRealTimers();
    }
  });
});
