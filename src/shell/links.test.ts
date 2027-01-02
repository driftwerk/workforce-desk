import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../platform", async (real) => ({ ...(await real<object>()), openUrl: vi.fn() }));
vi.mock("./navigate", () => ({ openTarget: vi.fn() }));

const { openUrl } = await import("../platform");
const { openTarget } = await import("./navigate");
const { useDesk } = await import("../hub/store");
const { deskLink, linkParts, openLink, parseDeskLink, parseLibraryLink, parseSetupLink, parseTicketLink, ticketLink } = await import("./links");
const { useBoard } = await import("../board/store");
const { useLibrary } = await import("../library/store");
const { useChat } = await import("../chat/store");
const { linkFrom, parseAgentLink, parseSessionLink, sessionLink } = await import("./hubLinks");

const ROOM = "6f1c2a4e-0b7d-4c55-9a51-3d2e8f9b1c07";
const MSG = "11111111-2222-4333-8444-555555555555";

beforeEach(() => {
  vi.mocked(openUrl).mockClear();
  vi.mocked(openTarget).mockClear();
  useDesk.setState({ rooms: { [ROOM]: { id: ROOM } as never }, error: null });
});

describe("desk links", () => {
  it("name a board's ticket too, and open it beside whatever shows", () => {
    expect(ticketLink(MSG)).toBe(`desk://ticket/${MSG}`);
    expect(parseTicketLink(`desk://ticket/${MSG.toUpperCase()}`)).toBe(MSG);
    expect(parseTicketLink(`desk://ticket/ACM-12`)).toBeNull();
    expect(parseDeskLink(ticketLink(MSG))).toBeNull();
    openLink(ticketLink(MSG));
    expect(useBoard.getState().open).toBe(MSG);
    expect(openTarget).not.toHaveBeenCalled();
    expect(openUrl).not.toHaveBeenCalled();
  });

  it("name a setup's card, and say so where it has ended", () => {
    const id = "0123456789abcdef0123456789abcdef";
    expect(parseSetupLink(`desk://setup/${id.toUpperCase()}`)).toBe(id);
    expect(parseSetupLink("desk://setup/nope")).toBeNull();
    // No card for it on screen: it has ended.
    openLink(`desk://setup/${id}`);
    expect(useDesk.getState().error).toBeTruthy();
    expect(openUrl).not.toHaveBeenCalled();
  });

  it("name a Library item, and open the Library at it", async () => {
    expect(parseLibraryLink(`desk://library/${MSG.toUpperCase()}`)).toBe(MSG);
    expect(parseLibraryLink("desk://library/nope")).toBeNull();
    useLibrary.setState({ items: { dw: [{ id: MSG } as never] } });
    openLink(`desk://library/${MSG}`);
    await vi.waitFor(() => expect(useDesk.getState().view).toBe("library"));
    expect(useLibrary.getState().picked).toEqual({ hubId: "dw", id: MSG });
    expect(openUrl).not.toHaveBeenCalled();
  });

  it("name a room message, and nothing else", () => {
    expect(deskLink({ room: ROOM, message: MSG })).toBe(`desk://room/${ROOM}/msg/${MSG}`);
    expect(parseDeskLink(deskLink({ room: ROOM, message: MSG }))).toEqual({ room: ROOM, message: MSG });
    expect(parseDeskLink(`desk://room/${ROOM}`)).toBeNull();
    expect(parseDeskLink(`desk://room/x/msg/y`)).toBeNull();
    expect(parseDeskLink("https://example.com")).toBeNull();
  });

  it("open in Desk, and other links as the system does", () => {
    openLink(deskLink({ room: ROOM, message: MSG }));
    expect(openTarget).toHaveBeenCalledWith({ kind: "room", roomId: ROOM, threadId: null, messageId: MSG });
    openLink("https://example.com/a");
    expect(openUrl).toHaveBeenCalledWith("https://example.com/a");
  });

  it("say so for a room this computer doesn't have", () => {
    openLink(deskLink({ room: "99999999-2222-4333-8444-555555555555", message: MSG }));
    expect(openTarget).not.toHaveBeenCalled();
    expect(useDesk.getState().error?.plain).toBe("That message isn’t in any of your rooms.");
  });
});

describe("links in plain text", () => {
  it("split out http(s) and desk links, leaving a sentence's punctuation", () => {
    expect(linkParts(`See https://example.com/a?b=1, and desk://room/${ROOM}/msg/${MSG}.`)).toEqual([
      { kind: "text", text: "See " },
      { kind: "link", text: "https://example.com/a?b=1", url: "https://example.com/a?b=1" },
      { kind: "text", text: ", and " },
      { kind: "link", text: `desk://room/${ROOM}/msg/${MSG}`, url: `desk://room/${ROOM}/msg/${MSG}` },
      { kind: "text", text: "." },
    ]);
    expect(linkParts("no links here")).toEqual([{ kind: "text", text: "no links here" }]);
  });
});

describe("a hub's links", () => {
  const SESSION = "5b0e6a4c-0000-4000-8000-000000000001";

  it("name a session or an agent, and nothing else", () => {
    expect(parseSessionLink(`desk://session/${SESSION.toUpperCase()}`)).toBe(SESSION);
    expect(parseSessionLink("desk://session/nope")).toBeNull();
    expect(parseAgentLink("desk://agent/atlas")).toEqual({ hub: null, agent: "atlas" });
    expect(parseAgentLink("desk://agent/Team/atlas")).toEqual({ hub: "team", agent: "atlas" });
    expect(parseAgentLink("desk://agent/a/b/c")).toBeNull();
    expect(parseAgentLink(`desk://session/${SESSION}`)).toBeNull();
  });

  it("from another hub keep the web and its agents, and drop what only its own Desk has", () => {
    expect(linkFrom("team", "https://example.com/run/1")).toBe("https://example.com/run/1");
    expect(linkFrom("team", "desk://agent/atlas")).toBe("desk://agent/team/atlas");
    expect(linkFrom("team", "desk://agent/lab/atlas")).toBe("desk://agent/lab/atlas");
    expect(linkFrom("team", `desk://session/${SESSION}`)).toBeNull();
    expect(linkFrom("team", `desk://room/${ROOM}/msg/${MSG}`)).toBeNull();
  });

  it("open a session on this computer, and say so of one that isn't", () => {
    useDesk.setState({ sessions: { [SESSION]: { id: SESSION } as never }, error: null });
    openLink(`desk://session/${SESSION}`);
    expect(openTarget).toHaveBeenCalledWith({ kind: "session", sessionId: SESSION }, { beside: true });
    vi.mocked(openTarget).mockClear();
    useDesk.setState({ sessions: {} });
    openLink(`desk://session/${SESSION}`);
    expect(openTarget).not.toHaveBeenCalled();
    expect(useDesk.getState().error).toBeTruthy();
  });

  it("open another machine's session, named with its machine or by its id alone", () => {
    const key = `dev box/${SESSION}`;
    expect(sessionLink(SESSION)).toBe(`desk://session/${SESSION}`);
    expect(sessionLink(key)).toBe(`desk://session/dev%20box/${SESSION}`);
    expect(parseSessionLink(sessionLink(key))).toBe(key);
    expect(parseSessionLink(`desk://session/%E0%A4%A/${SESSION}`)).toBeNull();
    useDesk.setState({ sessions: { [key]: { id: SESSION, machine: "dev box" } as never }, error: null });
    for (const url of [sessionLink(key), `desk://session/${SESSION}`]) {
      vi.mocked(openTarget).mockClear();
      openLink(url);
      expect(openTarget).toHaveBeenCalledWith({ kind: "session", sessionId: key }, { beside: true });
    }
    expect(useDesk.getState().error).toBeNull();
  });

  it("open an agent on the hub it names, this computer's when it names none", () => {
    useChat.setState({
      hubs: [{ id: "local", local: true } as never, { id: "team", local: false } as never],
      roster: [{ hubId: "local", id: "atlas" } as never, { hubId: "team", id: "scout" } as never],
    });
    openLink("desk://agent/atlas");
    expect(openTarget).toHaveBeenLastCalledWith({ kind: "agent", key: "local/atlas" });
    openLink("desk://agent/team/scout");
    expect(openTarget).toHaveBeenLastCalledWith({ kind: "agent", key: "team/scout" });
    vi.mocked(openTarget).mockClear();
    useDesk.setState({ error: null });
    openLink("desk://agent/scout");
    expect(openTarget).not.toHaveBeenCalled();
    expect(useDesk.getState().error).toBeTruthy();
    expect(openUrl).not.toHaveBeenCalled();
  });
});
