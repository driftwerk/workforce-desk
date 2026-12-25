import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../shell/links", () => ({ openLink: vi.fn() }));
vi.mock("../shell/navigate", () => ({ openTarget: vi.fn() }));
vi.mock("../rooms/AgentPanel", () => ({ openAgent: vi.fn() }));
vi.mock("../platform", async (original) => ({ ...(await original<typeof import("../platform")>()), focusMainWindow: vi.fn(() => Promise.resolve()) }));

const { openLink } = await import("../shell/links");
const { openTarget } = await import("../shell/navigate");
const { openAgent } = await import("../rooms/AgentPanel");
const { focusMainWindow } = await import("../platform");
const { useDesk } = await import("../hub/store");
const { useChat } = await import("../chat/store");
const { useUi } = await import("../shell/ui");
const { openingOf, openNotice } = await import("./open");

afterEach(() => {
  vi.clearAllMocks();
  useDesk.setState({ sessions: {}, rooms: {} });
  useUi.getState().setFlash(null);
});

describe("where a notification's Open goes", () => {
  it("goes to its web address, else the session or room this computer has, else the agent's conversation", () => {
    useDesk.setState({ sessions: { "s-1": {} as never }, rooms: { "r-1": {} as never } });
    expect(openingOf({ agentKey: "dw/ada", open: { url: "https://x.dev/pr/1" } })).toEqual({ url: "https://x.dev/pr/1" });
    expect(openingOf({ agentKey: "dw/ada", open: { url: "javascript:alert(1)" } })).toEqual({ agent: "dw/ada" });
    expect(openingOf({ agentKey: "dw/ada", open: { session: "s-1" } })).toEqual({ session: "s-1" });
    expect(openingOf({ agentKey: "dw/ada", open: { session: "elsewhere" } })).toEqual({ agent: "dw/ada" });
    expect(openingOf({ agentKey: "dw/ada", open: { room: "r-1" } })).toEqual({ room: "r-1" });
    expect(openingOf({ agentKey: "dw/ada" })).toEqual({ agent: "dw/ada" });
  });

  it("finds a machine's session by its own id, under the key Desk holds it by", () => {
    useDesk.setState({ sessions: { "box/s-2": { id: "s-2" } as never, "s-3": { id: "s-3" } as never, "a/s-4": { id: "s-4" } as never, "b/s-4": { id: "s-4" } as never } });
    expect(openingOf({ agentKey: "dw/ada", open: { session: "s-2" } })).toEqual({ session: "box/s-2" });
    expect(openingOf({ agentKey: "dw/ada", open: { session: "s-3" } })).toEqual({ session: "s-3" });
    expect(openingOf({ agentKey: "dw/ada", open: { session: "s-4" } })).toEqual({ agent: "dw/ada" });
    openNotice({ agentKey: "dw/ada", open: { session: "s-2" } });
    expect(openTarget).toHaveBeenCalledWith({ kind: "session", sessionId: "box/s-2" });
  });

  it("opens a web address as a chat's links do, leaving Desk where it is", () => {
    openNotice({ agentKey: "dw/ada", messageId: "m1", open: { url: "https://x.dev/pr/1" } });
    expect(openLink).toHaveBeenCalledWith("https://x.dev/pr/1");
    expect(focusMainWindow).not.toHaveBeenCalled();
  });

  it("brings Desk forward at its session or room", () => {
    useDesk.setState({ sessions: { "s-1": {} as never }, rooms: { "r-1": {} as never } });
    openNotice({ agentKey: "dw/ada", open: { session: "s-1" } });
    openNotice({ agentKey: "dw/ada", open: { room: "r-1" } });
    expect(openTarget).toHaveBeenNthCalledWith(1, { kind: "session", sessionId: "s-1" });
    expect(openTarget).toHaveBeenNthCalledWith(2, { kind: "room", roomId: "r-1", threadId: null });
    expect(focusMainWindow).toHaveBeenCalledTimes(2);
  });

  it("else opens the agent's conversation at its message, reading around it when it isn't shown", async () => {
    const showAround = vi.fn(() => Promise.resolve());
    useChat.setState({ showAround, histories: {}, roster: [{ hubId: "dw", id: "ada", name: "Ada" } as never] });
    expect(await openNotice({ agentKey: "dw/ada", messageId: "m1" })).toBe(true);
    expect(openAgent).toHaveBeenCalledWith("dw/ada");
    expect(useUi.getState().flash?.id).toBe("m1");
    expect(showAround).toHaveBeenCalledWith("dw/ada", "m1");
  });

  it("opens nothing for an agent gone from your roster", async () => {
    useChat.setState({ roster: [] });
    expect(await openNotice({ agentKey: "dw/gone", messageId: "m1" })).toBe(false);
    expect(openAgent).not.toHaveBeenCalled();
    expect(focusMainWindow).not.toHaveBeenCalled();
  });
});
