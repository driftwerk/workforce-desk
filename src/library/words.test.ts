import { describe, expect, it } from "vitest";
import { clock } from "../floor/time";
import type { FeedState } from "./feeds";
import { deleteEffect, feedLine, ownAsk, refreshText, sourceOf, span, statusOf, usedByText, usedShort, wireRow } from "./words";

const NAMED = (hub: string) => (hub === "team-example-com" ? "Team" : hub);

const FEED: FeedState = {
  frame: { columns: [], rows: [] },
  rows: 0,
  fingerprint: "fp",
  error: null,
  grant: null,
  fetched_at: "2026-12-22T13:47:00Z",
  refreshing: false,
  sealed: false,
  missing: false,
  movedBy: [],
};

describe("the Library's words", () => {
  it("say a status, with draft changes when the latest is newer than what's published", () => {
    expect(statusOf({ status: "draft", version: 1, published: null })).toEqual({ text: "Draft", tone: "working" });
    expect(statusOf({ status: "published", version: 2, published: 2 })).toEqual({ text: "Published", tone: "done" });
    expect(statusOf({ status: "published", version: 3, published: 2 }).text).toBe("Published, with draft changes");
  });

  it("say what the workspace comes with, which is never published again", () => {
    const builtin = { status: "published", version: 1, published: 1, builtin: true } as const;
    expect(statusOf(builtin)).toEqual({ text: "Built in", tone: "done" });
    expect(wireRow({ kind: "stream", stream: "plans" }, (id) => id)).toEqual({ name: "This workspace’s own: your plans’ usage", how: "live, as whoever looks" });
    expect(wireRow({ kind: "feed", id: "f", name: "Plan usage", tool: null, refresh: null, stream: "plans" }, (id) => id)).toEqual({
      name: "Feed: Plan usage",
      how: "this workspace · live, as whoever looks",
    });
    expect(sourceOf([{ kind: "stream", stream: "sessions" }])).toBe("this workspace");
    expect(sourceOf([{ kind: "feed", id: "a", name: "A", tool: null, refresh: null, stream: "needs" }, { kind: "feed", id: "b", name: "B", tool: "x.y", refresh: null }])).toBe("this workspace + x.y");
    expect(ownAsk({ kind: "widget", name: "Needs you" }, "DW")).toContain("of my own in my Library on DW, made from “Needs you”");
  });

  it("say how often a feed is fetched", () => {
    expect([span(1), span(15), span(60), span(900), span(3600), span(7200), span(86_400), span(90)]).toEqual([
      "second",
      "15 seconds",
      "minute",
      "15 minutes",
      "hour",
      "2 hours",
      "day",
      "90 seconds",
    ]);
    expect(refreshText({ mode: "live", every_secs: 15 })).toBe("live, every 15 seconds");
    expect(refreshText({ mode: "every", every_secs: 3600 })).toBe("every hour");
    expect(refreshText({ mode: "on_open", max_age_secs: 300 })).toBe("when opened, if older than 5 minutes");
  });

  it("say what an item is wired to, never an id", () => {
    expect(wireRow({ kind: "tool", tool: "datadog.metrics_query", refresh: { mode: "every", every_secs: 3600 } }, NAMED)).toEqual({
      name: "Reads with datadog.metrics_query",
      how: "every hour",
    });
    expect(wireRow({ kind: "feed", id: "f1", name: "Invoices", tool: "accounts.invoices", refresh: { mode: "live", every_secs: 15 }, input: "invoices" }, NAMED)).toEqual({
      name: "Input “invoices”: Feed: Invoices",
      how: "accounts.invoices · live, every 15 seconds",
    });
    expect(wireRow({ kind: "feed", id: "f1", name: null, tool: null, refresh: null }, NAMED)).toEqual({ name: "A feed that was removed from the Library", how: "" });
    expect(wireRow({ kind: "linked", hub: "team-example-com", feed: "f9" }, NAMED)).toEqual({ name: "Shows a feed on Team", how: "read there by Desk, as you" });
    expect(wireRow({ kind: "feed", id: "f2", name: "Stages", tool: null, refresh: null, linked: { hub: "team-example-com", feed: "f9" } }, NAMED)).toEqual({
      name: "Feed: Stages",
      how: "linked from Team",
    });
    expect(wireRow({ kind: "action", name: "explain", label: "Explain", tool: "bank.explain", for: "picked", undo: "bank.unexplain" }, NAMED)).toEqual({
      name: "Action: Explain",
      how: "bank.explain · undone with bank.unexplain",
    });
    expect(wireRow({ kind: "action", name: "pay", label: "Pay", tool: "bank.pay", for: "row", undo: null }, NAMED).how).toBe("bank.pay · can’t be undone");
    expect(sourceOf([{ kind: "feed", id: "a", name: "A", tool: "x.y", refresh: null }, { kind: "action", name: "p", label: "P", tool: "bank.pay", for: "none", undo: null }])).toBe("x.y");
    expect(sourceOf([{ kind: "feed", id: "a", name: "A", tool: "x.y", refresh: null }, { kind: "feed", id: "b", name: "B", tool: "x.y", refresh: null }, { kind: "feed", id: "c", name: null, tool: null, refresh: null }])).toBe("x.y");
  });

  it("say where an item is used", () => {
    const used = [
      { id: "a", kind: "widget" as const, name: "A" },
      { id: "b", kind: "app" as const, name: "B" },
    ];
    expect(usedByText({ kind: "feed", used_by: used })).toBe("Shown by 1 widget and 1 app: A, B");
    expect(usedByText({ kind: "feed", used_by: [] })).toBe("No widget shows it yet");
    expect(usedByText({ kind: "widget", used_by: [] })).toBe("Not on a dashboard yet");
    expect(usedShort({ kind: "feed", used_by: used.slice(0, 1) })).toBe("shown by 1 widget");
    expect(usedShort({ kind: "widget", used_by: [] })).toBe("not on a dashboard yet");
    const boards = [
      { id: "d1", kind: "dashboard" as const, name: "Money" },
      { id: "d2", kind: "dashboard" as const, name: "Work" },
    ];
    expect(usedByText({ kind: "widget", used_by: boards })).toBe("On 2 dashboards: Money, Work");
    expect(usedShort({ kind: "app", used_by: boards.slice(0, 1) })).toBe("on 1 dashboard");
  });

  it("say what else a delete does", () => {
    expect(deleteEffect({ kind: "widget", used_by: [] })).toBe("");
    expect(deleteEffect({ kind: "feed", used_by: [{ id: "a", kind: "widget", name: "A" }] })).toBe(", and the widgets that show it lose their data");
    expect(deleteEffect({ kind: "widget", used_by: [{ id: "d1", kind: "dashboard", name: "Money" }] })).toBe(", and 1 dashboard will say it was removed");
  });

  it("say how a feed's data stands", () => {
    const had = `Showing what it had at ${clock(FEED.fetched_at!)}.`;
    expect(feedLine(FEED, null)).toBeNull();
    expect(feedLine(undefined, null)).toBeNull();
    expect(feedLine({ ...FEED, refreshing: true }, null)).toBe("Fetching…");
    expect(feedLine({ ...FEED, error: "Datadog said the query is wrong" }, null)).toBe(`Datadog said the query is wrong. ${had}`);
    expect(feedLine({ ...FEED, error: "Datadog said no.", frame: null }, null)).toBe("Datadog said no.");
    expect(feedLine(FEED, "the team hub")).toBe(`Can’t reach the team hub right now. ${had}`);
    expect(feedLine(undefined, "the team hub")).toBe("Can’t reach the team hub right now.");
    expect(feedLine({ ...FEED, sealed: true }, null)).toBe("Only you can see this; it reads your own data.");
    expect(feedLine({ ...FEED, missing: true }, null)).toBe("This feed was removed from the Library.");
  });
});
