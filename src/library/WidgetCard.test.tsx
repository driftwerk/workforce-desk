import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HubAccount } from "../chat/types";
import type { FeedRead } from "./api";

vi.mock("../restore/boot", () => ({ deskState: { get: () => undefined, set: () => undefined, remove: () => undefined } }));
vi.mock("../shell/links", () => ({ openLink: vi.fn() }));
const answer = vi.hoisted(() => ({ read: (id: string): unknown => ({ id }) }));
vi.mock("../hub/client", async (original) => ({
  ...(await original<typeof import("../hub/client")>()),
  hubCall: vi.fn(async (_hub: unknown, _method: string, _path: string, body: { feeds: { id: string }[] }) => ({
    feeds: body.feeds.map(({ id }) => answer.read(id)),
    missing: [],
  })),
}));

const { useChat } = await import("../chat/store");
const { openLink } = await import("../shell/links");
const { resetFeeds } = await import("./feeds");
const { WidgetCard } = await import("./WidgetCard");

const FEED = "d980b11e-0000-4000-8000-000000000007";
const team = { id: "team", url: "http://team", label: "Team", local: false, revision: "t" } as HubAccount;
const LOG = {
  parts: [{ feed: FEED, view: { kind: "log", at: "at", text: "text", who: "who", link: "link" } }],
};
const read = (over: Partial<FeedRead>): FeedRead => ({
  id: FEED,
  frame: null,
  rows: 0,
  fingerprint: "fp",
  error: null,
  fetched_at: "2026-12-23T09:10:00Z",
  refreshing: false,
  sealed: false,
  ...over,
});

beforeEach(() => {
  resetFeeds();
  useChat.setState({ hubs: [team] });
});
afterEach(() => {
  cleanup();
  resetFeeds();
  vi.mocked(openLink).mockClear();
});

describe("a widget's card", () => {
  it("opens an entry's link as this computer opens that hub's", async () => {
    const at = new Date().toISOString();
    answer.read = () =>
      read({
        frame: {
          columns: ["at", "who", "text", "link"].map((key) => ({ key, label: key, type: key === "at" ? ("date" as const) : ("text" as const) })),
          rows: [[at, "Scout", "asked to deploy", "desk://agent/scout"]],
        },
        rows: 1,
      });
    render(<WidgetCard hubId="team" spec={LOG} name="Activity log" source="Team" />);
    fireEvent.click(await screen.findByRole("button", { name: /asked to deploy/ }));
    expect(openLink).toHaveBeenCalledWith("desk://agent/team/scout");
  });

  it("says why when no feed has data, never that it's waiting", async () => {
    answer.read = () => read({ error: "Activity is kept for the person whose Desk this hub is." });
    render(<WidgetCard hubId="team" spec={LOG} name="Activity log" source="Team" />);
    expect(await screen.findByText("Activity is kept for the person whose Desk this hub is.")).not.toBeNull();
    expect(screen.queryByText("Waiting for its data…")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
  });
});
