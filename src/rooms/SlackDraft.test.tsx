import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HubAccount } from "../chat/types";
import type { SlackDraft } from "../hub/slack";

vi.mock("../restore/boot", () => ({ deskState: { get: () => undefined, set: () => undefined, remove: () => undefined } }));
const opened = vi.hoisted(() => [] as string[]);
vi.mock("../platform", async (original) => ({
  ...(await original<typeof import("../platform")>()),
  openUrl: (url: string) => opened.push(url),
}));

const ID = "7c3e4d5f-6a7b-4c8d-9e0f-1a2b3c4d5e6f";
const AT = "2026-12-23T10:00:00Z";

const held: SlackDraft = {
  id: ID,
  agent: "lattice",
  voice: "person",
  team: "T1",
  workspace: "Acme",
  channel: "C0REL",
  target: "C0REL",
  targetName: "#release",
  direct: false,
  threadTs: "1766311200.000100",
  quote: null,
  text: "The notes are ready.",
  state: "held",
  why: null,
  sentTs: null,
  permalink: null,
  createdAt: AT,
  updatedAt: AT,
};

const asked = vi.hoisted(() => [] as { method: string; path: string; body: unknown }[]);
const answers = vi.hoisted(() => new Map<string, unknown>());
vi.mock("../hub/client", async (original) => ({
  ...(await original<typeof import("../hub/client")>()),
  hubCall: vi.fn(async (_hub: { id: string }, method: string, path: string, body?: unknown) => {
    asked.push({ method, path, body });
    const answer = answers.get(`${method} ${path}`);
    if (answer instanceof Error) throw answer;
    if (answer === undefined) throw new (await import("../hub/client")).HubError(404, "That draft isn't there any more");
    return answer;
  }),
}));

const { HubError } = await import("../hub/client");
const { useChat } = await import("../chat/store");
const { SlackDraftCard, asking, doneLine, draftsMoved, signedAs, whereItGoes } = await import("./SlackDraft");

const own = { id: "local", url: "http://local", label: "This computer", local: true, revision: "a" } as HubAccount;
const settled = () => act(async () => new Promise((r) => setTimeout(r, 0)));
const path = (rest = "") => `/api/desk/slack/drafts/${ID}${rest}`;
const card = () => render(<SlackDraftCard hubId="local" id={ID} agent="Lattice" />);

beforeEach(() => {
  useChat.setState({ hubs: [own], me: { local: { id: "u1", name: "Ann", picture: null } } });
  answers.set(`GET ${path()}`, { draft: held });
});
afterEach(() => {
  cleanup();
  answers.clear();
  asked.length = 0;
  opened.length = 0;
});

describe("what a Slack draft says", () => {
  it("names who it is from and where it goes, as the hub signs it", () => {
    expect(signedAs({ voice: "person" }, "Ann")).toBe("Desk, on Ann's behalf");
    expect(signedAs({ voice: "person" }, null)).toBe("Desk, on behalf of the person it works for");
    expect(signedAs({ voice: "agent" }, "Ann")).toBe("For Ann, from Desk");
    expect(asking(held, "Lattice")).toBe("Desk wants to reply in #release");
    expect(asking({ ...held, voice: "agent", threadTs: null }, "Lattice")).toBe("Lattice wants to post in #release");
    expect(asking({ ...held, direct: true, targetName: "Sam" }, "Lattice")).toBe("Desk wants to message Sam");
    expect(whereItGoes({ ...held, voice: "agent" }, "Lattice")).toBe("posted by Lattice’s own Slack bot · a reply in the thread");
    expect(doneLine({ ...held, state: "sent" }, true)).toContain("won’t ask again for #release");
    expect(doneLine({ ...held, state: "unsure", why: null }, false)).toContain("Check Slack");
    expect(doneLine({ ...held, state: "discarded" }, false)).toContain("Not sent");
  });
});

describe("a Slack draft's card", () => {
  it("waits for the person, and sends what they edited", async () => {
    card();
    await settled();
    expect(screen.getByRole("group", { name: "Desk wants to reply in #release: waits for your OK" })).toBeTruthy();
    expect(screen.getByText("Needs your OK")).toBeTruthy();
    expect(screen.getAllByText("Desk, on Ann's behalf").length).toBeGreaterThan(0);
    const text = screen.getByRole("textbox", { name: "Message to #release" }) as HTMLTextAreaElement;
    expect(text.readOnly).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(text, { target: { value: "Ready at 3." } });
    answers.set(`POST ${path("/send")}`, { draft: { ...held, text: "Ready at 3.", state: "sent", permalink: "https://acme.slack.com/archives/C0REL/p1" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await settled();
    expect(asked.at(-1)).toEqual({ method: "POST", path: path("/send"), body: { text: "Ready at 3.", always: false } });
    expect(screen.getByRole("status").textContent).toContain("Sent to #release, in the thread.");
    fireEvent.click(screen.getByRole("link", { name: "Open in Slack ↗" }));
    expect(opened).toEqual(["https://acme.slack.com/archives/C0REL/p1"]);
  });

  it("sends as written and keeps not asking there when told", async () => {
    card();
    await settled();
    answers.set(`POST ${path("/send")}`, { draft: { ...held, state: "sent" } });
    fireEvent.click(screen.getByRole("button", { name: "Send, and don’t ask again for #release" }));
    await settled();
    expect(asked.at(-1)?.body).toEqual({ always: true });
    expect(screen.getByRole("status").textContent).toContain("won’t ask again for #release");
  });

  it("is put away and shown again", async () => {
    card();
    await settled();
    answers.set(`POST ${path("/discard")}`, { draft: { ...held, state: "discarded" } });
    fireEvent.click(screen.getByRole("button", { name: "Don’t send" }));
    await settled();
    expect(screen.getByRole("status").textContent).toContain("Not sent");
    answers.set(`POST ${path("/restore")}`, { draft: held });
    fireEvent.click(screen.getByRole("button", { name: "Show it again" }));
    await settled();
    expect(screen.getByRole("button", { name: "Send" })).toBeTruthy();
  });

  it("is not sent, and agents never post there again, when told", async () => {
    card();
    await settled();
    answers.set(`PUT /api/desk/slack/sending`, { rule: { team: "T1", target: "C0REL", targetName: "#release", voice: "person", rule: "never" } });
    answers.set(`POST ${path("/discard")}`, { draft: { ...held, state: "discarded" } });
    fireEvent.click(screen.getByRole("button", { name: "Never post to #release" }));
    await settled();
    expect(asked.slice(-2)).toEqual([
      { method: "PUT", path: "/api/desk/slack/sending", body: { team: "T1", target: "C0REL", targetName: "#release", voice: "person", rule: "never" } },
      { method: "POST", path: path("/discard"), body: undefined },
    ]);
    expect(screen.getByRole("status").textContent).toContain("Agents won’t post to #release for you.");
  });

  it("shows where a draft answered elsewhere stands", async () => {
    card();
    await settled();
    answers.set(`POST ${path("/send")}`, new HubError(409, "settled"));
    answers.set(`GET ${path()}`, { draft: { ...held, state: "unsure", why: "Slack didn't answer for Acme." } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await settled();
    expect(screen.getByRole("status").textContent).toContain("Slack didn't answer for Acme.");
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
  });

  it("reads its draft again when the hub says drafts moved", async () => {
    card();
    await settled();
    answers.set(`GET ${path()}`, { draft: { ...held, state: "sent" } });
    act(() => draftsMoved("local"));
    await settled();
    expect(screen.getByRole("status").textContent).toContain("Sent to #release");
  });

  it("says so when the draft isn't kept", async () => {
    answers.clear();
    card();
    await settled();
    expect(screen.getByText("This Slack draft isn’t kept any more.")).toBeTruthy();
  });
});
