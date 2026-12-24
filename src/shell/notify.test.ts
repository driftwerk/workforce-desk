import { describe, expect, it, vi } from "vitest";
import { useSettings } from "../settings/store";
import type { Session } from "../hub/types";
import { notificationFor } from "./notify";

vi.mock("@tauri-apps/plugin-notification", () => ({}));

const s = (state: Session["state"], extra: Partial<Session> = {}): Session => ({
  id: "1",
  engine: "claude",
  name: "auth-fix",
  goal: "fix the race",
  cwd: "/r",
  branch: null,
  origin: "desk",
  state,
  live: true,
  cliSessionId: "c",
  lastPrompt: null,
  lastReply: null,
  currentTool: null,
  pending: null,
  approvals: "desk",
  createdAt: "",
  updatedAt: "",
  ...extra,
});

describe("notificationFor", () => {
  it("tells you nothing of what a session's boss has", () => {
    expect(notificationFor("working", s("blocked", { bossHas: "Desk" }))).toBeNull();
    expect(notificationFor("working", s("asking", { bossHas: "Desk" }))).toBeNull();
    // Unbossed, as always.
    expect(notificationFor("working", s("blocked"))?.title).toBe("auth-fix needs you");
  });

  it("tells you when a session needs you or finishes", () => {
    expect(notificationFor("working", s("blocked"))?.title).toBe("auth-fix needs you");
    expect(notificationFor("working", s("done", { lastReply: "Tests pass.\nmore" }))).toEqual({
      title: "auth-fix is done",
      body: "Tests pass.",
    });
  });

  it("tells you at once that a starting session waits for you to trust its folder", () => {
    const trust = { id: "p", tool: "Trust", detail: "/home/person/dev/infra", since: "", answerable: false, why: "Waiting for you to trust this folder" };
    expect(notificationFor("starting", s("blocked", { pending: trust }))).toEqual({
      title: "auth-fix is waiting for you to trust /home/person/dev/infra",
      body: "Open it to answer in its terminal.",
    });
    const other = { ...trust, tool: "Dialog", detail: "Apply these settings?", why: "Waiting for you to answer in its terminal" };
    expect(notificationFor("starting", s("blocked", { pending: other }))).toEqual({
      title: "auth-fix is waiting for you in its terminal",
      body: "Apply these settings?",
    });
    expect(notificationFor("starting", s("blocked", { pending: trust, bossHas: "Desk" }))).toBeNull();
  });

  it("stays quiet otherwise", () => {
    expect(notificationFor(undefined, s("blocked"))).toBeNull();
    expect(notificationFor("blocked", s("blocked"))).toBeNull();
    expect(notificationFor("idle", s("done"))).toBeNull();
    expect(notificationFor("blocked", s("working"))).toBeNull();
  });
});

describe("a session you've named in Desk", () => {
  it("is notified by that name", () => {
    useSettings.setState({ sessionNames: { "1": "race fix" } });
    expect(notificationFor("working", s("blocked"))?.title).toBe("race fix needs you");
    useSettings.setState({ sessionNames: {} });
  });
});
