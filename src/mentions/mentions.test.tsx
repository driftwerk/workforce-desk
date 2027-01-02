import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useBoard } from "../board/store";
import { ticket } from "../board/testing";
import type { ChatMessage } from "../chat/types";
import { useDesk } from "../hub/store";
import type { DeskExtras, Session, Ticket } from "../hub/types";
import { Draft } from "../rooms/Draft";
import { Message } from "../rooms/Message";
import { DeskRichHost } from "../shell/richHost";
import { AgentMarkdown } from "./AgentMarkdown";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve()) }));

const TICKET = "0f3c2a9e-1b2c-4d5e-8f90-123456789abc";
const WEB = "5b0e6a4c-0000-4000-8000-000000000001";
const BOX = "5b0e6a4c-0000-4000-8000-000000000002";
const ON_BOX = `devbox/${BOX}`;

const session = (id: string, name: string, over: Partial<Session> = {}): Session => ({ id, name, state: "working", engine: "claude", live: true, pending: null, ...over }) as Session;
const withSessions = (...sessions: [string, Session][]) => useDesk.setState({ sessions: Object.fromEntries(sessions) });
const withTicket = (over: Partial<Ticket> = {}) => useBoard.setState({ tickets: { [TICKET]: ticket(12, { id: TICKET, title: "Fix the login", state: "doing", ...over }) } });
const linked = (...ids: string[]): Partial<Ticket> => ({ links: ids.map((id) => ({ kind: "session", session: id })) });

const say = (content: string, over: Partial<ChatMessage> = {}) =>
  render(<Message message={{ id: "m1", role: "assistant", content, at: "", status: "complete", tools: [], ...over }} author="Atlas" onSubmitForm={() => true} />);
const links = () => screen.queryAllByRole("link").map((a) => a.getAttribute("aria-label") ?? a.textContent);

beforeEach(() => {
  useDesk.setState({ sessions: {}, openId: null, detached: false, error: null });
  useBoard.setState({ tickets: {}, open: null });
});
afterEach(cleanup);

describe("an agent's message", () => {
  it("links a ticket it mentions, which opens on the board", () => {
    withTicket();
    say("I finished **ACM-12**, not ACM-99 or `ACM-12`.");
    expect(links()).toEqual(["Open ticket ACM-12: Fix the login, Doing"]);
    fireEvent.click(screen.getByRole("link"));
    expect(useBoard.getState().open).toBe(TICKET);
  });

  it("links a session it mentions, which opens beside the view, another machine's too", () => {
    withSessions([WEB, session(WEB, "Search Index")], [ON_BOX, session(BOX, "acme-12-login", { machine: "devbox", state: "closed" })]);
    say("Search Index waits on acme-12-login.");
    expect(links()).toEqual(["Open session Search Index, working", "Open session acme-12-login, closed"]);
    fireEvent.click(screen.getByRole("link", { name: /^Open session Search Index/ }));
    expect(useDesk.getState().openId).toBe(WEB);
    fireEvent.click(screen.getByRole("link", { name: /^Open session acme-12-login/ }));
    expect(useDesk.getState().openId).toBe(ON_BOX);
  });

  it("links both in a table's cells", () => {
    withTicket();
    withSessions([WEB, session(WEB, "Search Index")]);
    say("| Ticket | Session |\n| --- | --- |\n| ACM-12 | Search Index |\n| `ACM-12` | **Search Index** |");
    const cells = screen.getAllByRole("cell").map((c) => within(c).queryByRole("link")?.getAttribute("aria-label") ?? null);
    expect(cells).toEqual(["Open ticket ACM-12: Fix the login, Doing", "Open session Search Index, working", null, "Open session Search Index, working"]);
  });

  it("shows a ticket's sessions beside it, and only those that need you while any does", () => {
    withTicket(linked(WEB, BOX));
    withSessions([WEB, session(WEB, "Search Index")], [ON_BOX, session(BOX, "ACM-12 Login page", { machine: "devbox" })]);
    say("ACM-12 is under way.");
    const beside = () => within(screen.getByRole("group", { name: "Sessions on ACM-12" })).getAllByRole("link").map((a) => a.textContent);
    expect(beside()).toEqual(["Search Index", "Login page"]);
    act(() => withSessions([WEB, session(WEB, "Search Index")], [ON_BOX, session(BOX, "ACM-12 Login page", { machine: "devbox", state: "blocked" })]));
    expect(beside()).toEqual(["Login page"]);
    fireEvent.click(within(screen.getByRole("group")).getByRole("link"));
    expect(useDesk.getState().openId).toBe(ON_BOX);
    act(() => withSessions([WEB, session(WEB, "Search Index")], [ON_BOX, session(BOX, "ACM-12 Login page", { machine: "devbox", state: "blocked", bossHas: "Sarah" })]));
    expect(beside()).toEqual(["Search Index", "Login page"]);
  });

  it("takes a session named as its ticket for the ticket, with the session beside it", () => {
    withTicket();
    withSessions([WEB, session(WEB, "ACM-12")]);
    const { container } = say("ACM-12 is done.");
    expect(links()).toEqual(["Open ticket ACM-12: Fix the login, Doing", "Open session ACM-12, working"]);
    expect(container.querySelector(".mention-beside")?.textContent).toBe("session");
  });

  it("keeps an agent's code and words as written beside what it links", () => {
    withTicket();
    const { container } = say("<b>Steps</b>\n```sh\ngit log ACM-12\n\ngit show ACM-12\n```\n\nC:\\work\\ACM-12 is done!ACM-12 and ACM-12");
    expect(container.querySelector("pre")?.textContent).toContain("git show ACM-12");
    expect(container.textContent).not.toContain("desk://");
    expect(container.textContent).toContain("C:\\work\\ACM-12 is done!ACM-12 and ACM-12");
    expect(links()).toHaveLength(1);
  });

  it("names both its own words and the session where an agent links one in other words", () => {
    withSessions([WEB, session(WEB, "Search Index")]);
    say(`Look at [it](desk://session/${WEB}).`);
    expect(links()).toEqual(["it: Open session Search Index, working"]);
  });

  it("is words again once what it mentions is gone", () => {
    withTicket();
    withSessions([WEB, session(WEB, "Search Index")]);
    const { container } = say("Search Index took ACM-12.");
    expect(links()).toHaveLength(2);
    act(() => {
      useDesk.setState({ sessions: {} });
      useBoard.setState({ tickets: {} });
    });
    expect(links()).toEqual([]);
    expect(container.querySelector(".wf-md")?.textContent?.trim()).toBe("Search Index took ACM-12.");
  });

  it("keeps a link's own words when it links a ticket itself", () => {
    withTicket();
    say(`See [the plan](desk://ticket/${TICKET}) and [it](desk://session/${WEB}).`);
    expect(links()).toEqual(["the plan", "it"]);
  });
});

describe("everywhere else an agent's words are drawn", () => {
  beforeEach(() => withTicket());
  const one = ["Open ticket ACM-12: Fix the login, Doing"];

  it("links them in an update, a question and an error, and in what you wrote", () => {
    const update: DeskExtras = { update: { said: [{ headline: "ACM-12 is merged.", ids: ["ACM-12"] }] } } as unknown as DeskExtras;
    say("", { delivery: "update", desk: update });
    expect(links()).toEqual([...one, ...one]);
    cleanup();
    say("Merge ACM-12 now?", { delivery: "question", desk: { questions: ["q1"] } as unknown as DeskExtras });
    expect(links()).toEqual(one);
    cleanup();
    say("ACM-12 failed", { status: "error" });
    expect(links()).toEqual(one);
    cleanup();
    say("Look at ACM-12", { role: "user" });
    expect(links()).toEqual(one);
  });

  it("links them in a draft as it arrives, but not at its unfinished end", () => {
    const draft = (text: string, state: string) => <DeskRichHost><Draft roomId="r1" name="Atlas" draft={{ id: "d1", member: "local/atlas", threadId: null, state, text, prompts: [], tools: [], steps: [], attachments: [], startedAt: 0 } as never} /></DeskRichHost>;
    const { rerender } = render(draft("On ACM-12", "streaming"));
    expect(links()).toEqual([]);
    rerender(draft("On ACM-12 now", "streaming"));
    expect(links()).toEqual(one);
  });
});

describe("a long conversation", () => {
  it("reads no message again while its sessions work and its tickets move", () => {
    withTicket(linked(WEB));
    withSessions([WEB, session(WEB, "Search Index")]);
    const { container } = render(
      <DeskRichHost>
        <AgentMarkdown text="Search Index has ACM-12" />
      </DeskRichHost>,
    );
    const paragraph = container.querySelector("p");
    const link = screen.getAllByRole("link")[0];
    act(() => withSessions([WEB, session(WEB, "Search Index", { state: "asking" })]));
    act(() => withTicket({ ...linked(WEB), state: "done" }));
    expect(container.querySelector("p")).toBe(paragraph);
    expect(screen.getAllByRole("link")[0]).toBe(link);
    expect(links()).toEqual(["Open session Search Index, needs you · asked", "Open ticket ACM-12: Fix the login, Done", "Open session Search Index, needs you · asked"]);
  });
});
