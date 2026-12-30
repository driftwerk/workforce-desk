import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDesk } from "../hub/store";
import { useChat } from "./store";
import type { Agent, HubAccount } from "./types";

const fetches = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock("../hub/net", async (original) => ({
  ...(await original<typeof import("../hub/net")>()),
  pairedHub: () => fetches,
}));

const local: HubAccount = { id: "local", label: "This computer", url: "http://127.0.0.1:1", local: true, revision: "t" };
const acme: HubAccount = { id: "acme", label: "Acme", url: "https://hub.example.com", local: false, revision: "t" };
const agent = (hubId: string, id: string): Agent => ({ hubId, id, name: id, model: null, provider: null, isDefault: false });

afterEach(() => useChat.setState({ hubs: [], roster: [], rosterErrors: {}, settling: {} }));

describe("The agent list while a hub can't be read", () => {
  it("keeps this computer's agents from before, and drops a remote workspace's", async () => {
    useChat.setState({ hubs: [local, acme], roster: [agent("local", "ledger"), agent("acme", "scout")] });
    fetches.fetch.mockRejectedValue(new Error("connection refused"));
    await useChat.getState().refreshRoster();
    const { roster, rosterErrors } = useChat.getState();
    expect(roster.map((a) => a.id)).toEqual(["ledger"]);
    expect(Object.keys(rosterErrors).sort()).toEqual(["acme", "local"]);
  });

  it("shows what this computer's hub says once it answers", async () => {
    useChat.setState({ hubs: [local], roster: [agent("local", "ledger")] });
    fetches.fetch.mockResolvedValue({ ok: true, json: async () => ({ agents: [{ id: "scribe" }] }) });
    await useChat.getState().refreshRoster();
    expect(useChat.getState().roster.map((a) => a.id)).toEqual(["scribe"]);
  });
});

describe("The agent lists read while the workspaces change", () => {
  const beta: HubAccount = { ...acme, id: "beta", label: "Beta", url: "https://beta.example.com" };
  const listing = (...ids: string[]) => ({ ok: true, json: async () => ({ agents: ids.map((id) => ({ id })) }) });
  const NO = { ok: false, status: 401, statusText: "Unauthorized" };
  /** Every read waits here for its answer, in the order they were asked. */
  let waiting: ((answer: unknown) => void)[] = [];
  const ids = () => useChat.getState().roster.map((a) => `${a.hubId}/${a.id}`);
  beforeEach(() => {
    waiting = [];
    fetches.fetch.mockReset().mockImplementation(() => new Promise((r) => waiting.push(r)));
    useChat.setState({ rosterTrouble: {} });
  });
  afterEach(() => useChat.setState({ rosterTrouble: {} }));

  it("puts a refusal on the workspace it came from, wherever it is in the list by then", async () => {
    useChat.setState({ hubs: [local, acme], roster: [agent("beta", "quill")] });
    const read = useChat.getState().refreshRoster();
    useChat.setState({ hubs: [local, beta, acme] });
    waiting[0]!(listing("ledger"));
    waiting[1]!(NO);
    await read;
    expect(useChat.getState().rosterTrouble).toEqual({ acme: "signedOut" });
    expect(ids()).toEqual(["local/ledger", "beta/quill"]);
  });

  it("says nothing of one let go of, or signed in to again, since", async () => {
    useChat.setState({ hubs: [acme, beta], roster: [agent("acme", "scout")] });
    const read = useChat.getState().refreshRoster();
    useChat.setState({ hubs: [{ ...acme, revision: "again" }] });
    waiting[0]!(NO);
    waiting[1]!(listing("quill"));
    await read;
    expect(useChat.getState().rosterTrouble).toEqual({});
    expect(ids()).toEqual(["acme/scout"]);
  });

  it("drops an older read that ends after a newer one", async () => {
    useChat.setState({ hubs: [acme], roster: [] });
    const older = useChat.getState().refreshRoster();
    const newer = useChat.getState().refreshRoster();
    waiting[1]!(listing("scout"));
    await newer;
    waiting[0]!(NO);
    await older;
    expect(useChat.getState().rosterTrouble).toEqual({});
    expect(ids()).toEqual(["acme/scout"]);
  });
});

describe("An agent being built again (a new name)", () => {
  it("stays on the list, where it was, while its hub leaves it out, and goes once it's done if the hub still does", async () => {
    useChat.setState({ hubs: [local], roster: [{ ...agent("local", "ledger"), name: "Penny" }, agent("local", "scout")] });
    useChat.getState().settle("local/ledger", true);
    fetches.fetch.mockResolvedValue({ ok: true, json: async () => ({ agents: [{ id: "scout" }] }) });
    await useChat.getState().refreshRoster();
    expect(useChat.getState().roster.map((a) => `${a.id} ${a.name}`)).toEqual(["ledger Penny", "scout scout"]);

    useChat.getState().settle("local/ledger", false);
    await useChat.getState().refreshRoster();
    expect(useChat.getState().roster.map((a) => a.id)).toEqual(["scout"]);
  });
});

describe("A machine's agents", () => {
  const devbox: HubAccount = { id: "devbox-hub", label: "devbox", url: "http://127.0.0.1:2", local: false, machine: "devbox", revision: "t" };
  afterEach(() => useDesk.setState({ engines: {} }));

  it("are never listed, even an older machine's Desk agent, and its boss is never asked for", async () => {
    useChat.setState({ hubs: [local, devbox], roster: [] });
    fetches.fetch.mockResolvedValue({ ok: true, json: async () => ({ agents: [{ id: "desk", name: "Desk" }, { id: "scout" }] }) });
    const manager = vi.fn(async () => ({ agentId: "desk", level: "act" }));
    useDesk.setState({ engines: { devbox: { hub: { manager } as never, connected: true, loaded: true, error: null } } });
    await useChat.getState().refreshRoster();
    expect(useChat.getState().roster.map((a) => `${a.hubId}/${a.id}`)).toEqual(["local/desk", "local/scout"]);
    expect(manager).not.toHaveBeenCalled();
  });
});
