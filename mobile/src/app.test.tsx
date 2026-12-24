import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { boss, computer, item, need, nobody, priya, sam, session } from "../dev/data";
import { SharedHub, type Person } from "../dev/hub";
import { StubNative } from "../dev/native";
import type { Computer } from "./native";

let native: StubNative;
let stop: () => void;

/** The app as it opens on `computers`, each with its own hub's person. */
const open = async (...computers: [Computer, SharedHub, string][]): Promise<void> => {
  computers.forEach(([c, hub, person]) => native.add(c, hub.as(person)));
  const [{ App }, { listenToComputers, useComputers }, { followDesks }] = await Promise.all([import("./App"), import("./computers"), import("./live")]);
  stop = followDesks();
  await listenToComputers();
  await vi.waitFor(() => expect(useComputers.getState().list).not.toBeNull());
  await act(async () => void render(<App />));
};

const hubOf = (person: Partial<Person>): SharedHub => new SharedHub({ sam: { ...nobody(), ...person } });
const press = (name: string | RegExp): boolean => fireEvent.click(screen.getByRole("button", { name }));
const tab = (name: RegExp): boolean => fireEvent.click(within(screen.getByRole("navigation")).getByRole("button", { name }));
const write = (text: string): void => {
  fireEvent.change(screen.getByRole("textbox"), { target: { value: text } });
  press("Send");
};
/** The screen over the tabs. */
const over = () => within(document.querySelector<HTMLElement>(".over")!);
const saysSent = (hub: SharedHub): (string | undefined)[] => hub.people.sam!.messages.filter((m) => m.from === "user").map((m) => m.text);
const said = () => native.asked.filter((a) => a.path.endsWith("/say")).map((a) => a.body as { id: string; text: string });

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }));
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  native = new StubNative().install();
});
afterEach(() => {
  cleanup();
  stop?.();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a phone with no computer", () => {
  it("connects one by its code and three words", async () => {
    await open();
    native.pairing = [{ type: "scanned" }, { type: "words", words: ["amber", "kite", "river"] }];
    press("Connect my computer");
    expect(await screen.findByText("kite")).toBeDefined();
    press("Cancel");
    expect(await screen.findByText("Pick up where you left off")).toBeDefined();
  });

  it("says why a code didn’t work, and scans again", async () => {
    await open();
    native.pairing = [{ type: "ended", why: "expired" }];
    press("Connect my computer");
    expect(await screen.findByText("That code has run out")).toBeDefined();
    native.pairing = [{ type: "paired", computer: "mac" }];
    native.add(computer("mac"), hubOf({}).as("sam"));
    press("Scan again");
    expect(await screen.findByText("You’re connected to Sam’s MacBook")).toBeDefined();
  });
});

describe("sessions", () => {
  it("are listed, and one is read", async () => {
    await open([computer("mac"), new SharedHub({ sam: sam() }), "sam"]);
    fireEvent.click(await screen.findByText("search-speed"));
    expect(over().getByText("Make search feel instant")).toBeDefined();
    expect(over().getByText("pause typing").tagName).toBe("STRONG");
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("stay readable from what was kept while the computer is asleep", async () => {
    native.saved.set("mac/desk", JSON.stringify({ sessions: { a: session("kept-one") } }));
    await open([computer("mac", { link: "asleep" }), hubOf({}), "sam"]);
    expect(await screen.findByText("kept-one")).toBeDefined();
    expect(screen.getByText("Sam’s MacBook is asleep or off")).toBeDefined();
    press("Try again");
  });
});

describe("what needs the person", () => {
  const open1 = async (hub: SharedHub) => {
    await open([computer("mac"), hub, "sam"]);
    tab(/Needs you/);
  };

  it("is allowed from the phone where the computer lets it", async () => {
    const hub = hubOf({ needs: [need("a", { ask: "Read the inbox?" })] });
    await open1(hub);
    fireEvent.click(await screen.findByText("Read the inbox?"));
    press("Allow");
    expect(await screen.findByText("Nothing needs you")).toBeDefined();
    expect(hub.people.sam!.needs).toEqual([]);
  });

  it("asks for the computer when an approval takes Face ID, and can still be denied", async () => {
    const hub = hubOf({ needs: [need("a", { ask: "Push to main?" })] });
    hub.needFaceId.add("a");
    await open1(hub);
    fireEvent.click(await screen.findByText("Push to main?"));
    press("Allow");
    expect(await screen.findByText(/Allow it in Desk on your computer/)).toBeDefined();
    expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
    press("Deny");
    expect(await screen.findByText("Nothing needs you")).toBeDefined();
  });

  it("never offers to allow what a phone never can", async () => {
    await open1(hubOf({ needs: [need("a", { ask: "Paused", answer: { kind: "decide", at: { kind: "breaker", subject: "x" } } })] }));
    fireEvent.click(await screen.findByText("Paused"));
    expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
    expect(screen.getByRole("button", { name: "Keep paused" })).toBeDefined();
  });

  it("says so when it was answered elsewhere first", async () => {
    const hub = hubOf({ needs: [need("a", { ask: "Read the inbox?" })] });
    await open1(hub);
    fireEvent.click(await screen.findByText("Read the inbox?"));
    hub.people.sam = nobody();
    press("Allow");
    expect(await screen.findByText("That was already answered.")).toBeDefined();
  });

  it("can’t be answered while the computer is away", async () => {
    await open1(hubOf({ needs: [need("a", { ask: "Read the inbox?" })] }));
    fireEvent.click(await screen.findByText("Read the inbox?"));
    act(() => native.set("mac", { link: "offline" }));
    await waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "Allow" }).disabled).toBe(true));
  });

  it("takes a decision from the boss’s list", async () => {
    const hub = hubOf({ items: [item("i", { title: "Which plan?", choices: [{ label: "Monthly", suggested: true }] })] });
    await open1(hub);
    fireEvent.click(await screen.findByText("Which plan?"));
    fireEvent.click(over().getByRole("button", { name: /Monthly/ }));
    expect(await screen.findByText("Nothing needs you")).toBeDefined();
    expect(native.asked.find((a) => a.path.includes("/needs-you/i"))).toMatchObject({ path: "/api/desk/needs-you/i/answer", body: { answer: "Monthly" } });
  });
});

describe("the chat with the boss", () => {
  const chat = async (hub: SharedHub, c = computer("mac")) => {
    await open([c, hub, "sam"]);
    tab(/Chat/);
  };

  it("sends a message once, and shows it once", async () => {
    const hub = hubOf({});
    await chat(hub);
    await screen.findByText("Say something to Desk");
    write("Hello");
    await waitFor(() => expect(saysSent(hub)).toEqual(["Hello"]));
    await waitFor(() => expect(screen.queryByText("Sent")).toBeNull());
    expect(screen.getAllByText("Hello")).toHaveLength(1);
  });

  it("sends again under the same id until it’s kept, and never twice", async () => {
    const hub = hubOf({});
    hub.says.push({ status: 202, body: { kept: false } }, "keptButLost");
    await chat(hub);
    await screen.findByText("Say something to Desk");
    vi.useFakeTimers({ shouldAdvanceTime: true });
    write("Hello");
    await screen.findByText("On its way: your boss is busy");
    await vi.advanceTimersByTimeAsync(20_000);
    await waitFor(() => expect(said().length).toBeGreaterThanOrEqual(2));
    expect(new Set(said().map((s) => s.id)).size).toBe(1);
    expect(saysSent(hub)).toEqual(["Hello"]);
  });

  it("keeps messages in order while offline, and sends them once it’s back", async () => {
    const hub = hubOf({});
    await chat(hub);
    await screen.findByText("Say something to Desk");
    act(() => native.set("mac", { link: "offline" }));
    await screen.findByText("You’re offline");
    for (const text of ["one", "two", "three"]) {
      write(text);
      await screen.findByText(text);
    }
    fireEvent.click(screen.getAllByRole("button", { name: "Don’t send" })[1]!);
    expect(said()).toEqual([]);
    expect(JSON.parse(native.saved.get("mac/outbox")!)).toHaveLength(2);
    act(() => native.set("mac", { link: "online" }));
    await waitFor(() => expect(saysSent(hub)).toEqual(["one", "three"]));
  });

  it("sends what was waiting when the app was last closed", async () => {
    const hub = hubOf({});
    native.saved.set("mac/outbox", JSON.stringify([{ id: "o1", text: "From before", at: "", state: "sending", tried: true }]));
    await chat(hub);
    await waitFor(() => expect(said()).toEqual([{ id: "o1", text: "From before" }]));
  });

  it("shows a refusal on its message, and holds the ones after it", async () => {
    const hub = hubOf({});
    hub.says.push({ status: 403, body: { error: "This phone can’t do that.", code: "phone_not_allowed" } });
    await chat(hub);
    await screen.findByText("Say something to Desk");
    write("/reset");
    await screen.findByText("Not sent: This phone can’t do that.");
    write("Hello");
    await screen.findByText("Waiting to send");
    fireEvent.click(screen.getAllByRole("button", { name: "Don’t send" })[0]!);
    await waitFor(() => expect(saysSent(hub)).toEqual(["Hello"]));
  });

  it("stops the boss, once the person knows what that takes", async () => {
    const hub = hubOf({ bosses: [boss({ state: "working" })] });
    await chat(hub);
    fireEvent.click(await screen.findByRole("button", { name: "Stop Desk" }));
    expect(screen.getByText("You may need your computer to start it again.")).toBeDefined();
    press("Stop");
    expect(await screen.findByText("You stopped Desk.")).toBeDefined();
  });

  it("draws a computer’s text as text, and opens a link only when tapped twice", async () => {
    const text = '<img src="https://evil.example/x.png" onerror="alert(1)"><script>alert(1)</script>[Safe](https://evil.example/a) [Bad](javascript:alert(1)) ![p](https://evil.example/p.png)';
    await chat(hubOf({ messages: [{ id: "m", from: "assistant", text, at: "2026-12-24T10:00:00Z" }] }));
    const link = await screen.findByText("Safe");
    const log = screen.getByRole("log");
    expect(log.querySelector("img, script, iframe, [onerror]")).toBeNull();
    expect(screen.getByText("Bad").closest("a")?.getAttribute("href") ?? "").not.toContain("javascript");
    fireEvent.click(link);
    expect(native.opened).toEqual([]);
    expect(await screen.findByText("https://evil.example/a")).toBeDefined();
    press("Open in the browser");
    await waitFor(() => expect(native.opened).toEqual(["https://evil.example/a"]));
  });
});

describe("moving about", () => {
  it("keeps what the person has begun to write", async () => {
    await open([computer("mac"), hubOf({}), "sam"]);
    tab(/Chat/);
    fireEvent.change(await screen.findByRole("textbox"), { target: { value: "Half a thou" } });
    tab(/Sessions/);
    tab(/Chat/);
    expect(screen.getByRole<HTMLTextAreaElement>("textbox").value).toBe("Half a thou");
  });
});

describe("a computer that removes this phone", () => {
  it("leaves nothing of it here, and says what was never sent", async () => {
    const hub = new SharedHub({ sam: sam() });
    await open([computer("mac"), hub, "sam"]);
    await screen.findByText("search-speed");
    act(() => native.set("mac", { link: "offline" }));
    tab(/Chat/);
    await screen.findByText("You’re offline");
    write("one");
    write("two");
    await waitFor(() => expect(JSON.parse(native.saved.get("mac/outbox") ?? "[]")).toHaveLength(2));
    act(() => native.removedBy("mac"));
    expect(await screen.findByText("This phone was disconnected")).toBeDefined();
    expect(screen.getByText("2 messages you wrote were never sent, and are deleted too.")).toBeDefined();
    const [{ useLive }, { useChats }] = await Promise.all([import("./live"), import("./chat")]);
    expect(useLive.getState().desks).toEqual({});
    expect(useChats.getState().chats).toEqual({});
    await new Promise((r) => setTimeout(r, 1_100));
    expect([...native.saved.keys()]).toEqual([]);
    press("Done");
    expect(await screen.findByText("Pick up where you left off")).toBeDefined();
  });

  it("isn’t taken for one that only turned it away", async () => {
    native.saved.set("mac/desk", JSON.stringify({ sessions: { a: session("kept-one") } }));
    await open([computer("mac", { link: "refused" }), hubOf({}), "sam"]);
    expect(await screen.findByText("kept-one")).toBeDefined();
    expect(native.saved.has("mac/desk")).toBe(true);
  });
});

describe("a computer two people share", () => {
  it("gives each phone its own person’s things alone", async () => {
    const shared = new SharedHub({ sam: sam(), priya: priya() });
    await open([computer("mac"), shared, "priya"]);
    expect(await screen.findByText("Priya’s price list")).toBeDefined();
    act(() => shared.change("sam", ({ sessions }) => ({ sessions: [...sessions, session("sams-new-one")] })));
    tab(/Needs you/);
    expect(await screen.findByText("Send Priya’s price list?")).toBeDefined();
    tab(/Chat/);
    expect(await screen.findByText("Your price list is nearly done, Priya.")).toBeDefined();
    await new Promise((r) => setTimeout(r, 1_100));
    const everything = document.body.textContent + [...native.saved.values()].join();
    for (const his of ["billing-retry", "sams-new-one", "Which plan should", "heading out"]) expect(everything).not.toContain(his);
  });

  it("keeps two computers’ things apart on one phone", async () => {
    const shared = new SharedHub({ sam: sam(), priya: priya() });
    await open([computer("one", { name: "One" }), shared, "sam"], [computer("two", { name: "Two" }), shared, "priya"]);
    await screen.findByText("Priya’s price list");
    const { useLive } = await import("./live");
    expect(Object.keys(useLive.getState().desks.two!.sessions!)).toEqual(["price-list"]);
    act(() => native.removedBy("two"));
    await screen.findByText("It was removed in Desk on Two. Everything from that computer has been deleted from this phone.");
    expect(Object.keys(useLive.getState().desks)).toEqual(["one"]);
  });
});

describe("settings", () => {
  it("removes a computer after saying what goes and what to do there", async () => {
    await open([computer("mac"), hubOf({}), "sam"]);
    press("Settings");
    press(/Sam’s MacBook/);
    press("Remove this computer");
    expect(screen.getByText(/Remove this phone in Desk there too/)).toBeDefined();
    press("Remove");
    expect(await screen.findByText("Pick up where you left off")).toBeDefined();
  });

  it("names a computer as the person likes, and keeps the look they chose", async () => {
    await open([computer("mac"), hubOf({}), "sam"]);
    press("Settings");
    press(/Sam’s MacBook/);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Office" } });
    press("Save the name");
    expect(await over().findByText("Office")).toBeDefined();
    press("Day");
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe("light"));
    expect(localStorage.getItem("theme")).toBe("day");
  });
});
