import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Agent, ChatMessage, HubAccount } from "../chat/types";
import { HubError } from "../hub/client";
import type { Need } from "../needs/api";
import type { GrantView, Talk, TalkMessage, TalkSettings, TalkView } from "./api";

vi.mock("../restore/boot", () => ({ deskState: { get: () => undefined, set: () => undefined, remove: () => undefined } }));

/** One hub's talks for tests, answering their routes as the hub does:
 *  allowing needs the other hub linked, and a request answers once. */
class TalksHub {
  talks = new Map<string, { talk: Talk; messages: TalkMessage[] }>();
  grants: GrantView[] = [];
  gone: GrantView[] = [];
  settings: TalkSettings = { stopAfterMinutes: 30, tellOnStart: true, showInChat: true, ownHubsFree: false, ownHubs: [] };
  linked = true;
  /** Why the other hub takes no talk, as this one says it; null: it does. */
  notOffered: string | null = null;
  said = "In the hub’s own words.";
  late = false;
  refuse: string | null = null;
  calls: { method: string; path: string; body?: unknown }[] = [];

  add(talk: Talk, messages: TalkMessage[] = []) {
    this.talks.set(talk.id, { talk, messages });
  }

  answer(method: string, path: string, body?: unknown): unknown {
    this.calls.push({ method, path, body });
    if (path === "/api/desk/agent-talks/settings") return { settings: method === "PUT" ? (this.settings = body as TalkSettings) : this.settings };
    if (path.startsWith("/api/desk/agent-talks?") || path === "/api/desk/agent-talks")
      return { talks: [...this.talks.values()].map(({ talk, messages }): TalkView => ({ ...talk, messages: messages.length, last: messages.at(-1) ?? null })) };
    if (path === "/api/desk/agent-grants") return { grants: this.grants };
    const grant = /^\/api\/desk\/agent-grants\/([^/]+)(\/restore)?$/.exec(path);
    if (grant) {
      const [, id, restore] = grant;
      if (restore) {
        const was = this.gone.find((g) => g.id === id);
        if (!was || this.late) throw new HubError(404, "unknown");
        if (this.refuse) throw new HubError(422, this.refuse);
        this.grants = [was, ...this.grants];
        return { grant: was };
      }
      this.gone.push(...this.grants.filter((g) => g.id === id));
      this.grants = this.grants.filter((g) => g.id !== id);
      return { stopped: 1 };
    }
    const [, id, act] = /^\/api\/desk\/agent-talks\/([^/]+)(?:\/(\w+))?$/.exec(path) ?? [];
    const held = this.talks.get(id!);
    if (!held) throw new HubError(404, "unknown");
    const b = (body ?? {}) as { choice?: string; until?: string; text?: string };
    if (!act) return { talk: held.talk, messages: [...held.messages] };
    if (act === "decide") {
      if (held.talk.state !== "asking") throw new HubError(409, "settled");
      if (b.choice !== "no" && !this.linked) throw new HubError(409, "hub_not_linked");
      if (b.choice !== "no" && this.notOffered) throw new HubError(409, this.said, undefined, undefined, undefined, undefined, this.notOffered);
      held.talk = b.choice === "no" ? { ...held.talk, state: "declined" } : { ...held.talk, state: "open", scope: b.choice === "once" ? "once" : b.until ? "until" : "always", until: b.until ?? null };
    }
    if ((act === "say" || act === "stop") && held.talk.state !== "open") throw new HubError(409, "settled");
    if (act === "say") {
      const message: TalkMessage = { seq: held.messages.length + 1, speaker: "person", text: b.text!, passing: "queued", at: "2026-12-23T10:20:00Z" };
      held.messages.push(message);
      return { message };
    }
    if (act === "stop") held.talk = { ...held.talk, state: "stopped", why: "person" };
    if (act === "resume") held.talk = { ...held.talk, state: "open", why: null };
    return { talk: held.talk };
  }
}

const hubs = vi.hoisted(() => new Map<string, TalksHub>());
vi.mock("../hub/client", async (original) => ({
  ...(await original<typeof import("../hub/client")>()),
  hubCall: vi.fn(async (hub: { id: string }, method: string, path: string, body?: unknown) => hubs.get(hub.id)!.answer(method, path, body)),
}));
const minted = vi.fn();

const { useChat } = await import("../chat/store");
const { useDesk } = await import("../hub/store");
const { useSyncHubs } = await import("../board/syncStore");
const { useUi } = await import("../shell/ui");
const { TALKS_FEATURE, TALKS_HELD_FEATURE } = await import("./api");
const { NewTokenDialog } = await import("../board/LinkBoard");
const { closeTalk, decideTalk, linkWith, resetTalks, stepIn, stopTalk, talksMoved, useTalks } = await import("./store");
const { TalkRow } = await import("./TalkCard");
const { TalkPanel } = await import("./TalkPanel");
const { DecisionCard } = await import("../needs/NeedsView");
const { ItemAnswers } = await import("../needs/NeedsPage");
const { resetNeeds } = await import("../needs/store");
const { Agents, ownHubsOf, pairRows } = await import("../settings/Agents");

const home = { id: "home", label: "This computer", url: "http://home", local: true } as HubAccount;
const far = { id: "far", label: "Harbor", url: "https://far.example", local: false } as HubAccount;
const box = { id: "box", label: "Build box", url: "https://box.example", local: false, machine: "box" } as HubAccount;
const roster = [
  { id: "desk", hubId: "home", name: "Desk" },
  { id: "quill", hubId: "far", name: "Quill" },
] as Agent[];
let hub: TalksHub;
const settledDown = () => act(async () => new Promise((r) => setTimeout(r, 0)));

const talk = (id: string, over: Partial<Talk> = {}): Talk => ({
  id,
  agent: "desk",
  hub: "far",
  origin: null,
  peer: "quill",
  purpose: "Check the release notes against what shipped",
  shares: ["The draft release notes"],
  state: "asking",
  why: null,
  grantId: null,
  scope: null,
  until: null,
  endsAt: null,
  createdAt: "2026-12-23T10:00:00Z",
  updatedAt: "2026-12-23T10:00:00Z",
  ...over,
});

const message = (seq: number, over: Partial<TalkMessage> = {}): TalkMessage => ({ seq, speaker: "agent", text: `Message ${seq}`, passing: "sent", at: "2026-12-23T10:01:00Z", ...over });

const row = (id: string, talkId: string): ChatMessage => ({ id, at: "2026-12-23T10:00:00Z", talk: talkId, role: "assistant", content: "Asking to talk to quill on far", status: "complete", tools: [] });

const shown = async (talkId: string, again = false) => {
  render(<TalkRow message={row(`m-${talkId}`, talkId)} talk={talkId} hubId="home" again={again} />);
  await settledDown();
};

beforeEach(async () => {
  hub = new TalksHub();
  hubs.set("home", hub);
  resetTalks();
  resetNeeds();
  minted.mockReset();
  linkWith(minted, NewTokenDialog);
  useChat.setState({ hubs: [home, far, box], roster, hubFeatures: { home: new Set([TALKS_FEATURE, TALKS_HELD_FEATURE]) } });
  useSyncHubs.setState({ hubs: [{ id: "far", name: "Harbor", url: "https://far.example", hasToken: true }], load: async () => undefined });
  useDesk.setState({ view: "rooms" });
  useUi.setState({ settings: null });
});

afterEach(() => cleanup());

describe("following talks", () => {
  it("reads a hub's talks and settings when it keeps them, and never when it doesn't", async () => {
    hub.add(talk("t1"));
    await talksMoved(home);
    expect(useTalks.getState().lists.home?.map((t) => t.id)).toEqual(["t1"]);
    expect(useTalks.getState().settings.home?.showInChat).toBe(true);
    useChat.setState({ hubFeatures: {} });
    hub.calls = [];
    await talksMoved(home);
    expect(hub.calls).toEqual([]);
  });

  it("reads a talk on screen again with its hub's list, until it can't change", async () => {
    hub.add(talk("t1", { state: "open", scope: "once" }), [message(1)]);
    await talksMoved(home);
    await shown("t1");
    hub.talks.get("t1")!.messages.push(message(2, { speaker: "peer", passing: "kept" }));
    hub.calls = [];
    await act(() => talksMoved(home));
    expect(hub.calls.map((c) => c.path)).toContain("/api/desk/agent-talks/t1");
    hub.talks.get("t1")!.talk.state = "ended";
    await act(() => talksMoved(home));
    hub.calls = [];
    await act(() => talksMoved(home));
    expect(hub.calls.map((c) => c.path)).not.toContain("/api/desk/agent-talks/t1");
  });

  it("links the other hub first when allowing needs it, through the hub Desk is paired to there", async () => {
    hub.add(talk("t1"));
    hub.linked = false;
    minted.mockImplementation(async () => {
      hub.linked = true;
      return { kind: "kept", offers: null };
    });
    await talksMoved(home);
    await decideTalk({ hubId: "home", id: "t1" }, "once");
    expect(minted).toHaveBeenCalledWith("far", "home", "far", "Harbor");
    expect(useTalks.getState().lists.home?.[0]?.state).toBe("open");
  });

  it("says why a hub Desk isn't paired to can't be reached", async () => {
    hub.add(talk("t1", { hub: "elsewhere" }));
    hub.linked = false;
    await talksMoved(home);
    await expect(decideTalk({ hubId: "home", id: "t1" }, "once")).rejects.toThrow("Desk isn’t paired with elsewhere");
    expect(minted).not.toHaveBeenCalled();
  });

  it("says in words when the other hub still isn't linked after linking it", async () => {
    hub.add(talk("t1"));
    hub.linked = false;
    minted.mockResolvedValue({ kind: "kept", offers: null });
    await talksMoved(home);
    await expect(decideTalk({ hubId: "home", id: "t1" }, "once")).rejects.toThrow("Desk couldn’t link that workspace just now. Try again.");
  });

  it("reads a talk that stopped by itself again when you stop it, never failing", async () => {
    hub.add(talk("t1", { state: "open", scope: "once" }));
    await talksMoved(home);
    hub.talks.get("t1")!.talk = { ...hub.talks.get("t1")!.talk, state: "stopped", why: "time" };
    await stopTalk({ hubId: "home", id: "t1" });
    expect(useTalks.getState().lists.home?.[0]).toMatchObject({ state: "stopped", why: "time" });
  });

  it("says what you wrote wasn't sent when they had stopped talking", async () => {
    hub.add(talk("t1", { state: "stopped", why: "revoked", scope: "always" }));
    await expect(stepIn({ hubId: "home", id: "t1" }, "Carry on")).rejects.toThrow("They had stopped talking, so that wasn’t sent.");
    expect(useTalks.getState().lists.home?.[0]?.state).toBe("stopped");
  });

  it("reads a request answered elsewhere again instead of failing", async () => {
    hub.add(talk("t1", { state: "declined" }));
    await decideTalk({ hubId: "home", id: "t1" }, "once");
    expect(useTalks.getState().lists.home?.[0]?.state).toBe("declined");
  });
});

describe("a request's card", () => {
  it("says who wants to talk to whom, about what, what it shares and won't, and answers once", async () => {
    hub.add(talk("t1"));
    await talksMoved(home);
    await shown("t1");
    const card = screen.getByRole("group", { name: "Desk asks to talk to Quill" });
    expect(within(card).getByText("Desk wants to talk to Quill on Harbor")).toBeTruthy();
    expect(within(card).getByText("The draft release notes")).toBeTruthy();
    expect(within(card).getByText("Keys, passwords or sign-ins")).toBeTruthy();
    fireEvent.click(within(card).getByRole("button", { name: "Allow once" }));
    await settledDown();
    expect(hub.calls.find((c) => c.path.endsWith("/decide"))?.body).toEqual({ choice: "once" });
    expect(screen.getByRole("status").textContent).toContain("Allowed once: Desk and Quill on Harbor");
    expect(document.activeElement).toBe(screen.getByRole("status"));
    expect(screen.getByRole("region", { name: "Desk and Quill’s conversation" })).toBeTruthy();
  });

  it("allows the pair for a while from its menu", async () => {
    hub.add(talk("t1"));
    await talksMoved(home);
    await shown("t1");
    const before = Date.now();
    fireEvent.click(screen.getByRole("button", { name: "Choose how long to allow this pair" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "For a week" }));
    await settledDown();
    const body = hub.calls.find((c) => c.path.endsWith("/decide"))?.body as { choice: string; until: string };
    expect(body.choice).toBe("pair");
    expect(Date.parse(body.until) - before).toBeGreaterThanOrEqual(7 * 86_400_000);
  });

  it("offers only No for a hub Desk can't reach, and says why", async () => {
    hub.add(talk("t1", { hub: "elsewhere" }));
    await talksMoved(home);
    await shown("t1");
    expect(screen.queryByRole("button", { name: "Allow once" })).toBeNull();
    expect(screen.getByText(/Desk isn’t paired with elsewhere/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "No" }));
    await settledDown();
    expect(screen.getByRole("status").textContent).toBe("Not allowed. Desk won’t contact quill.");
  });

  it("says why a talk can't happen, keeps the request, and lets you answer it any way again", async () => {
    hub.add(talk("t1"));
    hub.notOffered = "needs_updating";
    await talksMoved(home);
    await shown("t1");
    fireEvent.click(screen.getByRole("button", { name: "Allow for this pair" }));
    await settledDown();
    const why = "Harbor needs updating before its agents can take conversations from other workspaces.";
    expect(screen.getByRole("alert").textContent).toBe(why);
    cleanup();
    await shown("t1");
    expect(screen.getByText(why)).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe("");
    hub.notOffered = "from_a_newer_hub";
    fireEvent.click(screen.getByRole("button", { name: "Allow for this pair" }));
    await settledDown();
    expect(screen.getByRole("alert").textContent).toBe("In the hub’s own words.");
    hub.notOffered = null;
    fireEvent.click(screen.getByRole("button", { name: "Allow once" }));
    await settledDown();
    expect(useTalks.getState().lists.home?.[0]).toMatchObject({ state: "open", scope: "once" });
    expect(useTalks.getState().notTaken).toEqual({});
  });

  it("can still be answered No once its hub takes no talk", async () => {
    hub.add(talk("t1"));
    hub.notOffered = "unreachable";
    await talksMoved(home);
    await shown("t1");
    fireEvent.click(screen.getByRole("button", { name: "Allow once" }));
    await settledDown();
    expect(screen.getByRole("alert").textContent).toBe("Harbor can’t be reached right now. Try again in a few minutes.");
    fireEvent.click(screen.getByRole("button", { name: "No" }));
    await settledDown();
    expect(screen.getByRole("status").textContent).toBe("Not allowed. Desk won’t contact Quill.");
  });

  it("lets go of an old reason when the next try fails another way, or was answered elsewhere", async () => {
    hub.add(talk("t1"));
    hub.notOffered = "unreachable";
    await talksMoved(home);
    const at = { hubId: "home", id: "t1" };
    expect(await decideTalk(at, "once")).toBe(false);
    hub.linked = false;
    minted.mockResolvedValue({ kind: "unavailable" });
    await expect(decideTalk(at, "once")).rejects.toThrow("Linking a workspace needs the Desk app.");
    expect(useTalks.getState().notTaken).toEqual({});
    hub.linked = true;
    expect(await decideTalk(at, "once")).toBe(false);
    hub.talks.get("t1")!.talk = talk("t1", { state: "declined" });
    expect(await decideTalk(at, "once")).toBe(true);
    expect(useTalks.getState().notTaken).toEqual({});
  });

  it("says why when the hub it has just linked takes no talk", async () => {
    hub.add(talk("t1"));
    hub.linked = false;
    hub.notOffered = "switched_off";
    minted.mockImplementation(async () => {
      hub.linked = true;
      return { kind: "kept", offers: null };
    });
    await talksMoved(home);
    await shown("t1");
    fireEvent.click(screen.getByRole("button", { name: "Allow once" }));
    await settledDown();
    expect(minted).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("alert").textContent).toBe("Harbor has conversations from other workspaces switched off. An administrator there can switch them on.");
  });

  /** What a hub says whose admin hasn't let devices make keys, which is how
   *  hubs come, and what this computer's hub says of a key not taken. */
  const DEVICES_NOT_ALLOWED = "this hub's admin hasn't let paired devices make remote MCP tokens (`[remote_mcp] allow_device_tokens`)";
  const KEY_NOT_TAKEN = "That hub no longer takes the key this one has for it: the person needs to link it again in Desk.";

  it.each([
    ["its key is no longer taken", true],
    ["it was never linked", false],
  ])("says who can let Desk make a key, and takes one you paste, when the hub doesn't let it and %s", async (_, linked) => {
    hub.add(talk("t1"));
    hub.linked = linked;
    hub.notOffered = "key_refused";
    hub.said = KEY_NOT_TAKEN;
    minted.mockResolvedValue({ kind: "notAllowed", status: 403, error: DEVICES_NOT_ALLOWED });
    await talksMoved(home);
    await shown("t1");
    fireEvent.click(screen.getByRole("button", { name: "Allow once" }));
    await settledDown();
    const card = screen.getByRole("group", { name: "Desk asks to talk to Quill" });
    expect(screen.getByRole("alert").textContent).toBe("Harbor doesn’t let Desk make its own key. An administrator there can allow it, or you can make a key there and paste it here.");
    for (const theirs of ["remote MCP", "allow_device_tokens", "the person"]) expect(card.textContent).not.toContain(theirs);
    fireEvent.click(screen.getByRole("button", { name: "Add a key for Harbor…" }));
    await settledDown();
    expect(within(screen.getByRole("dialog")).getByRole("button", { name: "Open Harbor’s token page" })).toBeTruthy();
    expect(within(screen.getByRole("dialog")).getByLabelText("Harbor’s key for you")).toBeTruthy();
    expect(screen.getByRole("dialog").textContent).not.toContain("board sync");
  });

  it("asks for a key of yours, never to try again, where the hub has no way to make one", async () => {
    hub.add(talk("t1"));
    hub.notOffered = "key_refused";
    minted.mockResolvedValue({ kind: "notAllowed", status: 404, error: "" });
    await talksMoved(home);
    await shown("t1");
    fireEvent.click(screen.getByRole("button", { name: "Allow once" }));
    await settledDown();
    expect(screen.getByRole("alert").textContent).toBe("Harbor has no way for Desk to make its own key. Make one there and paste it here if it lets you, or ask whoever runs it to turn that on.");
    expect(screen.getByRole("button", { name: "Add a key for Harbor…" })).toBeTruthy();
  });

  it("says a new key was refused too, and asks for one of yours without making another", async () => {
    hub.add(talk("t1"));
    hub.notOffered = "key_refused";
    hub.said = KEY_NOT_TAKEN;
    minted.mockResolvedValue({ kind: "kept", offers: null });
    await talksMoved(home);
    await shown("t1");
    fireEvent.click(screen.getByRole("button", { name: "Allow once" }));
    await settledDown();
    expect(minted).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("alert").textContent).toBe("Harbor refused the new key Desk made too. Whoever runs it can say why, or you can make a key there and paste it here.");
    fireEvent.click(screen.getByRole("button", { name: "Add a key for Harbor…" }));
    await settledDown();
    expect(within(screen.getByRole("dialog")).getByLabelText("Harbor’s key for you")).toBeTruthy();
    expect(minted).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["Harbor can't be reached", "Couldn't reach the workspace: error sending request", "Harbor can’t be reached right now. Try again in a few minutes.", false],
    ["it fails any other way", "Harbor made a token but Desk couldn't keep it: [vault] sealed. The board needs a new token.", "Desk couldn’t get a new key from Harbor. Try again, or make a key there and paste it here.", true],
    ["Harbor is reached but this computer's hub isn't", "Harbor made a token but Desk couldn't keep it: Couldn't reach the workspace: reset. The board needs a new token.", "Desk couldn’t get a new key from Harbor. Try again, or make a key there and paste it here.", true],
  ])("says in its own words that a key couldn't be made when %s, with a way on", async (_, thrown, says, pastes) => {
    hub.add(talk("t1"));
    hub.linked = false;
    minted.mockRejectedValue(new HubError(502, thrown));
    await talksMoved(home);
    await shown("t1");
    fireEvent.click(screen.getByRole("button", { name: "Allow once" }));
    await settledDown();
    expect(screen.getByRole("alert").textContent).toBe(says);
    expect(!!screen.queryByRole("button", { name: "Add a key for Harbor…" })).toBe(pastes);
    expect(screen.getByRole("button", { name: "Allow once" })).toBeTruthy();
  });

  it("says a talk kept on another hub that isn't linked there has to be linked there", async () => {
    hubs.set("far", hub);
    useChat.setState({ hubFeatures: { far: new Set([TALKS_FEATURE, TALKS_HELD_FEATURE]) } });
    hub.add(talk("t1", { hub: "box" }));
    hub.linked = false;
    await talksMoved(far);
    render(<TalkRow message={row("m-t1", "t1")} talk="t1" hubId="far" again={false} />);
    await settledDown();
    fireEvent.click(screen.getByRole("button", { name: "Allow once" }));
    await settledDown();
    expect(minted).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toBe("Harbor isn’t linked to Build box, so desk can’t reach quill from there. This conversation is kept on Harbor, so the link has to be made there, not from this computer.");
  });

  it("makes no second key when an answer is refused just after another made one", async () => {
    hub.add(talk("t1"));
    hub.add(talk("t2"));
    hub.notOffered = "key_refused";
    minted.mockImplementation(async () => {
      hub.notOffered = null;
      return { kind: "kept", offers: null };
    });
    await talksMoved(home);
    let refuseLate = () => {};
    const { hubCall } = await import("../hub/client");
    vi.mocked(hubCall).mockImplementationOnce(() => new Promise((_, no) => (refuseLate = () => no(new HubError(409, KEY_NOT_TAKEN, undefined, undefined, undefined, undefined, "key_refused")))));
    const second = decideTalk({ hubId: "home", id: "t2" }, "once");
    expect(await decideTalk({ hubId: "home", id: "t1" }, "once")).toBe(true);
    refuseLate();
    expect(await second).toBe(true);
    expect(minted).toHaveBeenCalledTimes(1);
  });

  it("makes no key for a talk kept on another hub, and says where its key is", async () => {
    hubs.set("far", hub);
    useChat.setState({ hubFeatures: { far: new Set([TALKS_FEATURE, TALKS_HELD_FEATURE]) } });
    hub.add(talk("t1", { hub: "box" }));
    hub.notOffered = "key_refused";
    await talksMoved(far);
    render(<TalkRow message={row("m-t1", "t1")} talk="t1" hubId="far" again={false} />);
    await settledDown();
    fireEvent.click(screen.getByRole("button", { name: "Allow once" }));
    await settledDown();
    expect(minted).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toBe("Build box no longer takes the key Harbor has for it. That key is kept on Harbor, so it has to be replaced there, not from this computer.");
    expect(screen.queryByRole("button", { name: /^Add a key/ })).toBeNull();
  });

  it("never points a link it already has at another address", async () => {
    useSyncHubs.setState({ hubs: [{ id: "far", name: "Harbor", url: "https://other.example", hasToken: true }] });
    hub.add(talk("t1"));
    hub.notOffered = "key_refused";
    await talksMoved(home);
    await shown("t1");
    fireEvent.click(screen.getByRole("button", { name: "Allow once" }));
    await settledDown();
    expect(minted).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("is to a different address from the workspace Desk is paired with");
    expect(screen.queryByRole("button", { name: /^Add a key/ })).toBeNull();
  });

  it("makes one key when two requests are allowed at once", async () => {
    hub.add(talk("t1"));
    hub.add(talk("t2"));
    hub.notOffered = "key_refused";
    minted.mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 5));
      hub.notOffered = null;
      return { kind: "kept", offers: null };
    });
    await talksMoved(home);
    expect(await Promise.all(["t1", "t2"].map((id) => decideTalk({ hubId: "home", id }, "once")))).toEqual([true, true]);
    expect(minted).toHaveBeenCalledTimes(1);
  });

  it("promises nothing and offers only No on a hub too old to hold a talk to it", async () => {
    useChat.setState({ hubFeatures: { home: new Set([TALKS_FEATURE]) } });
    hub.add(talk("t1"));
    await talksMoved(home);
    await shown("t1");
    const card = screen.getByRole("group", { name: "Desk asks to talk to Quill" });
    expect(card.textContent).toContain("This app needs updating before Desk can talk to Quill safely. Update it, then allow this.");
    for (const promise of ["ordinary member", "told not to share", "without asking you again"]) expect(card.textContent).not.toContain(promise);
    expect(screen.queryByRole("button", { name: /^Allow (once|for)/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "No" }));
    await settledDown();
    expect(hub.talks.get("t1")!.talk.state).toBe("declined");
  });

  it("calls no hub too old before it has said what it does", async () => {
    hub.add(talk("t1"));
    await talksMoved(home);
    useChat.setState({ hubFeatures: {} });
    await shown("t1");
    const card = screen.getByRole("group", { name: "Desk asks to talk to Quill" });
    expect(card.textContent).toContain("You can allow this once Desk has reached the workspace that keeps it.");
    expect(card.textContent).not.toContain("needs updating");
    expect(screen.queryByRole("button", { name: /^Allow (once|for)/ })).toBeNull();
  });

  it("has its place for a refusal ready before there is one, and forgets one that has likely passed when shown again", async () => {
    hub.add(talk("t1"));
    hub.notOffered = "unreachable";
    await talksMoved(home);
    await shown("t1");
    const place = screen.getByRole("alert");
    expect(place.textContent).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Allow once" }));
    await settledDown();
    expect(screen.getByRole("alert")).toBe(place);
    expect(place.textContent).toContain("can’t be reached right now");
    cleanup();
    await shown("t1");
    expect(screen.queryByText(/can’t be reached right now/)).toBeNull();
  });

  it("links the hub anew when it no longer takes its key, and then allows the talk", async () => {
    hub.add(talk("t1"));
    hub.notOffered = "key_refused";
    minted.mockImplementation(async () => {
      hub.notOffered = null;
      return { kind: "kept", offers: null };
    });
    await talksMoved(home);
    await shown("t1");
    fireEvent.click(screen.getByRole("button", { name: "Allow once" }));
    await settledDown();
    expect(minted).toHaveBeenCalledTimes(1);
    expect(useTalks.getState().lists.home?.[0]?.state).toBe("open");
  });

  it("says what the other agent may do there, and what it may draw on", async () => {
    hub.add(talk("t1"));
    await talksMoved(home);
    await shown("t1");
    const card = screen.getByRole("group", { name: "Desk asks to talk to Quill" });
    for (const says of [
      "On Harbor, Quill can use the services that workspace has connected for you, but only as an ordinary member would, never as an administrator.",
      "It can make changes in those services as you, such as commenting on a ticket or merging code, and they may tell other people.",
      "The only person it can message directly is you, on Slack.",
      "It can’t do anything there that needs your OK, or start work that carries on afterwards.",
      "What it’s told not to share",
      "Keys and passwords Desk recognises are taken out of what Desk sends.",
      "“Allow for this pair” means from now on, on any subject, without asking you again.",
      "Its replies may use your profile there and what it remembers about you.",
      "Once you stop it nothing more is sent, but what Quill is already doing there may still finish.",
    ])
      expect(card.textContent).toContain(says);
    expect(card.textContent).toContain("The arrow beside it lets you choose how long.");
    expect(screen.getByText(/^It can make changes in those services as you/).textContent).toBe(
      "It can make changes in those services as you, such as commenting on a ticket or merging code, and they may tell other people.",
    );
  });

  it("shows a later row about the talk as one line, not a second card", async () => {
    hub.add(talk("t1"));
    await talksMoved(home);
    await shown("t1", true);
    expect(screen.queryByRole("button", { name: "Allow once" })).toBeNull();
    expect(screen.getByText(/Desk ↔ Quill @ Harbor/)).toBeTruthy();
  });
});

describe("the conversation's card", () => {
  it("keeps three message lines whatever it holds, and stops, then lets them carry on", async () => {
    hub.add(talk("t1", { state: "open", scope: "once" }), [message(1)]);
    await talksMoved(home);
    await shown("t1");
    const recent = screen.getByRole("list", { name: "Latest messages" });
    expect(within(recent).getAllByRole("listitem")).toHaveLength(3);
    expect(screen.getByText("Quill is working")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    await settledDown();
    expect(hub.calls.at(-1)?.path).toBe("/api/desk/agent-talks/t1/stop");
    expect(screen.getByText("Stopped by you")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Let them carry on" }));
    await settledDown();
    expect(hub.calls.at(-1)?.path).toBe("/api/desk/agent-talks/t1/resume");
  });

  it("lets them carry on only on a hub that holds them to its limits, on the card and in full", async () => {
    hub.add(talk("t1", { state: "stopped", why: "person", scope: "once" }));
    await talksMoved(home);
    useTalks.setState({ open: { hubId: "home", id: "t1" } });
    render(<TalkPanel />);
    await shown("t1");
    expect(screen.getAllByRole("button", { name: "Let them carry on" })).toHaveLength(2);
    await act(async () => useChat.setState({ hubFeatures: { home: new Set([TALKS_FEATURE]) } }));
    expect(screen.queryByRole("button", { name: "Let them carry on" })).toBeNull();
  });

  it("stays out of the chat when your settings say so, a line opening it instead", async () => {
    hub.settings.showInChat = false;
    hub.add(talk("t1", { state: "open", scope: "always" }));
    await talksMoved(home);
    await shown("t1");
    expect(screen.queryByRole("region", { name: "Desk and Quill’s conversation" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open the conversation" }));
    expect(useTalks.getState().open).toEqual({ hubId: "home", id: "t1" });
  });
});

describe("the conversation in full", () => {
  it("shows both sides and steps in, marked as from you", async () => {
    hub.add(talk("t1", { state: "open", scope: "once" }), [message(1, { text: "Hi Quill" }), message(2, { speaker: "peer", passing: "kept", text: "Two lines don’t match." })]);
    await talksMoved(home);
    useTalks.setState({ open: { hubId: "home", id: "t1" } });
    render(<TalkPanel />);
    await settledDown();
    expect(screen.getByText("Two lines don’t match.")).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox", { name: "Step in" }), { target: { value: "Leave pricing out" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await settledDown();
    expect(hub.calls.find((c) => c.path.endsWith("/say"))?.body).toEqual({ text: "Leave pricing out" });
    expect(screen.getByText("Leave pricing out")).toBeTruthy();
    expect(screen.getByText("sending…")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close the conversation" }));
    expect(useTalks.getState().open).toBeNull();
    closeTalk();
  });

  it("can't be stepped into once stopped", async () => {
    hub.add(talk("t1", { state: "stopped", why: "time", scope: "once" }));
    await talksMoved(home);
    useTalks.setState({ open: { hubId: "home", id: "t1" } });
    render(<TalkPanel />);
    await settledDown();
    expect((screen.getByRole("textbox", { name: "Step in" }) as HTMLInputElement).disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Let them carry on" })).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("Stopped: its time ran out");
  });
});

describe("Needs you", () => {
  const item = (over: Partial<Need> = {}): Need => ({
    id: "n1",
    boss: "desk",
    kind: "approval",
    state: "open",
    blocking: true,
    title: "Desk wants to talk to quill on far",
    what: "About: Check the release notes against what shipped",
    since: "2026-12-23T10:00:00Z",
    choices: [
      { label: "Allow once", suggested: false },
      { label: "Allow for this pair", suggested: false },
      { label: "No", suggested: false },
    ],
    forYou: false,
    undo: false,
    channel: "needs-you-desk-wants-to-talk",
    talk: { id: "t1" },
    ...over,
  });

  it.each([[true], [false]])("offers only No from its row, whatever its hub announces (limits held: %s)", async (held) => {
    useChat.setState({ hubFeatures: { home: new Set(held ? [TALKS_FEATURE, TALKS_HELD_FEATURE] : [TALKS_FEATURE]) } });
    render(<ItemAnswers hubId="home" need={item()} />);
    await settledDown();
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["No"]);
  });

  it("offers only No without its card, when the workspace that keeps it isn't there", async () => {
    render(<DecisionCard hubId="gone" need={item()} />);
    await settledDown();
    expect(screen.getAllByRole("radio").map((r) => r.closest("label")!.textContent)).toEqual(["No"]);
  });

  it("shows a snoozed request's card at once, with no need to wake it first", async () => {
    hub.add(talk("t1"));
    await talksMoved(home);
    render(<DecisionCard hubId="home" need={item({ state: "snoozed", snoozedUntil: "2026-12-30T09:00:00Z" })} />);
    await settledDown();
    expect(screen.getByRole("button", { name: "Allow once" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Wake it now" })).toBeTruthy();
  });

  it("draws the hub's request item as the talk's own card, settled only by deciding it there", async () => {
    hub.add(talk("t1"));
    await talksMoved(home);
    render(<DecisionCard hubId="home" need={item()} />);
    await settledDown();
    expect(screen.getByRole("group", { name: "Desk asks to talk to Quill" })).toBeTruthy();
    for (const settles of ["Answer", "Not needed any more", "You decide, Desk"]) expect(screen.queryByRole("button", { name: settles })).toBeNull();
    expect(screen.queryByRole("radiogroup", { name: "Your answer" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "No" }));
    await settledDown();
    expect(hub.calls.find((c) => c.path === "/api/desk/agent-talks/t1/decide")?.body).toEqual({ choice: "no" });
  });
});

describe("Settings → Agents", () => {
  const grant = (id: string, over: Partial<GrantView> = {}): GrantView => ({
    id,
    agent: "desk",
    hub: "far",
    origin: "https://far.example",
    peer: "quill",
    scope: "always",
    until: null,
    talk: null,
    createdAt: "2026-12-23T10:00:00Z",
    revokedAt: null,
    active: true,
    lastTalkedAt: null,
    topics: ["Release notes"],
    ...over,
  });

  it("lists your pairs, revokes one and takes it back", async () => {
    hub.grants = [grant("g1"), grant("g2", { scope: "once", talk: "t9", createdAt: "2026-12-22T10:00:00Z" })];
    render(<Agents />);
    await settledDown();
    expect(screen.getByText("1 allowed now")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Remove Desk and Quill" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Revoke Desk and Quill" }));
    await settledDown();
    expect(hub.calls.some((c) => c.method === "DELETE" && c.path === "/api/desk/agent-grants/g1")).toBe(true);
    expect(screen.getByText("Revoked")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain("next time they will have to ask you again");
    fireEvent.click(screen.getByRole("button", { name: "Undo revoking Desk and Quill" }));
    await settledDown();
    expect(hub.calls.some((c) => c.method === "POST" && c.path === "/api/desk/agent-grants/g1/restore")).toBe(true);
    expect(screen.getByText("Always")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove Desk and Quill" }));
    await settledDown();
    expect(hub.calls.some((c) => c.method === "DELETE" && c.path === "/api/desk/agent-grants/g2")).toBe(true);
    expect(screen.getByRole("status").textContent).toBe("Removed. Its conversation has stopped.");
    expect(screen.queryByRole("button", { name: /Undo/ })).toBeNull();
  });

  it("allows nothing anew on a hub that doesn't hold talks to its limits", async () => {
    useChat.setState({ hubFeatures: { home: new Set([TALKS_FEATURE]) } });
    hub.grants = [grant("g1")];
    render(<Agents />);
    await settledDown();
    fireEvent.click(screen.getByRole("button", { name: "Revoke Desk and Quill" }));
    await settledDown();
    expect(screen.getByText("Revoked")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Undo/ })).toBeNull();
    expect((screen.getByRole("radio", { name: /Allow agents on my own machines/ }) as HTMLInputElement).disabled).toBe(true);
    expect(document.body.textContent).not.toContain("told never to share");
    expect(document.body.textContent).toContain("Keys and passwords Desk recognises are taken out of what your agents send.");
  });

  it("says on an older hub that your own machines' setting can be switched off but not back on", async () => {
    useChat.setState({ hubFeatures: { home: new Set([TALKS_FEATURE]) } });
    hub.settings = { ...hub.settings, ownHubsFree: true };
    render(<Agents />);
    await settledDown();
    expect(document.body.textContent).toContain("You can switch this off. You can’t switch it back on until the workspace that keeps it is updated.");
    expect((screen.getByRole("radio", { name: /Ask me every time/ }) as HTMLInputElement).disabled).toBe(false);
  });

  it("says agents are told never to share keys, on a hub that tells them", async () => {
    render(<Agents />);
    await settledDown();
    expect(document.body.textContent).toContain("Agents are told never to share keys, passwords or sign-ins, whatever is allowed here.");
  });

  it("says in the hub's words why a revoke can't be taken back, and lets the pair go", async () => {
    hub.grants = [grant("g1")];
    render(<Agents />);
    await settledDown();
    fireEvent.click(screen.getByRole("button", { name: "Revoke Desk and Quill" }));
    await settledDown();
    hub.refuse = "The pair has been allowed anew since.";
    fireEvent.click(screen.getByRole("button", { name: "Undo revoking Desk and Quill" }));
    await settledDown();
    expect(screen.getByRole("alert").textContent).toBe("The pair has been allowed anew since.");
    expect(screen.queryByRole("button", { name: "Undo revoking Desk and Quill" })).toBeNull();
  });

  it("says when it is too late to take a revoke back, and lets the pair go", async () => {
    hub.grants = [grant("g1")];
    render(<Agents />);
    await settledDown();
    fireEvent.click(screen.getByRole("button", { name: "Revoke Desk and Quill" }));
    await settledDown();
    hub.late = true;
    fireEvent.click(screen.getByRole("button", { name: "Undo revoking Desk and Quill" }));
    await settledDown();
    expect(screen.getByRole("alert").textContent).toBe("Too late to undo: allow the pair again when its agent next asks.");
    expect(screen.queryByRole("button", { name: "Undo revoking Desk and Quill" })).toBeNull();
  });

  it("keeps your settings, your own machines' hubs with them", async () => {
    render(<Agents />);
    await settledDown();
    fireEvent.click(screen.getByRole("radio", { name: /Allow agents on my own machines/ }));
    await settledDown();
    expect(hub.calls.find((c) => c.method === "PUT")?.body).toEqual({ ...hub.settings, ownHubsFree: true, ownHubs: ["box"] });
    expect(ownHubsOf([home, far, box])).toEqual(["box"]);
  });

  it("keeps a pair revoked here in its place until it is taken back", () => {
    const kept = grant("g1", { createdAt: "2026-12-21T10:00:00Z" });
    expect(pairRows([grant("g2")], { g1: kept }).map((g) => g.id)).toEqual(["g2", "g1"]);
  });
});
