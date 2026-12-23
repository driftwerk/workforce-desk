import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { HubError } from "../hub/client";
import type { SlackApi, SlackJoined, SlackReading as Reading, SlackWorkspace } from "../hub/slack";
import { SlackReading } from "./SlackReading";

const NOTHING: Reading = { dms: false, mentions: false, channels: [] };

const workspace = (w: Partial<SlackWorkspace> = {}): SlackWorkspace => ({
  team: "T1",
  name: "Acme",
  user: "sarah",
  url: "https://acme.slack.com/",
  connection: "all~~default",
  reading: NOTHING,
  ...w,
});

/** The local hub's Slack reading, as a test has it. */
class FakeSlack implements SlackApi {
  kept: { team: string; reading: Reading }[] = [];
  refuse: string | null = null;
  pages: { channels: SlackJoined[]; nextCursor: string | null }[] = [];
  asked: (string | undefined)[] = [];
  constructor(public listed: SlackWorkspace[]) {}
  workspaces = async () => this.listed;
  keepReading = async (team: string, reading: Reading) => {
    if (this.refuse) throw new HubError(400, this.refuse);
    this.kept.push({ team, reading });
    return reading;
  };
  channels = async (_team: string, cursor?: string) => {
    this.asked.push(cursor);
    return this.pages[cursor ? 1 : 0] ?? { channels: [], nextCursor: null };
  };
  quote = async () => {
    throw new HubError(404, "gone");
  };
}

const settled = () => act(async () => new Promise((r) => setTimeout(r, 0)));

afterEach(cleanup);

describe("what agents may read in Slack", () => {
  it("is nothing until the person turns it on, kept as they do", async () => {
    const slack = new FakeSlack([workspace()]);
    render(<SlackReading api={slack} signedIn={1} />);
    await settled();
    const dms = screen.getByRole("switch", { name: "Direct messages to you" });
    const mentions = screen.getByRole("switch", { name: "Mentions of you" });
    expect(dms.getAttribute("aria-checked")).toBe("false");
    expect(mentions.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(dms);
    await settled();
    expect(slack.kept).toEqual([{ team: "T1", reading: { dms: true, mentions: false, channels: [] } }]);
    expect(screen.getByRole("switch", { name: "Direct messages to you" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText("Other channels stay closed to agents, even ones you can see.")).toBeTruthy();
  });

  it("adds a channel the person is in and takes one away", async () => {
    const slack = new FakeSlack([workspace({ reading: { ...NOTHING, channels: [{ id: "C0OPS", name: "ops" }] } })]);
    slack.pages = [
      {
        channels: [
          { id: "C0OPS", name: "ops", private: false },
          { id: "C0REL", name: "release", private: false },
        ],
        nextCursor: "c2",
      },
      { channels: [{ id: "G0SEC", name: "secret", private: true }], nextCursor: null },
    ];
    render(<SlackReading api={slack} signedIn={1} />);
    await settled();
    fireEvent.click(screen.getByRole("button", { name: "+ Add channel" }));
    await settled();
    const offered = screen.getByRole("list", { name: "Channels you’re in" });
    expect(within(offered).queryByText("#ops")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "More channels" }));
    await settled();
    expect(slack.asked).toEqual([undefined, "c2"]);
    fireEvent.change(screen.getByRole("searchbox", { name: "Find a channel" }), { target: { value: "#rel" } });
    fireEvent.click(within(offered).getByRole("button", { name: "#release" }));
    await settled();
    expect(slack.kept.at(-1)?.reading.channels).toEqual([
      { id: "C0OPS", name: "ops" },
      { id: "C0REL", name: "release" },
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Stop reading #ops" }));
    await settled();
    expect(slack.kept.at(-1)?.reading.channels).toEqual([{ id: "C0REL", name: "release" }]);
  });

  it("keeps one channel at a time, so two quick picks keep both", async () => {
    const slack = new FakeSlack([workspace()]);
    slack.pages = [
      {
        channels: [
          { id: "C0OPS", name: "ops", private: false },
          { id: "C0REL", name: "release", private: false },
        ],
        nextCursor: null,
      },
    ];
    let release: () => void = () => {};
    const keep = slack.keepReading;
    slack.keepReading = (team, reading) => new Promise((done) => (release = () => done(keep(team, reading))));
    render(<SlackReading api={slack} signedIn={1} />);
    await settled();
    fireEvent.click(screen.getByRole("button", { name: "+ Add channel" }));
    await settled();
    const offered = screen.getByRole("list", { name: "Channels you’re in" });
    fireEvent.click(within(offered).getByRole("button", { name: "#ops" }));
    expect((within(offered).getByRole("button", { name: "#release" }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => release());
    await settled();
    fireEvent.click(within(offered).getByRole("button", { name: "#release" }));
    await act(async () => release());
    await settled();
    expect(slack.kept.at(-1)?.reading.channels).toEqual([
      { id: "C0OPS", name: "ops" },
      { id: "C0REL", name: "release" },
    ]);
  });

  it("goes back when the hub couldn't keep it, and says why", async () => {
    const slack = new FakeSlack([workspace()]);
    slack.refuse = "Agents read at most 200 channels in a workspace.";
    render(<SlackReading api={slack} signedIn={1} />);
    await settled();
    fireEvent.click(screen.getByRole("switch", { name: "Mentions of you" }));
    await settled();
    expect(screen.getByRole("switch", { name: "Mentions of you" }).getAttribute("aria-checked")).toBe("false");
    expect(screen.getByRole("alert").textContent).toContain("Desk couldn’t keep that.");
  });

  it("names each workspace when there are several", async () => {
    const slack = new FakeSlack([workspace(), workspace({ team: "T2", name: "Harbor", connection: "all~~harbor" })]);
    render(<SlackReading api={slack} signedIn={2} />);
    await settled();
    expect(screen.getByRole("group", { name: "Acme" })).toBeTruthy();
    expect(screen.getByRole("group", { name: "Harbor" }).textContent).toContain("signed in as sarah");
  });
});

it("is left out on a hub from before Slack reading", async () => {
  const slack = new FakeSlack([]);
  slack.workspaces = async () => {
    throw new HubError(404, "Not found");
  };
  const { container } = render(<SlackReading api={slack} signedIn={1} />);
  await settled();
  expect(container.textContent).toBe("");
});
