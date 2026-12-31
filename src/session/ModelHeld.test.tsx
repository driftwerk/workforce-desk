import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChat } from "../chat/store";
import { NeedRow } from "../floor/NeedRow";
import { useFloor } from "../floor/store";
import { hub as account, need, session as who } from "../floor/testing";
import { HubError } from "../hub/client";
import { useDesk } from "../hub/store";
import type { ModelHeld, Session } from "../hub/types";
import { lined } from "../line/testing";
import { Approval } from "./Approval";
import { HeldLine, HoldActions, HoldDialog, restartWords, UNSENT_MS, useHoldAsk } from "./ModelHeld";
import { SessionCard } from "./SessionCard";
import { useUnderWay } from "./underWay";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve()) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})), emitTo: vi.fn(() => Promise.resolve()) }));
vi.mock("./Terminal", () => ({ Terminal: () => <input aria-label="terminal" /> }));
vi.mock("@workforce/rich", () => ({
  RichMarkdown: ({ text }: { text: string }) => text,
  RichHostProvider: ({ children }: { children: ReactNode }) => children,
}));

const FABLE: ModelHeld = { model: "fable", until: "2026-11-06T16:00:00Z" };
const LINE = "This may be charged: its login has run out for Fable, which this session uses or may be using.";
const TRY = "Try it, it may be charged";
const WORK = { id: "a-w", name: "Work" } as Session["account"];
const denied = { ask: "Stopped: Bash was not allowed", why: "", options: null, denied: { tool: "Bash(npm test)", detail: "npm test", reason: "", allowable: true } };
/** Longer than an error is shown elsewhere. */
const REFUSED = `Desk didn't go ahead: ${"this session was started on another sign-in than this computer has now. ".repeat(5)}`.trim();

const hub = {
  switchAccountAnyway: vi.fn((_id: string, _account: string | null) => Promise.resolve({})),
  restart: vi.fn((_id: string) => Promise.resolve({})),
  allowAsked: vi.fn((_id: string) => Promise.resolve()),
  dismissAsked: vi.fn((_id: string) => Promise.resolve()),
  lineThread: vi.fn((_id: string) => Promise.resolve([])),
};

const put = (more: Partial<Session> = {}): Session => {
  const s = lined({ modelHeld: FABLE, account: WORK, ...more });
  useDesk.setState((d) => ({ sessions: { ...d.sessions, [s.id]: s } }));
  return s;
};

/** A session's buttons, following it as events replace it, and the dialogs. */
function Shown({ id = "s1", part: Part = HoldActions }: { id?: string; part?: (p: { session: Session }) => ReactNode }) {
  const s = useDesk((d) => d.sessions[id]);
  return (
    <>
      {s && <Part session={s} />}
      <HoldDialog />
    </>
  );
}

const button = (name: string | RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;
const press = (name: string | RegExp) => act(async () => void fireEvent.click(button(name)));
const dialog = () => screen.getByRole("dialog");
const inDialog = (name: string) => act(async () => void fireEvent.click(within(dialog()).getByRole("button", { name })));
const later = <T,>() => {
  let yes!: (v: T) => void;
  let no!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => ([yes, no] = [a, b]));
  return { promise, yes, no };
};

beforeEach(() => {
  Object.values(hub).forEach((f) => f.mockReset().mockResolvedValue({} as never));
  hub.lineThread.mockResolvedValue([]);
  useHoldAsk.setState({ asking: null, unsent: {} });
  useUnderWay.setState({ doing: {}, allow: {}, hold: {} });
  useDesk.setState({ hub: hub as never, sessions: {}, error: null });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the line beside where the person writes", () => {
  it("names the model the hub sent, with no button, for any session that is held", () => {
    const { rerender, container } = render(<HeldLine session={put()} />);
    expect(container.textContent).toBe(LINE);
    expect(screen.queryByRole("button")).toBeNull();
    rerender(<HeldLine session={put({ modelHeld: { model: "opus", until: null } })} />);
    expect(container.textContent).toContain("has run out for Opus,");
    for (const s of [put({ terminalId: "t1" }), put({ origin: "external" }), put({ live: false, state: "stopped" })]) {
      rerender(<HeldLine session={s} />);
      expect(container.textContent).toBe(LINE);
    }
    rerender(<HeldLine session={put({ modelHeld: undefined })} />);
    expect(container.textContent).toBe("");
  });

  it("comes and goes in the session's card, once, leaving the terminal its focus and what was typed", async () => {
    const view = render(<SessionCard session={put({ modelHeld: undefined })} />);
    await act(async () => {});
    expect(screen.queryByText(LINE)).toBeNull();
    const terminal = screen.getByLabelText("terminal") as HTMLInputElement;
    terminal.focus();
    fireEvent.change(terminal, { target: { value: "run the tests" } });
    view.rerender(<SessionCard session={put()} />);
    expect(screen.getAllByText(LINE)).toHaveLength(1);
    expect(screen.getByLabelText("terminal")).toBe(terminal);
    expect(terminal.value).toBe("run the tests");
    expect(document.activeElement).toBe(terminal);
    view.rerender(<SessionCard session={put({ modelHeld: undefined })} />);
    expect(screen.queryByText(LINE)).toBeNull();
    expect(document.activeElement).toBe(terminal);
  });
});

describe("trying it anyway", () => {
  it("says what may happen first, with Cancel focused, and sends the login it is on once accepted", async () => {
    put();
    render(<Shown />);
    await press("Try it anyway…");
    expect(within(dialog()).getByRole("heading").textContent).toBe("This may be charged");
    expect(dialog().textContent).toContain(
      "Work has run out for Fable. If you go on, this session may start working again straight away, and its turns may be charged as extra usage. Messages waiting for this session then go in. Messages waiting for other sessions on this login may go in too, and may be charged.",
    );
    expect(document.activeElement?.textContent).toBe("Cancel");
    expect(hub.switchAccountAnyway).not.toHaveBeenCalled();
    await inDialog(TRY);
    expect(hub.switchAccountAnyway).toHaveBeenCalledExactlyOnceWith("s1", "a-w");
    expect(screen.queryByRole("dialog")).toBeNull();
    // The person's Allow is never pressed for them.
    expect(hub.allowAsked).not.toHaveBeenCalled();
    act(() => void put({ modelHeld: undefined }));
    expect(screen.queryByRole("button")).toBeNull();
  });

  it.each(["Cancel", "Close", "Escape"])("sends nothing on %s", async (how) => {
    put();
    render(<Shown />);
    await press("Try it anyway…");
    if (how === "Escape") await act(async () => void fireEvent.keyDown(document.activeElement!, { key: "Escape" }));
    else await inDialog(how);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(hub.switchAccountAnyway).not.toHaveBeenCalled();
    expect(button("Try it anyway…").disabled).toBe(false);
  });

  it("names this computer's sign-in, and sends it as null", async () => {
    put({ account: null });
    render(<Shown />);
    await press("Try it anyway…");
    expect(dialog().textContent).toContain("This computer’s sign-in has run out for Fable.");
    await inDialog(TRY);
    expect(hub.switchAccountAnyway).toHaveBeenCalledExactlyOnceWith("s1", null);
  });

  it("shows why the hub didn't go ahead, whole, and offers no second yes; then what is offered now", async () => {
    put();
    hub.switchAccountAnyway.mockRejectedValueOnce(new HubError(409, REFUSED));
    render(<Shown />);
    await press("Try it anyway…");
    await inDialog(TRY);
    expect(dialog().textContent).toContain(REFUSED);
    expect(within(dialog()).queryByRole("button", { name: TRY })).toBeNull();
    act(() => void put({ modelHeld: { ...FABLE, restartFor: "other_sign_in" } }));
    await inDialog("Cancel");
    expect(button("Restart session…")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try it anyway…" })).toBeNull();
    expect(hub.switchAccountAnyway).toHaveBeenCalledTimes(1);
  });

  it("shows a 403 in the hub's words, and works again after a failure", async () => {
    put();
    hub.switchAccountAnyway.mockRejectedValueOnce(new HubError(403, "Only the person whose Desk this is can agree to that."));
    render(<Shown />);
    await press("Try it anyway…");
    await inDialog(TRY);
    expect(dialog().textContent).toContain("Only the person whose Desk this is can agree to that.");
    await inDialog(TRY);
    expect(hub.switchAccountAnyway).toHaveBeenCalledTimes(2);
  });

  it("stays open when the hold ends, sending nothing by itself; a press then shows the hub's answer", async () => {
    put();
    hub.switchAccountAnyway.mockRejectedValueOnce(new HubError(409, "Nothing holds this session any more."));
    render(<Shown />);
    await press("Try it anyway…");
    act(() => void put({ modelHeld: undefined }));
    expect(dialog()).toBeTruthy();
    expect(hub.switchAccountAnyway).not.toHaveBeenCalled();
    await inDialog(TRY);
    expect(dialog().textContent).toContain("Nothing holds this session any more.");
  });

  const CHANGED = "This session has changed since you opened that. Nothing was sent.";

  it("closes unsent, saying so for a while, once the login, the hold or what is needed first is another", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    for (const now of [
      { account: { id: "a-p", name: "Personal" } as Session["account"] },
      { account: { id: "a-p", name: "Personal" } as Session["account"], modelHeld: undefined },
      { modelHeld: { ...FABLE, model: "opus" } },
      { modelHeld: { ...FABLE, until: "2026-11-07T09:00:00Z" } },
      { modelHeld: { ...FABLE, until: null } },
      { modelHeld: { ...FABLE, restartFor: "sign_in_unread" } },
    ]) {
      put();
      render(<Shown />);
      await press("Try it anyway…");
      expect(screen.queryByText(CHANGED)).toBeNull();
      act(() => void put(now));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.getByText(CHANGED)).toBeTruthy();
      act(() => void vi.advanceTimersByTime(UNSENT_MS));
      expect(screen.queryByText(CHANGED)).toBeNull();
      cleanup();
    }
    expect(hub.switchAccountAnyway).not.toHaveBeenCalled();
  });

  it("stays for the hub's answer when a restart comes to be needed while the call runs", async () => {
    put();
    const slow = later<object>();
    hub.switchAccountAnyway.mockReturnValueOnce(slow.promise);
    render(<Shown />);
    await press("Try it anyway…");
    await inDialog(TRY);
    act(() => void put({ modelHeld: { ...FABLE, restartFor: "other_sign_in" } }));
    await act(async () => slow.no(new HubError(409, REFUSED)));
    expect(dialog().textContent).toContain(REFUSED);
    expect(within(dialog()).queryByRole("button", { name: TRY })).toBeNull();
    expect(screen.queryByText(CHANGED)).toBeNull();
  });

  it("isn't offered without a hold, nor in a terminal of its own", () => {
    for (const more of [{ modelHeld: undefined }, { terminalId: "t1" }, { origin: "external" as const }]) {
      put(more);
      render(<Shown />);
      expect(screen.queryByRole("button")).toBeNull();
      cleanup();
    }
  });

  it("goes by the session's own hub", async () => {
    const there = { switchAccountAnyway: vi.fn(async () => ({})) };
    const s = lined({ machine: "devbox", modelHeld: FABLE, account: null });
    useDesk.setState((d) => ({ sessions: { "devbox/s1": s }, engines: { ...d.engines, devbox: { hub: there, connected: true, loaded: true, error: null } as never } }));
    render(<Shown id="devbox/s1" />);
    await press("Try it anyway…");
    await inDialog(TRY);
    expect(there.switchAccountAnyway).toHaveBeenCalledExactlyOnceWith("s1", null);
    expect(hub.switchAccountAnyway).not.toHaveBeenCalled();
  });
});

describe("restarting a held session first", () => {
  const words = (restartFor: string, on: Session["account"]) => restartWords(lined({ modelHeld: { ...FABLE, restartFor }, account: on }));

  it("says why, by the sign-in it is on", () => {
    const other = "This session was started on another sign-in than this computer has now, and a turn could use either. A yes for one isn't enough. ";
    const unread = "Desk can't read who this computer is signed in as, so a yes isn't enough yet. Desk keeps trying. Or restart the session, and ";
    expect(words("other_sign_in", WORK)).toBe(`${other}Restart the session and it runs on Work again.`);
    expect(words("other_sign_in", null)).toBe(`${other}Restart the session and it runs on the present sign-in.`);
    expect(words("sign_in_unread", WORK)).toBe(`${unread}it runs on Work again.`);
    expect(words("sign_in_unread", null)).toBe(`${unread}then say yes for whoever is signed in.`);
    expect(words("something_newer", WORK)).toBeNull();
  });

  it("takes the place of trying it, except for a reason this app doesn't know", () => {
    for (const restartFor of ["other_sign_in", "sign_in_unread"]) {
      put({ modelHeld: { ...FABLE, restartFor } });
      render(<Shown />);
      expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Restart session…"]);
      cleanup();
    }
    put({ modelHeld: { ...FABLE, restartFor: "something_newer" } });
    render(<Shown />);
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Try it anyway…"]);
  });

  it("asks first, naming the model it starts on, and then restarts it with no yes", async () => {
    const restart = { ...FABLE, restartFor: "other_sign_in" };
    put({ modelHeld: restart, model: "claude-fable-5" });
    render(<Shown />);
    await press("Restart session…");
    expect(within(dialog()).getByRole("heading").textContent).toBe("Restart this session?");
    expect(dialog().textContent).toContain(
      "A turn in progress stops. The conversation is kept. It starts on claude-fable-5. Messages waiting for it may go in after the restart, and may be charged.",
    );
    expect(dialog().textContent).not.toContain("moving the session to another login");
    expect(document.activeElement?.textContent).toBe("Cancel");
    await inDialog("Cancel");
    expect(hub.restart).not.toHaveBeenCalled();

    act(() => void put({ modelHeld: restart, model: null, account: null }));
    await press("Restart session…");
    expect(dialog().textContent).toContain("It starts on the model Claude Code picks itself.");
    expect(dialog().textContent).toContain("If only the present sign-in has run out, moving the session to another login may be better.");
    await inDialog("Restart session");
    expect(hub.restart).toHaveBeenCalledExactlyOnceWith("s1");
    expect(hub.switchAccountAnyway).not.toHaveBeenCalled();
    act(() => void put({ account: null }));
    expect(button("Try it anyway…")).toBeTruthy();
  });
});

it("keeps the restart's dialog open when the hold ends, sending nothing by itself; a press then shows the hub's answer", async () => {
  put({ modelHeld: { ...FABLE, restartFor: "other_sign_in" } });
  hub.restart.mockRejectedValueOnce(new HubError(409, "It is starting already."));
  render(<Shown />);
  await press("Restart session…");
  act(() => void put({ modelHeld: undefined }));
  expect(dialog()).toBeTruthy();
  expect(hub.restart).not.toHaveBeenCalled();
  await inDialog("Restart session");
  expect(hub.restart).toHaveBeenCalledTimes(1);
  expect(dialog().textContent).toContain("It is starting already.");
});

describe("a click to allow that the hub turned down", () => {
  const ALLOW = "Allow this command for this session and continue";

  it("says why beside the button, whole, with the way on, and can be clicked again", async () => {
    put({ state: "asking", asked: denied });
    hub.allowAsked.mockRejectedValueOnce(new HubError(409, REFUSED));
    render(<Shown part={Approval} />);
    expect(screen.queryByRole("button", { name: "Try it anyway…" })).toBeNull();
    await press(ALLOW);
    expect(screen.getByRole("alert").textContent).toBe(REFUSED);
    expect(useDesk.getState().error).toBeNull();
    await press("Try it anyway…");
    await inDialog(TRY);
    act(() => void put({ state: "asking", asked: denied, modelHeld: undefined }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(hub.allowAsked).toHaveBeenCalledTimes(1);
    await press(ALLOW);
    expect(hub.allowAsked).toHaveBeenCalledTimes(2);
  });

  it("offers neither way on in a terminal of its own, nor for another refusal", async () => {
    for (const [more, e] of [
      [{ terminalId: "t1" }, new HubError(409, "No.")],
      [{}, new HubError(409, "No.", "worktree_taken")],
    ] as const) {
      put({ state: "asking", asked: denied, ...more });
      hub.allowAsked.mockRejectedValueOnce(e);
      render(<Shown part={Approval} />);
      await press(ALLOW);
      expect(screen.getByRole("alert").textContent).toBe("No.");
      expect(screen.queryByRole("button", { name: /Try it anyway|Restart session/ })).toBeNull();
      cleanup();
      useUnderWay.setState({ doing: {}, allow: {}, hold: {} });
    }
  });

  const row = () => {
    useChat.setState({ hubs: [account("local")] });
    useFloor.setState({ deciding: {}, problems: {} });
    const n = { ...need("question:t1", who("s1", "acme-web"), { ask: denied.ask }), askedAt: "", hubId: "local", local: true, key: "local/question:t1", stale: false };
    return <NeedRow need={n} now={Date.now()} />;
  };

  it("offers the same from Needs you", async () => {
    put({ state: "asking", asked: denied });
    hub.allowAsked.mockRejectedValueOnce(new HubError(409, REFUSED));
    render(
      <>
        {row()}
        <HoldDialog />
      </>,
    );
    await press(`${ALLOW}: acme-web`);
    expect(screen.getByRole("alert").textContent).toBe(REFUSED);
    await press("Try it anyway…");
    expect(dialog().textContent).toContain("Work has run out for Fable.");
  });

  it("sends one call for a session, however often and wherever it is clicked, and says it is working for as long as that takes", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    const slow = later<void>();
    hub.allowAsked.mockReturnValueOnce(slow.promise);
    put({ state: "asking", asked: denied });
    put({ id: "s2", name: "acme-api", state: "asking", asked: denied });
    render(
      <>
        <Shown part={Approval} />
        <Shown part={Approval} id="s2" />
        {row()}
      </>,
    );
    const first = within(screen.getByRole("group", { name: "acme-web asked" })).getByRole("button", { name: ALLOW }) as HTMLButtonElement;
    const other = button(`${ALLOW}: acme-web`);
    act(() => {
      fireEvent.click(first);
      fireEvent.click(first);
      fireEvent.click(other);
    });
    await act(() => vi.advanceTimersByTimeAsync(40_000));
    expect(hub.allowAsked).toHaveBeenCalledExactlyOnceWith("s1");
    expect([first, other].map((b) => [b.textContent, b.disabled])).toEqual([["Allowing…", true], ["Allowing…", true]]);
    expect(screen.queryByRole("alert")).toBeNull();
    // Another session's button is its own.
    expect((within(screen.getByRole("group", { name: "acme-api asked" })).getByRole("button", { name: ALLOW }) as HTMLButtonElement).disabled).toBe(false);
    await act(async () => slow.no(new HubError(500, "x")));
    expect([first.disabled, other.disabled]).toEqual([false, false]);
  });
});

describe("a dialog closed while its call runs", () => {
  it.each([
    ["Try it anyway…", TRY, "Trying…", "switchAccountAnyway", FABLE],
    ["Restart session…", "Restart session", "Restarting…", "restart", { ...FABLE, restartFor: "sign_in_unread" }],
  ] as const)("keeps %s off until the answer, then says beside it why not", async (opens, sends, working, call, modelHeld) => {
    put({ modelHeld });
    const slow = later<object>();
    hub[call].mockReturnValueOnce(slow.promise);
    render(<Shown />);
    await press(opens);
    await inDialog(sends);
    expect((within(dialog()).getByRole("button", { name: `${sends}…` }) as HTMLButtonElement).disabled).toBe(true);
    await inDialog("Cancel");
    expect(button(working).disabled).toBe(true);
    await press(working);
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => slow.no(new HubError(409, REFUSED)));
    expect(hub[call]).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("alert").textContent).toBe(REFUSED);
    expect(button(opens).disabled).toBe(false);
  });
});

it("shows nothing of this for a session from an older hub", async () => {
  put({ modelHeld: undefined, state: "asking", asked: denied });
  hub.allowAsked.mockRejectedValueOnce(new HubError(409, "It moved on."));
  const { container } = render(<SessionCard session={useDesk.getState().sessions.s1!} />);
  await press(/^Allow this command/);
  expect(screen.getByRole("alert").textContent).toBe("It moved on.");
  expect(container.textContent).not.toMatch(/charged|run out|Held/);
  expect(screen.queryByRole("button", { name: /anyway|Restart session/ })).toBeNull();
});
