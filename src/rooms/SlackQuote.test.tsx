import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage, HubAccount } from "../chat/types";
import { HubError } from "../hub/client";
import type { SlackQuote } from "../hub/slack";

vi.mock("../restore/boot", () => ({ deskState: { get: () => undefined, set: () => undefined, remove: () => undefined } }));
const opened = vi.hoisted(() => [] as string[]);
vi.mock("../platform", async (original) => ({
  ...(await original<typeof import("../platform")>()),
  openUrl: (url: string) => opened.push(url),
}));

const QUOTE = "5a1c2b3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const GONE = "6b2d3c4e-5f6a-4b7c-9d8e-0f1a2b3c4d5e";
const AT = "2026-12-23T10:00:00Z";

const kept: SlackQuote = {
  id: QUOTE,
  team: "T1",
  channel: "C0REL",
  channelName: "release",
  ts: "1766311200.000100",
  author: "Sam",
  text: "Are the notes good to go? I’d like to post them at 3.",
  permalink: "https://acme.slack.com/archives/C0REL/p1766311200000100",
  direct: false,
  mentionsMe: false,
  replies: 2,
};

const asked = vi.hoisted(() => [] as { hub: string; path: string }[]);
const answers = vi.hoisted(() => new Map<string, unknown>());
vi.mock("../hub/client", async (original) => ({
  ...(await original<typeof import("../hub/client")>()),
  hubCall: vi.fn(async (hub: { id: string }, _method: string, path: string) => {
    asked.push({ hub: hub.id, path });
    const answer = answers.get(path);
    if (answer instanceof Error) throw answer;
    if (answer === undefined) throw new (await import("../hub/client")).HubError(404, "That Slack message isn't kept any more");
    return answer;
  }),
}));

const { useChat } = await import("../chat/store");
const { Message } = await import("./Message");
const { whenPosted, whyRead } = await import("./SlackQuote");

const own = { id: "local", url: "http://local", label: "This computer", local: true, revision: "a" } as HubAccount;
const settled = () => act(async () => new Promise((r) => setTimeout(r, 0)));
const said = (content: string): ChatMessage => ({ id: "m1", role: "assistant", content, at: AT, status: "complete", tools: [] });
const shown = (content: string, hub = own.id) =>
  render(<Message message={said(content)} author="Desk" origin={{ hub, agent: "desk" }} onSubmitForm={() => true} />);

beforeEach(() => {
  useChat.setState({ hubs: [own] });
  answers.set(`/api/desk/slack/quotes/${QUOTE}`, kept);
});
afterEach(() => {
  cleanup();
  answers.clear();
  asked.length = 0;
  opened.length = 0;
});

describe("a quoted Slack message", () => {
  it("is drawn from what the hub read, with Open in Slack", async () => {
    shown(`Sam posted about it:\n\n::slack[Sam in #release]{id=${QUOTE}}\n\nWant me to reply?`);
    await settled();
    const card = screen.getByRole("article", { name: "Slack message from Sam" });
    expect(card.textContent).toContain("#release");
    expect(card.textContent).toContain("Are the notes good to go?");
    expect(card.textContent).toContain("2 replies");
    expect(card.textContent).toContain("Read from #release, one of the channels you let agents read.");
    expect(asked).toEqual([{ hub: "local", path: `/api/desk/slack/quotes/${QUOTE}` }]);
    fireEvent.click(screen.getByRole("link", { name: "Open in Slack ↗" }));
    expect(opened).toEqual([kept.permalink]);
  });

  it("never links anywhere but Slack", async () => {
    answers.set(`/api/desk/slack/quotes/${QUOTE}`, { ...kept, permalink: "https://evil.example/archives/C0REL" });
    shown(`::slack[Sam in #release]{id=${QUOTE}}`);
    await settled();
    expect(screen.getByRole("article", { name: "Slack message from Sam" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Open in Slack ↗" })).toBeNull();
  });

  it("says so when it isn't kept any more, or isn't one", async () => {
    shown(`::slack[Sam in #release]{id=${GONE}}`);
    await settled();
    expect(screen.getByText("This Slack message isn’t kept any more.")).toBeTruthy();
    cleanup();
    shown("::slack[Just words]{id=nope}");
    await settled();
    expect(screen.getByText("Just words")).toBeTruthy();
    expect(asked.filter((a) => a.path.includes("nope"))).toEqual([]);
  });

  it("says when the hub couldn't show it", async () => {
    answers.set(`/api/desk/slack/quotes/${QUOTE}`, new HubError(503, "Slack reading isn't running on this hub"));
    shown(`::slack[Sam in #release]{id=${QUOTE}}`);
    await settled();
    expect(screen.getByText(/Desk couldn’t show this Slack message/)).toBeTruthy();
  });

  it("says why an agent could read it", () => {
    expect(whyRead({ ...kept, direct: true })).toBe("Read from your direct messages, which you let agents read.");
    expect(whyRead({ ...kept, mentionsMe: true })).toBe("Read because it mentions you, which you let agents read.");
  });

  it("reads when it was posted as a day and a time", () => {
    const now = new Date(2026, 11, 23, 12, 0);
    expect(whenPosted(new Date(2026, 11, 23, 10, 2), now)).toMatch(/^Today, /);
    expect(whenPosted(new Date(2026, 11, 21, 16, 40), now)).not.toMatch(/^Today/);
  });
});
