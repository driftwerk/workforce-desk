import { act, cleanup, render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChat } from "../chat/store";
import { reveal } from "../grids/windows";
import { useDesk } from "../hub/store";
import type { Room, RoomMessage, Session } from "../hub/types";
import { openUrl } from "../platform";
import { openAgent, openAgentBeside } from "../rooms/AgentPanel";
import { requestFocus, useFocus, useFocusRequest } from "./focus";
import { openTarget, targetOfItem } from "./navigate";
import { useThreads } from "../threads/store";
import { useUi } from "./ui";

vi.mock("../grids/windows", () => ({ reveal: vi.fn(() => false) }));
vi.mock("../platform", async (real) => ({ ...(await real<object>()), openUrl: vi.fn() }));
vi.mock("../rooms/AgentPanel", () => ({ openAgent: vi.fn(), openAgentBeside: vi.fn() }));

const message = (id: string): RoomMessage => ({ id, roomId: "r1", threadId: null, author: "you", content: "hi", hop: 0, createdAt: "" });

beforeEach(() => {
  vi.mocked(reveal).mockReturnValue(false);
  useDesk.setState({
    sessions: { "s-1": { id: "s-1" } as Session },
    rooms: { r1: { id: "r1" } as Room },
    timelines: { r1: [message("m-1")] },
    openId: null,
    activeRoom: null,
    view: "dashboard",
    hub: null,
  });
  useChat.setState({ roster: [{ hubId: "b", id: "scout", name: "Scout", model: null, provider: null, isDefault: false }] });
  useFocus.setState({ where: null, nonce: 0 });
  useUi.setState({ roomThreads: {} });
  vi.mocked(openAgent).mockClear();
  vi.mocked(openAgentBeside).mockClear();
  vi.mocked(reveal).mockClear();
});
afterEach(cleanup);

describe("going to a target", () => {
  it("shows a session where a grid shows it, else opens its card, and focuses its terminal to reply", () => {
    vi.mocked(reveal).mockReturnValueOnce(true);
    openTarget({ kind: "session", sessionId: "s-1" });
    expect(reveal).toHaveBeenCalledWith({ kind: "session", sessionId: "s-1" });
    expect(useDesk.getState().openId).toBeNull();
    openTarget({ kind: "session", sessionId: "s-1" }, { reply: true });
    expect(useDesk.getState().openId).toBe("s-1");
    expect(useFocus.getState().where).toBe("session:s-1");
    openTarget({ kind: "session", sessionId: "unknown" });
    expect(reveal).toHaveBeenCalledTimes(2);
  });

  it("opens an agent's DM on any hub where Desk shows it, its composer focused to reply", () => {
    openTarget({ kind: "agent", key: "b/scout" }, { reply: true });
    expect(openAgent).toHaveBeenCalledWith("b/scout");
    expect(useFocus.getState().where).toBe("agent:b/scout");
    openTarget({ kind: "agent", key: "b/nobody" });
    expect(openAgent).toHaveBeenCalledTimes(1);
  });

  it("opens a session's card or an agent's DM beside, even where a grid shows it", () => {
    vi.mocked(reveal).mockReturnValue(true);
    openTarget({ kind: "session", sessionId: "s-1" }, { beside: true });
    expect(useDesk.getState().openId).toBe("s-1");
    openTarget({ kind: "agent", key: "b/scout" }, { beside: true });
    expect(openAgentBeside).toHaveBeenCalledWith("b/scout");
    expect(openAgent).not.toHaveBeenCalled();
    expect(reveal).not.toHaveBeenCalled();
  });

  it("replies beside, its composer or terminal focused there; a room or Slack, which the panel can't show, opens where it is", async () => {
    vi.mocked(reveal).mockReturnValue(true);
    openTarget({ kind: "session", sessionId: "s-1" }, { beside: true, reply: true });
    expect(useDesk.getState().openId).toBe("s-1");
    expect(useFocus.getState().where).toBe("session:s-1");
    openTarget({ kind: "agent", key: "b/scout" }, { beside: true, reply: true });
    expect(openAgentBeside).toHaveBeenCalledWith("b/scout");
    expect(useFocus.getState().where).toBe("agent:b/scout");
    expect(reveal).not.toHaveBeenCalled();
    openTarget({ kind: "room", roomId: "r1", threadId: "m-1" }, { beside: true, reply: true });
    await vi.waitFor(() => expect(useFocus.getState().where).toBe("room:r1/m-1"));
    expect(useDesk.getState().activeRoom).toBe("r1");
    openTarget({ kind: "slack", url: "https://slack.com/app_redirect?channel=C1" }, { beside: true, reply: true });
    expect(openUrl).toHaveBeenCalledWith("https://slack.com/app_redirect?channel=C1");
  });

  it("opens a room at its thread, or its main timeline when the thread is gone", async () => {
    openTarget({ kind: "room", roomId: "r1", threadId: "m-1" }, { reply: true });
    await vi.waitFor(() => expect(useFocus.getState().where).toBe("room:r1/m-1"));
    expect(useDesk.getState().activeRoom).toBe("r1");
    expect(useUi.getState().roomThreads).toEqual({ r1: "m-1" });
    openTarget({ kind: "room", roomId: "r1", threadId: "m-gone" }, { reply: true });
    await vi.waitFor(() => expect(useFocus.getState().where).toBe("room:r1"));
    expect(useUi.getState().roomThreads).toEqual({});
  });

  it("opens a thread older than the room's latest messages at the thread", async () => {
    const reply = { ...message("m-r"), threadId: "m-old" };
    useDesk.setState({
      hub: { roomMessages: vi.fn(async (_: string, q?: { thread?: string }) => (q?.thread === "m-old" ? [reply] : [])) } as never,
    });
    openTarget({ kind: "room", roomId: "r1", threadId: "m-old" }, { reply: true });
    await vi.waitFor(() => expect(useFocus.getState().where).toBe("room:r1/m-old"));
    expect(useUi.getState().roomThreads).toEqual({ r1: "m-old" });
  });

  it("opens a room at a message, in its thread when it's a reply, and flashes it", async () => {
    const reveal = vi.fn(async (_room: string, id: string) => (id === "m-reply" ? { thread: "m-1" } : null));
    const fail = vi.fn();
    useDesk.setState({ reveal, fail } as never);
    openTarget({ kind: "room", roomId: "r1", threadId: null, messageId: "m-reply" }, { reply: true });
    await vi.waitFor(() => expect(useFocus.getState().where).toBe("room:r1/m-1"));
    expect(useUi.getState().roomThreads).toEqual({ r1: "m-1" });
    expect(useUi.getState().flash).toMatchObject({ id: "m-reply" });
    openTarget({ kind: "room", roomId: "r1", threadId: null, messageId: "m-gone" });
    await vi.waitFor(() => expect(fail).toHaveBeenCalledWith("That message isn’t there any more."));
  });

  it("opens Slack in the browser", () => {
    openTarget({ kind: "slack", url: "https://slack.com/app_redirect?channel=C1" });
    expect(openUrl).toHaveBeenCalledWith("https://slack.com/app_redirect?channel=C1");
  });

  it("knows where a sidebar item opens", () => {
    expect(targetOfItem("session:s-1")).toEqual({ kind: "session", sessionId: "s-1" });
    expect(targetOfItem("agent:b/scout")).toEqual({ kind: "agent", key: "b/scout" });
    expect(targetOfItem("other")).toBeNull();
  });
});

function Field({ where }: { where: string }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useFocusRequest(where, ref);
  return <textarea ref={ref} aria-label={where} />;
}

describe("asking for focus", () => {
  it("focuses the composer asked for, even one shown after the asking, once", () => {
    requestFocus("agent:b/scout");
    const { getByLabelText } = render(
      <>
        <Field where="agent:b/other" />
        <Field where="agent:b/scout" />
      </>,
    );
    expect(document.activeElement).toBe(getByLabelText("agent:b/scout"));
    expect(useFocus.getState().where).toBeNull();
    act(() => (getByLabelText("agent:b/other") as HTMLElement).focus());
    act(() => requestFocus("agent:b/scout"));
    expect(document.activeElement).toBe(getByLabelText("agent:b/scout"));
  });
});

describe("asking for the stage", () => {
  it("steps a covering Threads view back for anything but an agent's thread, a room's opening in its room", () => {
    const before = useThreads.getState().stageAsks;
    openTarget({ kind: "room", roomId: "r", threadId: null });
    expect(useThreads.getState().stageAsks).toBe(before + 1);
    openTarget({ kind: "thread", ref: { kind: "dm", hub: "dw", agent: "kestrel", parent: "p1" } });
    expect(useThreads.getState().stageAsks).toBe(before + 1);
    openTarget({ kind: "thread", ref: { kind: "room", room: "r1", thread: "m-1" } });
    expect(useThreads.getState().stageAsks).toBe(before + 2);
  });
});

describe("a thread target", () => {
  it("opens that thread on the stage's far right over its agent's chat, without the list", () => {
    useThreads.setState({ open: false, selected: null });
    const openDm = vi.fn();
    useChat.setState({ openDm });
    const ref = { kind: "dm", hub: "dw", agent: "kestrel", parent: "p1" } as const;
    openTarget({ kind: "thread", ref });
    expect(useThreads.getState()).toMatchObject({ open: false, selected: ref });
    expect(useDesk.getState()).toMatchObject({ openId: null, activeRoom: null });
    expect(openDm).toHaveBeenCalledWith("dw/kestrel");
  });

  it("brings its agent's chat tab back where another of its tabs shows", () => {
    const openDm = vi.fn();
    useChat.setState({ openDm, activeAgent: "dw/kestrel" });
    useDesk.setState({ view: "rooms", activeRoom: null });
    useUi.getState().setAgentTab("dw/kestrel", "settings");
    openTarget({ kind: "thread", ref: { kind: "dm", hub: "dw", agent: "kestrel", parent: "p1" } });
    expect(useUi.getState().agentTabs["dw/kestrel"]).toBe("chat");
    expect(useThreads.getState().selected).toMatchObject({ parent: "p1" });
  });
});
