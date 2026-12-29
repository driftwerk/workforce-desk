import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { HubError } from "../hub/client";
import type { AgentBot, SendRule, SlackApi, SlackJoined, SlackReading as Reading, SlackWorkspace } from "../hub/slack";
import type { HubAccount } from "../chat/types";
import { useChat } from "../chat/store";
import type { ConnectionsApi, Connector } from "../hub/connections";
import { useOverview } from "../overview/store";
import { draftsMoved } from "../rooms/SlackDraft";
import { SlackReading } from "./SlackReading";
import { SlackBots, botRequest, botState } from "./SlackSending";

const NOTHING: Reading = { dms: false, mentions: false, channels: [] };

const workspace = (w: Partial<SlackWorkspace> = {}): SlackWorkspace => ({
  team: "T1",
  name: "Acme",
  user: "sarah",
  url: "https://acme.slack.com/",
  connection: "all~~default",
  reading: NOTHING,
  sends: true,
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
  draft = async () => {
    throw new HubError(404, "gone");
  };
  send = this.draft;
  discard = this.draft;
  restore = this.draft;
  rules = async (): Promise<SendRule[]> => this.ruled;
  ruled: SendRule[] = [];
  keptRules: SendRule[] = [];
  keepRule = async (rule: SendRule) => {
    this.keptRules.push(rule);
    this.ruled = rule.rule === "ask" ? this.ruled.filter((r) => r.target !== rule.target) : [rule];
    return rule;
  };
  bots = async (): Promise<{ agents: AgentBot[]; running: boolean }> => ({ agents: [], running: true });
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

describe("posting to Slack for the person", () => {
  const rule: SendRule = { team: "T1", target: "C0OPS", targetName: "#ops", voice: "person", rule: "send" };

  it("says where Desk can't post yet, and lists where it needn't ask", async () => {
    const slack = new FakeSlack([workspace({ sends: false })]);
    slack.ruled = [rule];
    render(<SlackReading api={slack} signedIn={1} sending={{ connections: null, ask: () => true }} />);
    await settled();
    expect(screen.getByRole("group", { name: "Let Desk send in Acme" }).textContent).toContain("Desk can’t post for you in Acme yet.");
    const kind = screen.getByRole("combobox", { name: "Posting to #ops" }) as HTMLSelectElement;
    expect(kind.value).toBe("send");
    expect(screen.getByRole("list", { name: "Where agents post without asking, or never post" }).textContent).toContain("Acme · as you");
    fireEvent.change(kind, { target: { value: "ask" } });
    await settled();
    expect(slack.keptRules).toEqual([{ ...rule, rule: "ask" }]);
    expect(screen.queryByRole("combobox", { name: "Posting to #ops" })).toBeNull();
  });

  it("reads the rules again when the hub says they moved", async () => {
    useChat.setState({ hubs: [{ id: "local", url: "http://local", label: "This computer", local: true, revision: "a" } as HubAccount] });
    const slack = new FakeSlack([workspace()]);
    render(<SlackReading api={slack} signedIn={1} sending={{ connections: null, ask: () => true }} />);
    await settled();
    expect(screen.queryByRole("combobox", { name: "Posting to #ops" })).toBeNull();
    slack.ruled = [{ ...rule, rule: "never" }];
    act(() => draftsMoved("local"));
    await settled();
    expect((screen.getByRole("combobox", { name: "Posting to #ops" }) as HTMLSelectElement).value).toBe("never");
  });

  it("is left out where it isn't asked for", async () => {
    const slack = new FakeSlack([workspace({ sends: false })]);
    render(<SlackReading api={slack} signedIn={1} />);
    await settled();
    expect(screen.queryByRole("region", { name: "Posting to Slack for you" })).toBeNull();
  });
});

it("asks for a lost app for the agent whose own workspace it is, to post there again", async () => {
  useOverview.setState({ manager: { agentId: "desk", level: null } });
  useChat.setState({
    hubs: [{ id: "local", url: "http://local", label: "This computer", local: true, revision: "a" } as HubAccount],
    roster: [{ hubId: "local", id: "desk", name: "Robin", model: null, provider: null, isDefault: true }],
  });
  const own = { id: "agent~allan~acme", name: "Day job", account: "Acme", level: "agent", agent: "allan", agentName: "Allan", app: "missing", approveAgain: true };
  const connector = { id: "slack", name: "Slack", signIn: "app", app: "missing", appPerConnection: true, fields: [], connections: [own] } as unknown as Connector;
  const asked: string[] = [];
  const sending = { connections: { api: {} as ConnectionsApi, connector }, ask: (id: string, text: string) => asked.push(`${id}: ${text.split(":")[0]}`) > 0 };
  try {
    render(<SlackReading api={new FakeSlack([workspace({ name: "Day job", connection: own.id, sends: false })])} signedIn={1} sending={sending} />);
    await settled();
    fireEvent.click(screen.getByRole("button", { name: "Ask Robin to set it up" }));
    expect(asked).toEqual(["desk: Set up Slack (Acme) for Allan"]);
    fireEvent.click(screen.getByRole("button", { name: "I have an app already" }));
    expect(screen.getByText("Slack’s page should name Acme. If it names another, cancel.")).toBeTruthy();
  } finally {
    useOverview.setState({ manager: null });
    useChat.setState({ hubs: [], roster: [] });
  }
});

it("asks for the Slack app to be updated in the workspace as Slack names it, or as Desk does where that isn't known", async () => {
  useOverview.setState({ manager: { agentId: "desk", level: null } });
  useChat.setState({
    hubs: [{ id: "local", url: "http://local", label: "This computer", local: true, revision: "a" } as HubAccount],
    roster: [{ hubId: "local", id: "desk", name: "Robin", model: null, provider: null, isDefault: true }],
  });
  const kept = { id: "all~~default", name: "Day job", account: "Acme", level: "all", app: "ready" };
  const connector = { id: "slack", name: "Slack", signIn: "app", app: "missing", appPerConnection: true, fields: [], connections: [kept] } as unknown as Connector;
  const asked: string[] = [];
  const ask = (id: string, text: string) => asked.push(`${id}: ${text.split(" so Desk")[0]}`) > 0;
  try {
    for (const connections of [{ api: {} as ConnectionsApi, connector }, null]) {
      render(<SlackReading api={new FakeSlack([workspace({ name: "Day job", sends: false })])} signedIn={1} sending={{ connections, ask }} />);
      await settled();
      fireEvent.click(screen.getByRole("button", { name: "Approved and still can’t? Ask Robin to update the Slack app" }));
      cleanup();
    }
    expect(asked).toEqual(["desk: Update my Slack app in Acme", "desk: Update my Slack app in Day job"]);
  } finally {
    useOverview.setState({ manager: null });
    useChat.setState({ hubs: [], roster: [] });
  }
});

describe("the agents' own Slack bots", () => {
  const bot = (b: Partial<AgentBot> = {}): AgentBot => ({ agent: "lattice", name: "Lattice", workspaces: [], pasted: false, ...b });

  it("show connected, pasted keys too, and ask an agent without one to set it up", async () => {
    const slack = new FakeSlack([]);
    slack.bots = async () => ({
      agents: [
        bot({ workspaces: [{ workspace_id: "acme", connected: true, bot_name: "Lattice", bot_user_id: "U0B", reason: null }] }),
        bot({ agent: "allan", name: "Allan", pasted: true }),
        bot({ agent: "kai", name: "Kai" }),
      ],
      running: true,
    });
    const asked: [string, string][] = [];
    render(
      <SlackBots
        api={slack}
        ask={(id, text) => {
          asked.push([id, text]);
          return true;
        }}
      />,
    );
    await settled();
    expect(screen.getByRole("group", { name: "Lattice’s Slack bot" }).textContent).toContain("Connected · Lattice in acme");
    expect(screen.getByRole("group", { name: "Allan’s Slack bot" }).textContent).toContain("Connected · with the bot token kept for it");
    expect(screen.queryByRole("button", { name: "Ask Allan to set it up" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Ask Kai to set it up" }));
    expect(asked).toEqual([["kai", botRequest]]);
    expect(botState(bot({ workspaces: [{ workspace_id: "acme", connected: false, bot_name: null, bot_user_id: null, reason: "token revoked" }] }))).toBe(
      "Not connected · token revoked",
    );
  });
});
