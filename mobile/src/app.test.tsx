import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { boss, computer, item, need, nobody, priya, request, sam, says, session, speech, workspace } from "../dev/data";
import { SharedHub, type Person } from "../dev/hub";
import { StubNative } from "../dev/native";
import { RemoteHub } from "../dev/remote";
import { formAnswer, formAnswerParts } from "../../src/chat/forms";
import type { BossView, Need, Work } from "../../src/hub/types";
import type { Computer, ConnectingStep, Fate, Offer, Speech } from "./native";

// Tapped here as fast as a test can, but where a test says how long it waits.
const waits = vi.hoisted(() => ({ forStill: false }));
vi.mock("./Still", async (original) => {
  const { Still } = await original<typeof import("./Still")>();
  return {
    Still: (props: { asks: string; className: string; children: ReactNode }) =>
      waits.forStill ? <Still {...props} /> : <div className={props.className}>{props.children}</div>,
  };
});

let native: StubNative;
let stop: () => void;

/** The app as it opens on `computers`, each with its own hub's person. */
const open = async (...computers: [Computer, SharedHub, string][]): Promise<void> => {
  computers.forEach(([c, hub, person]) => native.add(c, hub.as(person)));
  const [{ App }, { listenToComputers, useComputers }, { followDesks }, { restoreTheme }, { listenToThrough }, { listenToWorkspaces, useWorkspaces }] = await Promise.all([
    import("./App"),
    import("./computers"),
    import("./live"),
    import("./theme"),
    import("./through"),
    import("./workspaces"),
  ]);
  restoreTheme();
  stop = followDesks();
  await Promise.all([listenToComputers(), listenToThrough(), listenToWorkspaces()]);
  await vi.waitFor(() => expect((useComputers.getState().list && (useWorkspaces.getState().all || native.workspacesLocked)) || native.locked).toBeTruthy());
  await act(async () => void render(<App />));
};

const hubOf = (person: Partial<Person>): SharedHub => new SharedHub({ sam: { ...nobody(), ...person } });
/** The screen over the tabs. */
const over = () => within(document.querySelector<HTMLElement>(".over")!);
/** What can be pressed now: the screen over the tabs, while one covers them. */
const front = () => (document.querySelector(".over") ? over() : screen);
const press = (name: string | RegExp): boolean => fireEvent.click(front().getByRole("button", { name }));
const tab = (name: RegExp): boolean => fireEvent.click(within(screen.getByRole("navigation")).getByRole("button", { name }));
const write = (text: string): void => {
  fireEvent.change(screen.getByRole("textbox"), { target: { value: text } });
  press("Send");
};
const saysSent = (hub: SharedHub): (string | undefined)[] => hub.people.sam!.messages.filter((m) => m.from === "user").map((m) => m.text);
const said = () => native.asked.filter((a) => a.path.endsWith("/say")).map((a) => a.body as { id: string; text: string });

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  vi.stubGlobal("ResizeObserver", class {
    observe(): void {}
    disconnect(): void {}
  });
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
  waits.forStill = false;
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

  it("has each step of connecting one read out", async () => {
    const read = (heading: string) => waitFor(() => expect(document.activeElement?.textContent).toBe(heading));
    await open();
    press("Connect my computer");
    await read("Scan the code on your computer");
    native.pairing = [{ type: "scanned" }, { type: "words", words: ["amber", "kite", "river"] }];
    press("Back");
    press("Connect my computer");
    await read("Now allow it on your computer");
    native.pairing = [{ type: "ended", why: "expired" }];
    press("Cancel");
    press("Connect my computer");
    await read("That code has run out");
    native.pairing = [];
    press("Scan again");
    await read("Scan the code on your computer");
  });

  it("goes by its model, or the name the person gives it first", async () => {
    await open();
    press("Connect my computer");
    fireEvent.click(await screen.findByRole("button", { name: /iPhone 16 Pro/ }));
    expect(native.phone).toBe("iPhone 16 Pro");
    fireEvent.change(screen.getByRole("textbox"), { target: { value: " Sam’s phone " } });
    native.pairing = [{ type: "words", words: ["amber", "kite", "river"] }];
    press("Save the name");
    expect(await screen.findByText("kite")).toBeDefined();
    expect(native.phone).toBe("Sam’s phone");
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

describe("a workspace", () => {
  const CODE = { type: "waiting", code: "K7Q2XM", reached: true } as const;
  const address = (): HTMLElement => screen.getByRole("textbox", { name: "Workspace address" });
  const type = async (typed: string): Promise<void> => {
    fireEvent.change(await screen.findByRole("textbox", { name: "Workspace address" }), { target: { value: typed } });
    await waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "Connect" }).disabled).toBe(false));
    press("Connect");
  };
  const openSettings = async (): Promise<void> => {
    await open([computer("mac"), hubOf({}), "sam"]);
    press("Settings");
    await screen.findByRole("heading", { name: "Workspaces" });
  };

  it("is connected from a phone with no computer, once it’s allowed on its page", async () => {
    await open();
    native.connecting = [{ type: "asking" }, CODE];
    press("Connect a workspace");
    await type("hub.example.com/");
    expect(await screen.findByText("K7Q2XM")).toBeDefined();
    expect(native.joined).toEqual(["https://hub.example.com"]);
    expect(native.phone).toBe("iPhone 16 Pro");
    press("Open the page");
    await waitFor(() => expect(native.opened).toEqual(["https://hub.example.com/pair"]));
    act(() => native.setWorkspaces({ hubs: [workspace("w")], joining: { hub: "w", address: "https://hub.example.com", name: null, step: { type: "connected" } } }));
    expect(await screen.findByText("You’re connected to Example Works")).toBeDefined();
    expect(screen.getByText(/Connected as Sam Example\. Its agents are in Chat/)).toBeDefined();
    press("Done");
    expect(await screen.findByRole("heading", { name: "Chat" })).toBeDefined();
    tab(/Needs you/);
    press("Settings");
    fireEvent.click(await screen.findByRole("button", { name: /Example Works/ }));
    expect(screen.getByRole("dialog", { name: "Example Works" })).toBeDefined();
  });

  it("asks for an address that is one, and changes it when that didn’t help", async () => {
    await open();
    press("Connect a workspace");
    await type("acme");
    expect(screen.getByRole("alert").textContent).toMatch(/isn’t a workspace address/);
    expect(native.joined).toEqual([]);
    native.connecting = [{ type: "ended", why: "notSecure" }];
    await type("http://hub.example.com");
    expect(await screen.findByText("That address isn’t secure")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    press("Change the address");
    await waitFor(() => expect((address() as HTMLInputElement).value).toBe("http://hub.example.com"));
  });

  it("says why it wasn’t connected, and asks again", async () => {
    await open();
    native.connecting = [{ type: "ended", why: "expired" }];
    press("Connect a workspace");
    await type("hub.example.com");
    expect(await screen.findByText("The code has run out")).toBeDefined();
    native.connecting = [CODE];
    press("Try again");
    expect(await screen.findByText("K7Q2XM")).toBeDefined();
    expect(native.joined).toHaveLength(2);
    act(() => native.setWorkspaces({ joining: { hub: null, address: "https://hub.example.com", name: null, step: { ...CODE, reached: false } } }));
    expect(await screen.findByText(/This phone keeps trying/)).toBeDefined();
    press("Cancel");
    expect(await screen.findByText("Pick up where you left off")).toBeDefined();
    await waitFor(() => expect(native.workspaces.joining).toBeNull());
  });

  it("goes on being connected when the app was closed meanwhile", async () => {
    native.workspaces = { hubs: [], joining: { hub: null, address: "https://hub.example.com", name: "Example Works", step: CODE }, untold: [] };
    await open([computer("mac"), hubOf({}), "sam"]);
    expect(await screen.findByText("Let this phone in to Example Works")).toBeDefined();
    expect(screen.getByText("K7Q2XM")).toBeDefined();
  });

  it("is listed apart from the computers, and never asked as one", async () => {
    native.workspaces = { ...native.workspaces, hubs: [workspace("w")] };
    native.hubs.set("w", new RemoteHub("w").as());
    await openSettings();
    const { useComputers } = await import("./computers");
    expect(useComputers.getState().list?.map((c) => c.id)).toEqual(["mac"]);
    await waitFor(() => expect(native.asked.some((a) => a.computer === "w")).toBe(true));
    expect(native.asked.filter((a) => a.computer === "w").every((a) => /^\/api\/(agents|desk\/(conversations\/scout|floor))\b/.test(a.path))).toBe(true);
  });

  it("that can’t be read yet keeps nothing else from the person", async () => {
    native.workspacesLocked = true;
    native.workspaces = { ...native.workspaces, hubs: [workspace("w")] };
    await openSettings();
    expect(screen.getByRole("button", { name: /Sam’s MacBook/ })).toBeDefined();
    expect(screen.getByText(/can’t be read yet/)).toBeDefined();
    expect(screen.queryByRole("button", { name: /Connect a workspace/ })).toBeNull();
    press("Try again");
    expect(await screen.findByRole("button", { name: /Example Works/ })).toBeDefined();
  });

  it("that can’t be read yet says so on a phone with no computer", async () => {
    native.workspacesLocked = true;
    await open();
    expect(screen.getByRole("button", { name: "Connect my computer" })).toBeDefined();
    expect(screen.getByText(/can’t be read yet/)).toBeDefined();
  });

  it("has each step of connecting it read out", async () => {
    const step = (step: ConnectingStep) => act(() => native.setWorkspaces({ joining: { hub: "w", address: "https://hub.example.com", name: "Example Works", step } }));
    const read = (heading: string) => waitFor(() => expect(document.activeElement?.textContent).toBe(heading));
    await open();
    native.connecting = [{ type: "asking" }];
    press("Connect a workspace");
    await read("Connect a workspace");
    await type("hub.example.com");
    await read("Reaching Example");
    step(CODE);
    await read("Let this phone in to Example Works");
    screen.getByRole("button", { name: "Open the page" }).focus();
    step({ ...CODE, reached: false });
    await screen.findByText(/This phone keeps trying/);
    expect(document.activeElement?.textContent).toBe("Open the page");
    step({ type: "ended", why: "expired" });
    await read("The code has run out");
    step({ type: "connected" });
    await read("You’re connected to Example Works");
  });

  it.each(["Example Works", "Sam’s MacBook"])("or a computer isn’t given a name the phone can’t show, and says that: %s", async (name) => {
    native.workspaces = { ...native.workspaces, hubs: [workspace("w")] };
    native.unusable = "Odd";
    await openSettings();
    fireEvent.click(screen.getByRole("button", { name: new RegExp(name) }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Odd" } });
    press("Save the name");
    expect((await screen.findByRole("alert")).textContent).toBe("This phone can’t show that name. Try another.");
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Plain" } });
    press("Save the name");
    expect(await screen.findByRole("button", { name: /Plain/ })).toBeDefined();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("is renamed, and connected again where it stands", async () => {
    native.workspaces = { ...native.workspaces, hubs: [workspace("w", { state: "signedOut" })] };
    await openSettings();
    fireEvent.click(screen.getByRole("button", { name: /Example Works/ }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Our works" } });
    press("Save the name");
    fireEvent.click(await screen.findByRole("button", { name: /Our works.*Connect it again/ }));
    native.connecting = [CODE];
    await waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "Connect again" }).disabled).toBe(false));
    press("Connect again");
    expect(await screen.findByText("K7Q2XM")).toBeDefined();
    expect(native.joined).toEqual(["https://hub.example.com"]);
  });

  it.each([
    ["unreachable", "Can’t be reached", /isn’t answering/],
    ["unwell", "Not working just now", /You’re still connected/],
  ] as const)("that is %s says so, and is tried again", async (state, row, words) => {
    native.workspaces = { ...native.workspaces, hubs: [workspace("w", { state })] };
    await openSettings();
    fireEvent.click(screen.getByRole("button", { name: new RegExp(row) }));
    const sheet = within(screen.getByRole("dialog"));
    expect(sheet.getByText(words)).toBeDefined();
    fireEvent.click(sheet.getByRole("button", { name: "Try again" }));
    expect(await sheet.findByText(/Connected as Sam Example/)).toBeDefined();
  });

  it("is disconnected, and says so when it couldn’t be told", async () => {
    native.workspaces = { ...native.workspaces, hubs: [workspace("w")] };
    native.deaf.add("w");
    await openSettings();
    fireEvent.click(screen.getByRole("button", { name: /Example Works/ }));
    press("Disconnect");
    expect(screen.getByText(/told to forget this phone/)).toBeDefined();
    press("Disconnect");
    expect(await screen.findByText("Example Works may still list this phone")).toBeDefined();
    expect(screen.getByText(/Pairing, then Devices/)).toBeDefined();
    press("OK");
    await waitFor(() => expect(screen.queryByText("Example Works may still list this phone")).toBeNull());
    expect(screen.getByRole("button", { name: "Connect a workspace" })).toBeDefined();
  });
});

describe("a computer’s workspaces", () => {
  const offer = (id: string, name: string, connected = false): Offer => ({ id, name, address: `https://${id}.example.com`, connected });
  const OFFERS = [offer("acme", "Acme"), offer("globex", "Globex"), offer("works", "Example Works", true)];
  const fated = (...fates: Fate[]) => fates.map((fate, i) => ({ ...OFFERS[i]!, fate }));
  const choose = async (): Promise<void> => {
    await open([computer("mac"), hubOf({}), "sam"]);
    press("Settings");
    await screen.findByRole("heading", { name: "Workspaces" });
    fireEvent.click(screen.getByRole("button", { name: /^Connect (a|another) workspace$/ }));
  };
  const connects = async (): Promise<void> => {
    await waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "Connect" }).disabled).toBe(false));
    press("Connect");
  };

  it("are all chosen at first, and those wanted are connected with one yes there", async () => {
    native.offers = OFFERS;
    await choose();
    const acme = await screen.findByRole<HTMLInputElement>("checkbox", { name: /Acme/ });
    expect(screen.getAllByRole<HTMLInputElement>("checkbox").map((c) => c.checked)).toEqual([true, true]);
    expect(screen.getByText("Connected")).toBeDefined();
    fireEvent.click(acme);
    await connects();
    expect(await screen.findByText(/asks whether to connect this phone to Globex\. Choose Connect there/)).toBeDefined();
    expect(native.through).toEqual([{ computer: "mac", which: ["globex"] }]);
    expect(native.phone).toBe("iPhone 16 Pro");
    act(() => {
      native.setWorkspaces({ hubs: [workspace("w", { address: "https://globex.example.com" })] });
      native.setPassage({ way: { type: "over" }, workspaces: [{ ...OFFERS[1]!, fate: "connected" }] });
    });
    expect(await screen.findByRole("heading", { name: "Your workspaces are connected" })).toBeDefined();
    expect(screen.getByText("Connected as Sam Example.")).toBeDefined();
    expect(native.joined).toEqual([]);
    press("Done");
    expect(await screen.findByRole("heading", { name: "Workspaces" })).toBeDefined();
    await waitFor(() => expect(native.passage).toBeNull());
  });

  it("each say what came of them, and one that wants it is signed in to with nothing typed", async () => {
    native.offers = OFFERS;
    native.connecting = [{ type: "waiting", code: "K7Q2XM", reached: true }];
    await choose();
    await screen.findByRole("checkbox", { name: /Acme/ });
    await connects();
    await screen.findByText(/Choose Connect there/);
    act(() => native.setPassage({ way: { type: "over" }, workspaces: fated("signInThere", "adminsOnly") }));
    expect(await screen.findByRole("heading", { name: "Not connected yet" })).toBeDefined();
    expect(screen.getByText("Only its admins can connect devices. Ask one of them.")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByText("K7Q2XM")).toBeDefined();
    expect(native.joined).toEqual(["https://acme.example.com"]);
    act(() => native.setWorkspaces({ hubs: [workspace("w", { address: "https://acme.example.com" })], joining: { hub: "w", address: "https://acme.example.com", name: null, step: { type: "connected" } } }));
    fireEvent.click(await screen.findByRole("button", { name: "Done" }));
    expect(await screen.findByRole("heading", { name: "Some are connected" })).toBeDefined();
  });

  it.each(["declined", "open", "wait", "often", "late", "deskClosed", "unreachable", "failed"] as const)("that weren’t connected say why, and are asked for again: %s", async (why) => {
    const { STOPPED } = await import("./words");
    native.offers = OFFERS;
    await choose();
    await screen.findByRole("checkbox", { name: /Acme/ });
    await connects();
    await screen.findByText(/Choose Connect there/);
    act(() => native.setPassage({ way: { type: "ended", why } }));
    expect(await screen.findByRole("heading", { name: STOPPED[why].title })).toBeDefined();
    press("Try again");
    expect(await screen.findByRole("checkbox", { name: /Acme/ })).toBeDefined();
  });

  it("say how long to wait before asking again", async () => {
    native.offers = OFFERS;
    await choose();
    await screen.findByRole("checkbox", { name: /Acme/ });
    await connects();
    await screen.findByText(/Choose Connect there/);
    act(() => native.setPassage({ way: { type: "ended", why: "wait" }, waitSecs: 20 }));
    expect(await screen.findByText(/chose Cancel on your computer.* Try again in 20 seconds\.$/)).toBeDefined();
    act(() => native.setPassage({ way: { type: "ended", why: "wait" }, waitSecs: 200 }));
    expect(await screen.findByText(/Try again in 4 minutes\.$/)).toBeDefined();
  });

  it("are signed in to here once the computer has let in as many phones as it can", async () => {
    native.offers = OFFERS;
    await choose();
    await screen.findByRole("checkbox", { name: /Acme/ });
    await connects();
    await screen.findByText(/Choose Connect there/);
    act(() => native.setPassage({ way: { type: "over" }, workspaces: fated("tooMany") }));
    expect(await screen.findByText(/as many phones from your computer as it takes\. Remove one in Desk/)).toBeDefined();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeDefined();
  });

  it("that a computer can’t tell leave the address to be typed, and say why", async () => {
    await choose();
    expect(await screen.findByRole("textbox", { name: "Workspace address" })).toBeDefined();
    expect(screen.getByText(/Desk on your computer is too old .* Update it there/)).toBeDefined();
    press("Back");
    expect(await screen.findByRole("heading", { name: "Workspaces" })).toBeDefined();
  });

  it("aren’t shown while Desk is closed there, and an address can be typed", async () => {
    native.offers = "deskClosed";
    await choose();
    expect(await screen.findByText("Desk isn’t open there")).toBeDefined();
    native.offers = OFFERS;
    press("Try again");
    await screen.findByRole("checkbox", { name: /Acme/ });
    press("Type an address instead");
    expect(await screen.findByRole("textbox", { name: "Workspace address" })).toBeDefined();
  });

  it("are asked for by themselves as it is paired, and can be skipped", async () => {
    native.offers = OFFERS;
    native.pairing = [{ type: "paired", computer: "mac" }];
    await open();
    native.add(computer("mac"), hubOf({}).as("sam"));
    act(() => press("Connect my computer"));
    expect(await screen.findByText(/connect this phone to Acme and Globex/)).toBeDefined();
    expect(native.through).toEqual([{ computer: "mac", which: null }]);
    act(() => native.setPassage({ way: { type: "ended", why: "declined" } }));
    expect(await screen.findByText("You’re connected to Sam’s MacBook")).toBeDefined();
    expect(screen.getByText(/you turned that down there\. To connect them later, go to Settings, then Workspaces\./)).toBeDefined();
  });

  it("don’t hold up pairing where there are none, or Desk there is too old", async () => {
    native.pairing = [{ type: "paired", computer: "mac" }];
    await open();
    native.add(computer("mac"), hubOf({}).as("sam"));
    act(() => press("Connect my computer"));
    expect(await screen.findByText("You’re connected to Sam’s MacBook")).toBeDefined();
    await waitFor(() => expect(native.through).toHaveLength(1));
    expect(await screen.findByText(/Desk there is too old to connect them\. Update it/)).toBeDefined();
    press("Open Desk");
    expect(await screen.findByRole("heading", { name: "Sessions" })).toBeDefined();
  });
});

describe("sessions", () => {
  it("are listed, and one is read", async () => {
    await open([computer("mac"), new SharedHub({ sam: sam() }), "sam"]);
    fireEvent.click(await screen.findByText("search-speed"));
    expect(over().getByText("Make search feel instant")).toBeDefined();
    expect((await over().findByText("pause typing")).tagName).toBe("STRONG");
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

describe("a session’s conversation", () => {
  const talking = (n: number) => Array.from({ length: n }, (_, i) => says(`t${i}`, i % 2 ? "engine" : "person", `line ${i}`));
  const read = async (hub: SharedHub, over: Partial<Computer> = {}) => {
    await open([computer("mac", over), hub, "sam"]);
    fireEvent.click(await screen.findByText("one"));
  };
  const log = () => within(screen.getByRole("log"));
  const lines = () => log().getAllByRole("article").map((a) => a.textContent);

  it("says who said what, what was used and what was hidden", async () => {
    const talks = {
      one: [
        says("a", "desk", "Fix the *build*"),
        says("b", "engine", "", { tools: ["Read"] }),
        says("c", "session", "Mind the tests"),
        says("d", "engine", "All **done**", { tools: ["Edit", "Bash"], hidden: 2 }),
      ],
    };
    await read(hubOf({ sessions: [session("one")], talks }));
    expect((await log().findByText("done")).tagName).toBe("STRONG");
    expect(lines()).toEqual(["DeskFix the *build*", "Used Read", "Another sessionMind the tests", "All doneUsed Edit, Bash2 secrets are hidden here"]);
    expect(log().queryByText("Earlier messages")).toBeNull();
  });

  it("shows only the person’s own words as theirs", async () => {
    const roles = ["person", "desk", "session", "agent", "engine", "constructor"];
    await read(hubOf({ sessions: [session("one")], talks: { one: roles.map((r) => says(r, r, `by ${r}`)) } }));
    await log().findByText("by person");
    expect([...document.querySelectorAll(".over .bubble:not(.other)")].map((b) => b.textContent)).toEqual(["by person"]);
    expect(lines()).toEqual(["by person", "Deskby desk", "Another sessionby session", "An agentby agent", "by engine", "Someone elseby constructor"]);
  });

  it.each([
    ["transcript_gone", "This conversation is no longer on Sam’s MacBook.", false],
    ["conversations_busy", "It can’t be read.", true],
    ["something_new", "It can’t be read.", true],
  ])("keeps the last reply when it’s refused with %s", async (code, words, retry) => {
    const hub = hubOf({ sessions: [session("one", { lastReply: "Ready" })] });
    hub.talkAnswers.push({ status: 409, body: { error: "It can’t be read.", code } });
    await read(hub);
    expect(await log().findByText(words)).toBeDefined();
    expect(log().getByText("Ready")).toBeDefined();
    expect(!!log().queryByRole("button", { name: "Try again" })).toBe(retry);
  });

  it("goes back a page at a time to its start", async () => {
    await read(hubOf({ sessions: [session("one")], talks: { one: talking(120) } }));
    expect(await log().findByText("line 119")).toBeDefined();
    expect(log().queryByText("line 69")).toBeNull();
    fireEvent.click(log().getByRole("button", { name: "Earlier messages" }));
    expect(await log().findByText("line 20")).toBeDefined();
    fireEvent.click(log().getByRole("button", { name: "Earlier messages" }));
    expect(await log().findByText("line 0")).toBeDefined();
    expect(lines()).toHaveLength(120);
    expect(log().queryByRole("button", { name: "Earlier messages" })).toBeNull();
  });

  it("takes in what is said next, and the tools of the message before it", async () => {
    const hub = hubOf({ sessions: [session("one", { state: "working" })], talks: { one: [says("a", "engine", "On it")] } });
    await read(hub);
    expect(await log().findByText("On it")).toBeDefined();
    act(() =>
      hub.change("sam", () => ({
        sessions: [session("one", { state: "done", lastReply: "Finished" })],
        talks: { one: [says("a", "engine", "On it", { tools: ["Bash"] }), says("b", "engine", "Finished")] },
      })),
    );
    expect(await log().findByText("Finished")).toBeDefined();
    expect(lines()).toEqual(["On itUsed Bash", "Finished"]);
  });

  it("passes over pages without a message", async () => {
    const hub = hubOf({ sessions: [session("one")], talks: { one: [says("a", "engine", "Found")] } });
    hub.talkAnswers.push({ status: 200, body: { messages: [], before: "z" } }, { status: 200, body: { messages: [says("a", "engine", "Found")], before: null } });
    await read(hub);
    expect(await log().findByText("Found")).toBeDefined();
  });

  it("starts again from its end when the record was replaced", async () => {
    const hub = hubOf({ sessions: [session("one")], talks: { one: talking(60) } });
    await read(hub);
    expect(await log().findByText("line 59")).toBeDefined();
    hub.people.sam!.talks = { one: [says("new", "engine", "A new record")] };
    fireEvent.click(log().getByRole("button", { name: "Earlier messages" }));
    expect(await log().findByText("A new record")).toBeDefined();
    expect(lines()).toHaveLength(1);
  });

  it("shows what is known when the engine’s can’t be read", async () => {
    const hub = hubOf({ sessions: [session("one", { engine: "devin", lastReply: "The page is ready" })] });
    hub.talkAnswers.push({ status: 409, body: { error: "Devin keeps no transcript Desk can read.", code: "engine_not_readable" } });
    await read(hub);
    expect(await log().findByText("Devin’s conversations can’t be read on the phone yet.")).toBeDefined();
    expect(log().getByText("The page is ready")).toBeDefined();
    expect(log().queryByRole("button")).toBeNull();
  });

  it("shows what is known when its record holds nothing", async () => {
    await read(hubOf({ sessions: [session("one", { lastPrompt: "Tidy up" })] }));
    await waitFor(() => expect(log().queryByText("Getting the conversation…")).toBeNull());
    expect(log().getByText("Tidy up").className).toBe("bubble other");
    expect(log().queryByText("Nothing said yet")).toBeNull();
  });

  it.each([
    ["asks for a newer Desk when the computer’s doesn’t have it", false, "Update Desk on Sam’s MacBook to read the whole conversation here."],
    ["isn’t taken for an old Desk’s when no phone is allowed it", true, "A phone can't do that. Do it in Desk on your computer."],
  ])("%s", async (_, has, words) => {
    const hub = hubOf({ sessions: [session("one", { lastReply: "Ready" })] });
    if (!has) hub.features.delete("desk.conversation");
    hub.talkAnswers.push({ status: 403, body: { error: "A phone can't do that. Do it in Desk on your computer.", code: "phone_not_allowed" } });
    await read(hub);
    expect(await log().findByText(words)).toBeDefined();
    expect(log().getByText("Ready")).toBeDefined();
    expect(log().queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("goes on being read after one failure", async () => {
    const hub = hubOf({ sessions: [session("one", { state: "working" })], talks: { one: talking(1) } });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await read(hub);
    await log().findByText("line 0");
    hub.talkAnswers.push({ status: 503, body: { error: "unavailable" } });
    await act(() => vi.advanceTimersByTimeAsync(4_100));
    hub.people.sam!.talks = { one: talking(2) };
    await act(() => vi.advanceTimersByTimeAsync(9_000));
    expect(await log().findByText("line 1")).toBeDefined();
  });

  it("shows no day for a message whose engine kept no time", async () => {
    await read(hubOf({ sessions: [session("one")], talks: { one: [says("a", "engine", "Timeless", { at: null }), says("b", "engine", "Timed")] } }));
    const timeless = await log().findByText("Timeless");
    expect(timeless.closest("article")!.getAttribute("aria-label")).toBe("Reply");
    expect([...document.querySelectorAll(".day")].map((d) => d.textContent)).toEqual(["Today"]);
  });

  it("can be tried again after a real failure", async () => {
    const hub = hubOf({ sessions: [session("one")], talks: { one: talking(2) } });
    hub.talkAnswers.push({ status: 500, body: { error: "The transcript couldn't be read.", code: "transcript_unread" } });
    await read(hub);
    expect(await log().findByText("The transcript couldn't be read.")).toBeDefined();
    fireEvent.click(log().getByRole("button", { name: "Try again" }));
    expect(await log().findByText("line 1")).toBeDefined();
    expect(log().queryByText("The transcript couldn't be read.")).toBeNull();
  });

  it("keeps only the end of one the person has left", async () => {
    await read(hubOf({ sessions: [session("one")], talks: { one: talking(120) } }));
    await log().findByText("line 119");
    fireEvent.click(log().getByRole("button", { name: "Earlier messages" }));
    await log().findByText("line 20");
    press("Back");
    fireEvent.click(screen.getByText("one"));
    expect(lines()).toHaveLength(50);
    expect(log().getByRole("button", { name: "Earlier messages" })).toBeDefined();
  });

  it("is kept nowhere on the phone", async () => {
    await read(hubOf({ sessions: [session("one")], talks: { one: [says("a", "engine", "Only in memory")] } }));
    expect(await log().findByText("Only in memory")).toBeDefined();
    await new Promise((done) => setTimeout(done, 1_200));
    expect([...native.saved.keys()]).not.toEqual([]);
    expect([...native.saved.values()].join()).not.toContain("Only in memory");
  });
});

describe("what needs the person", () => {
  const open1 = async (hub: SharedHub) => {
    await open([computer("mac"), hub, "sam"]);
    tab(/Needs you/);
  };

  it("is allowed from the phone where the computer lets it", async () => {
    const hub = hubOf({ needs: [need("a", { ask: "read the inbox" })] });
    await open1(hub);
    fireEvent.click(await screen.findByText("Wants to read the inbox"));
    press("Allow once");
    expect(await screen.findByText("Nothing needs you")).toBeDefined();
    expect(hub.people.sam!.needs).toEqual([]);
  });

  it("asks for the computer when an approval takes Face ID, and can still be denied", async () => {
    const hub = hubOf({ needs: [need("a", { ask: "push to main" })] });
    hub.needFaceId.add("a");
    await open1(hub);
    fireEvent.click(await screen.findByText("Wants to push to main"));
    press("Allow once");
    expect(await over().findByText(/Allow it in Desk on your computer/)).toBeDefined();
    expect(over().queryByRole("button", { name: "Allow once" })).toBeNull();
    press("Don’t allow");
    expect(await screen.findByText("Nothing needs you")).toBeDefined();
  });

  const run = (over: Partial<Need> = {}) =>
    need("a", {
      ask: "Run npm test…?",
      who: { kind: "session", id: "s", name: "s", engine: "claude" },
      answer: { kind: "decide", at: { kind: "session", sessionId: "s", approvalId: "p" } },
      ...over,
    });

  it("shows all a session asks to run, and allows just that", async () => {
    const hub = hubOf({ needs: [run({ request: request("npm test\nrm -rf build", { revision: "r1" }) })] });
    await open1(hub);
    fireEvent.click(await screen.findByText("Run npm test…"));
    expect(over().getByText(/rm -rf build/).tagName).toBe("PRE");
    expect(over().getByText("In ~/code/shop")).toBeDefined();
    hub.people.sam!.needs = [run({ request: request("npm test\nrm -rf dist", { revision: "r2" }) })];
    press("Allow once");
    expect(await screen.findByText("This changed while you had it open.")).toBeDefined();
    press("Show it as it is now");
    expect(over().getByText(/rm -rf dist/)).toBeDefined();
    press("Allow once");
    expect(await screen.findByText("Nothing needs you")).toBeDefined();
  });

  it("only turns down what it may not show whole", async () => {
    const pending = { id: "p", tool: "Bash", detail: "npm test…", since: "", answerable: true };
    await open1(hubOf({ sessions: [session("s", { pending })], needs: [run()] }));
    fireEvent.click(await screen.findByText("Run npm test…"));
    expect(over().getByText(/There may be more to this than shows here/)).toBeDefined();
    expect(screen.queryByRole("button", { name: "Allow once" })).toBeNull();
    press("Don’t allow");
    expect(await screen.findByText("Nothing needs you")).toBeDefined();
  });

  it("only turns down what its computer keeps for itself, such as reading a bank", async () => {
    const answer: Need["answer"] = { kind: "decide", at: { kind: "batch", batch: "b", requestIds: ["r"] } };
    await open1(hubOf({ needs: [need("a", { ask: "read your bank", answer, needsFaceId: true })] }));
    fireEvent.click(await screen.findByText("Wants to read your bank"));
    expect(over().getByText(/Allowing this takes your computer/)).toBeDefined();
    expect(over().queryByRole("button", { name: /Allow|Approve/ })).toBeNull();
    press("Don’t allow");
    expect(await screen.findByText("Nothing needs you")).toBeDefined();
  });

  it("only turns down what is too long for its computer to send", async () => {
    await open1(hubOf({ needs: [run({ request: request("", { fields: [], whole: false, revision: "" }) })] }));
    fireEvent.click(await screen.findByText("Run npm test…"));
    expect(over().getByText(/This is too long to show here/)).toBeDefined();
    expect(screen.queryByRole("button", { name: "Allow once" })).toBeNull();
    press("Don’t allow");
    expect(await screen.findByText("Nothing needs you")).toBeDefined();
  });

  it("is allowed from its card in one tap when the card shows all it asks", async () => {
    const hub = hubOf({ needs: [run({ request: request("npm test", { revision: "r1" }) })] });
    await open1(hub);
    const card = within(await screen.findByRole("region", { name: "Run npm test…" }));
    expect(card.getByText("In ~/code/shop")).toBeDefined();
    fireEvent.click(card.getByRole("button", { name: "Allow once" }));
    expect(await screen.findByText("Nothing needs you")).toBeDefined();
    expect(hub.people.sam!.needs).toEqual([]);
    expect(native.asked.find((a) => a.path === "/api/desk/needs/decide")?.body).toMatchObject({ choice: "allow", at: { revision: "r1" } });
  });

  it("is read first on its own page when its card can’t show it whole, and allowed there once its end was on the screen", async () => {
    const hub = hubOf({ needs: [run({ request: request("npm test\nrm -rf build") })] });
    await open1(hub);
    const card = within(await screen.findByRole("region", { name: "Run npm test…" }));
    expect(card.queryByRole("button", { name: "Allow once" })).toBeNull();
    const rects = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      return this.className === "foot" ? new DOMRect(0, 500, 0, 100) : new DOMRect(0, 0, 0, 2_000);
    });
    fireEvent.click(card.getByRole("button", { name: "Read it first" }));
    expect(over().getByText(/rm -rf build/).tagName).toBe("PRE");
    const allow = () => over().getByRole<HTMLButtonElement>("button", { name: "Allow once" });
    expect(allow().disabled).toBe(true);
    expect(over().getByText("Read to the end to allow it.")).toBeDefined();
    rects.mockRestore();
    fireEvent.scroll(document.querySelector(".footed")!);
    expect(allow().disabled).toBe(false);
    press("Allow once");
    expect(await screen.findByText("Nothing needs you")).toBeDefined();
  });

  it("never offers to allow what a phone never can", async () => {
    await open1(hubOf({ needs: [need("a", { ask: "Paused", answer: { kind: "decide", at: { kind: "breaker", subject: "x" } } })] }));
    fireEvent.click(await screen.findByText("Paused"));
    expect(over().queryByRole("button", { name: "Allow once" })).toBeNull();
    expect(over().getByRole("button", { name: "Keep paused" })).toBeDefined();
  });

  it("says so when it was answered elsewhere first", async () => {
    const hub = hubOf({ needs: [need("a", { ask: "read the inbox" })] });
    await open1(hub);
    fireEvent.click(await screen.findByText("Wants to read the inbox"));
    hub.people.sam = nobody();
    press("Allow once");
    expect(await screen.findByText("That was already answered.")).toBeDefined();
  });

  it("can’t be answered while the computer is away", async () => {
    await open1(hubOf({ needs: [need("a", { ask: "read the inbox" })] }));
    fireEvent.click(await screen.findByText("Wants to read the inbox"));
    act(() => native.set("mac", { link: "offline" }));
    await waitFor(() => expect(over().getByRole<HTMLButtonElement>("button", { name: "Allow once" }).disabled).toBe(true));
  });

  it("takes a decision from the boss’s list in one tap", async () => {
    const hub = hubOf({ items: [item("i", { title: "Which plan?", revision: "r1", choices: [{ label: "Monthly", suggested: true }, { label: "Yearly", suggested: false }] })] });
    await open1(hub);
    fireEvent.click(await screen.findByText("Which plan?"));
    expect(over().getByRole("button", { name: /Monthly/ }).className).toContain("suggests");
    expect(native.asked.some((a) => a.method === "POST")).toBe(false);
    press(/Yearly/);
    expect(await screen.findByText("Nothing needs you")).toBeDefined();
    expect(native.asked.find((a) => a.path.includes("/needs-you/i"))).toMatchObject({ path: "/api/desk/needs-you/i/answer", body: { answer: "Yearly", revision: "r1" } });
  });

  it("is answered from its card in the list, in one tap", async () => {
    const hub = hubOf({ items: [item("i", { title: "Which plan?", choices: [{ label: "Monthly", suggested: true }, { label: "Yearly", suggested: false }] })] });
    await open1(hub);
    const card = within(await screen.findByRole("region", { name: "Which plan?" }));
    expect(card.queryByRole("button", { name: "Tomorrow" })).toBeNull();
    fireEvent.click(card.getByRole("button", { name: /Monthly/ }));
    expect(await screen.findByText("Nothing needs you")).toBeDefined();
    expect(native.asked.find((a) => a.path.includes("/needs-you/i"))).toMatchObject({ path: "/api/desk/needs-you/i/answer", body: { answer: "Monthly" } });
  });

  it("offers on its card only the no to a plan, saying the yes takes the computer", async () => {
    const hub = hubOf({
      items: [item("i", { title: "Run the nightly plan?", plan: { id: "p1", revision: 1 }, choices: [{ label: "Approve and run", suggested: true }, { label: "Keep the plan as it is", suggested: false }] })],
    });
    await open1(hub);
    const card = within(await screen.findByRole("region", { name: "Run the nightly plan?" }));
    expect(card.getByText(/Saying yes to this takes Desk on .*; saying no works here\./)).toBeDefined();
    expect(card.queryByRole("button", { name: /Approve and run/ })).toBeNull();
    fireEvent.click(card.getByRole("button", { name: /Keep the plan as it is/ }));
    expect(await screen.findByText("Nothing needs you")).toBeDefined();
  });

  it("says on its card why an answer takes the computer, when its computer says so", async () => {
    const hub = hubOf({ items: [item("i", { title: "Erase the backups?", choices: [{ label: "Erase them", suggested: false }, { label: "No", suggested: true }] })] });
    hub.needFaceId.add("i");
    await open1(hub);
    const card = () => screen.findByRole("region", { name: "Erase the backups?" });
    fireEvent.click(within(await card()).getByRole("button", { name: /Erase them/ }));
    expect(within(await card()).getByText(/Approve it in Desk on your computer/)).toBeDefined();
  });

  it("is done from its card when it is the person’s own to do", async () => {
    const hub = hubOf({ items: [item("i", { title: "Renew the domain", forYou: true })] });
    await open1(hub);
    const card = within(await screen.findByRole("region", { name: "Renew the domain" }));
    fireEvent.click(card.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(native.asked.find((a) => a.path.includes("/needs-you/i"))?.path).toBe("/api/desk/needs-you/i/done"));
  });

  it.each([
    ["a request to talk", { title: "Robin wants to talk to Alex’s helper", talk: { id: "t" }, choices: [{ label: "Allow once", suggested: false }, { label: "No", suggested: false }] }, "No"],
    ["a Slack message to send", { title: "Alex’s helper wants to post to #general, as you", draft: { id: "d" }, choices: [{ label: "Send", suggested: false }, { label: "Don't send", suggested: false }] }, "Don't send"],
    ["a session’s decision", { title: "Merge the billing fix?", session: "s-1", choices: [{ label: "Merge", suggested: true }] }, "Merge"],
  ])("answers %s by its own choices, never sending it to Desk", async (_, asked, pick) => {
    await open1(hubOf({ items: [item("i", asked)] }));
    fireEvent.click(await screen.findByText(asked.title));
    expect(over().queryByText("Answer this in Desk on Sam’s MacBook.")).toBeNull();
    expect(over().getByRole("button", { name: "Tomorrow" })).toBeDefined();
    press(new RegExp(`^${pick}`));
    expect(await screen.findByText("Nothing needs you")).toBeDefined();
    expect(native.asked.find((a) => a.path.includes("/needs-you/i"))).toMatchObject({ path: "/api/desk/needs-you/i/answer", body: { answer: pick } });
  });

  it("answers an item only as it was read", async () => {
    const asked = (title: string, revision: string) => item("i", { title, revision, choices: [{ label: "Yes", suggested: true }] });
    const hub = hubOf({ items: [asked("Hide it for a day?", "r1")] });
    await open1(hub);
    fireEvent.click(await screen.findByText("Hide it for a day?"));
    hub.people.sam!.items = [asked("Hide it for good?", "r2")];
    press(/^Yes/);
    press(await over().findByRole("button", { name: "Show it as it is now" }).then((b) => b.textContent!));
    expect(over().getByText("Hide it for good?")).toBeDefined();
    expect(hub.people.sam!.items).toHaveLength(1);
    press(/^Yes/);
    expect(await screen.findByText("Nothing needs you")).toBeDefined();
    expect(native.asked.filter((a) => a.path.endsWith("/i/answer")).map((a) => a.body)).toEqual([
      { answer: "Yes", revision: "r1" },
      { answer: "Yes", revision: "r2" },
    ]);
  });
});

describe("what is only last known", () => {
  const floorRoute = "GET /api/desk/floor";

  it("never says nothing waits while a computer couldn’t be read", async () => {
    const hub = hubOf({});
    hub.fails.set(floorRoute, { status: 500, body: { error: "unavailable" } });
    await open([computer("mac"), hub, "sam"]);
    tab(/Needs you/);
    expect(await screen.findByText("What waits on you on Sam’s MacBook couldn’t be read.")).toBeDefined();
    expect(screen.queryByText("Nothing needs you")).toBeNull();
    hub.fails.clear();
    press("Try again");
    expect(await screen.findByText("Nothing needs you")).toBeDefined();
  });

  it("never says nothing waits while a computer is asleep", async () => {
    await open([computer("one", { name: "One" }), hubOf({}), "sam"], [computer("two", { name: "Two", link: "asleep" }), hubOf({}), "sam"]);
    tab(/Needs you/);
    expect(await screen.findByText("This phone hasn’t read what waits on you there yet.")).toBeDefined();
    act(() => native.set("two", { link: "online" }));
    expect(await screen.findByText("Nothing needs you")).toBeDefined();
    act(() => native.set("two", { link: "asleep" }));
    expect(await screen.findByText("Nothing waited on you there when it was last seen.")).toBeDefined();
    expect(screen.queryByText("Nothing needs you")).toBeNull();
  });

  it("shows an asleep computer’s sessions as they were, and counts none", async () => {
    await open([computer("mac"), hubOf({ sessions: [session("a", { state: "working" }), session("b", { state: "blocked" })] }), "sam"]);
    expect(await screen.findByRole("button", { name: "Working 1" })).toBeDefined();
    act(() => native.set("mac", { link: "asleep" }));
    expect(await screen.findByText("Was working")).toBeDefined();
    expect(screen.getByText("Was waiting for you")).toBeDefined();
    expect(document.querySelector("[data-state='working'], [data-look]")).toBeNull();
    press("Working");
    expect(screen.queryByText("a")).toBeNull();
    expect(screen.getByText("Nothing to show while a computer is away")).toBeDefined();
  });

  it("counts what waits only while its computer says so, and shows the rest as past", async () => {
    await open([computer("mac"), hubOf({ sessions: [session("ours")], needs: [need("x", { who: { kind: "session", id: "ours", name: "ours", engine: "claude" } })] }), "sam"]);
    const counted = () => document.querySelector("nav .count")?.textContent;
    await waitFor(() => expect(counted()).toBe("1"));
    act(() => native.set("mac", { link: "asleep" }));
    await waitFor(() => expect(counted()).toBeUndefined());
    tab(/Needs you/);
    expect(screen.queryByText("1 waiting")).toBeNull();
    expect(document.querySelector(".need")!.className).toContain("past");
    tab(/Sessions/);
    fireEvent.click(screen.getByText("ours"));
    expect(await screen.findByText("When it was last seen, it asked:")).toBeDefined();
    act(() => native.set("mac", { link: "online" }));
    await waitFor(() => expect(counted()).toBe("1"));
    expect(screen.queryByText("When it was last seen, it asked:")).toBeNull();
  });

  it("shows kept sessions as they were until the computer has sent its own", async () => {
    native.saved.set("mac/desk", JSON.stringify({ sessions: { a: session("a", { state: "working" }) } }));
    const hub = hubOf({ sessions: [session("a", { state: "working" })] });
    const quiet = { fetch: hub.as("sam").fetch, socket: () => () => undefined };
    await open([computer("mac"), hub, "sam"]);
    act(() => {
      native.set("mac", { link: "offline" });
      native.add(computer("mac"), quiet);
    });
    expect(await screen.findByText("Was working")).toBeDefined();
  });
});

describe("an answer", () => {
  const routed = (id: string, ask: string) => need(id, { ask });

  it("leaves alone the page the person has gone on to", async () => {
    const hub = hubOf({ needs: [routed("a", "read one"), routed("b", "read two")] });
    let release = () => undefined as void;
    hub.holds.set("POST /api/desk/needs/decide", new Promise((done) => (release = done)));
    await open([computer("mac"), hub, "sam"]);
    tab(/Needs you/);
    fireEvent.click(await screen.findByText("Wants to read one"));
    press("Allow once");
    press("Back");
    fireEvent.click(screen.getByText("Wants to read two"));
    await act(async () => release());
    await waitFor(() => expect(hub.people.sam!.needs.map((n) => n.id)).toEqual(["b"]));
    await waitFor(() => expect(document.querySelector(".tabbed")!.textContent).not.toContain("read one"));
    expect(over().getByText("Wants to read two")).toBeDefined();
  });

  it("isn’t undone by a reading that began before it", async () => {
    const hub = hubOf({ needs: [routed("a", "read one")] });
    await open([computer("mac"), hub, "sam"]);
    tab(/Needs you/);
    fireEvent.click(await screen.findByText("Wants to read one"));
    let release = () => undefined as void;
    hub.holds.set("GET /api/desk/floor", new Promise((done) => (release = done)));
    const { refreshNeeds } = await import("./live");
    void refreshNeeds();
    await waitFor(() => expect(native.asked.filter((a) => a.path.startsWith("/api/desk/floor")).length).toBeGreaterThan(1));
    hub.holds.clear();
    press("Allow once");
    await waitFor(() => expect(hub.people.sam!.needs).toEqual([]));
    await act(() => new Promise((r) => setTimeout(r, 50)));
    release();
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(screen.getByText("Nothing needs you")).toBeDefined();
    expect(screen.queryByText("Wants to read one")).toBeNull();
  });

  it("waits for a fresh look when what it’s for changes", async () => {
    const batch = (...requestIds: string[]) =>
      need("batch:b", { ask: `archive ${requestIds.length} emails`, answer: { kind: "decide", at: { kind: "batch", batch: "b", requestIds } } });
    const hub = hubOf({ needs: [batch("1", "2")] });
    await open([computer("mac"), hub, "sam"]);
    tab(/Needs you/);
    fireEvent.click(await screen.findByText("Wants to archive 2 emails"));
    expect(over().getByRole("button", { name: "Approve all 2" })).toBeDefined();
    act(() => hub.change("sam", () => ({ needs: [batch("1", "2", "3")] })));
    expect(await screen.findByText("This changed while you had it open.")).toBeDefined();
    expect(over().getByText("Wants to archive 2 emails")).toBeDefined();
    expect(over().queryByRole("button", { name: /Approve all/ })).toBeNull();
    press("Show it as it is now");
    press("Approve all 3");
    await waitFor(() => expect(hub.people.sam!.needs).toEqual([]));
  });

  it("is asked again when part of what it’s for was answered elsewhere", async () => {
    const at = { kind: "batch" as const, batch: "b", requestIds: ["1", "2"] };
    const hub = hubOf({ needs: [need("batch:b", { ask: "archive 2 emails", answer: { kind: "decide", at } })] });
    await open([computer("mac"), hub, "sam"]);
    tab(/Needs you/);
    fireEvent.click(await screen.findByText("Wants to archive 2 emails"));
    act(() => hub.change("sam", () => ({ needs: [need("2", { ask: "archive an email" })] })));
    expect(await screen.findByText("This changed while you had it open.")).toBeDefined();
    press("Show it as it is now");
    press("Allow once");
    await waitFor(() => expect(hub.people.sam!.needs).toEqual([]));
  });

  it("isn’t offered for a session’s question, whose choices are shown", async () => {
    await open([computer("mac"), new SharedHub({ sam: sam() }), "sam"]);
    tab(/Needs you/);
    fireEvent.click(await screen.findByText("Which shops should search cover first?"));
    expect(over().getByText("Every shop")).toBeDefined();
    expect(over().getByText("It chose: The UK shop, if nobody answers")).toBeDefined();
    expect(over().getByText("Answer it in its terminal on Sam’s MacBook.")).toBeDefined();
    expect(over().queryByRole("button", { name: /Allow/ })).toBeNull();
    press("Back");
    const card = within(screen.getByRole("region", { name: "Which shops should search cover first?" }));
    expect(card.getByText("Its options: The UK shop · Every shop")).toBeDefined();
    expect(card.getByText("Answer it in its terminal on Sam’s MacBook.")).toBeDefined();
    expect(card.queryByRole("button", { name: /^(Allow|The UK shop|Every shop)/ })).toBeNull();
  });

  it("is given knowing the whole command, or the work it came from", async () => {
    await open([computer("mac"), new SharedHub({ sam: sam() }), "sam"]);
    tab(/Needs you/);
    fireEvent.click(await screen.findByText("Approve pushing main to origin"));
    expect(over().getByText("git push origin main").tagName).toBe("PRE");
    press("Back");
    fireEvent.click(screen.getByText("Wants to archive 12 emails"));
    expect(over().getByText("From the scheduled job “Tidy the inbox”")).toBeDefined();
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
    await screen.findByText("On its way: it’s still busy");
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
    await screen.findByText(/^You’re offline/);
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
    native.saved.set("mac/outbox", JSON.stringify([{ id: "o1", agent: "desk", text: "From before", at: "", state: "sending", tried: true }]));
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
    await screen.findByText("Waiting for the one above");
    fireEvent.click(screen.getAllByRole("button", { name: "Don’t send" })[0]!);
    await waitFor(() => expect(saysSent(hub)).toEqual(["Hello"]));
  });

  it.each([
    [403, "Not sent"],
    [429, "On its way: it’s still busy"],
  ])("says so when a message is refused with a %i without a reason", async (status, stands) => {
    const hub = hubOf({});
    hub.says.push({ status });
    await chat(hub);
    await screen.findByText("Say something to Desk");
    write("Hello");
    await screen.findByText(`${stands}: Your computer couldn’t do that, and didn’t say why.`);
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

describe("a form in a chat", () => {
  const FIELDS = [
    { name: "city", label: "City", type: "text", required: true },
    { name: "nights", label: "Nights", type: "number" },
    { name: "from", label: "From", type: "date" },
    { name: "class", label: "Class", type: "select", options: ["Standard", "First"] },
    { name: "seat", label: "Seat", type: "radio", options: ["Aisle", "Window"] },
    { name: "extras", label: "Extras", type: "checkbox", options: ["Bike", "Dog"] },
    { name: "flexible", label: "Flexible ticket", type: "checkbox" },
  ];
  const asked = { id: "form-1", from: "agent", text: `Where to?\n\n\`\`\`wf-form\n${JSON.stringify({ title: "Trip", submit_label: "Book it", fields: FIELDS })}\n\`\`\``, at: "2026-12-25T09:00:00Z" };
  const VALUES = { city: "Leeds", nights: 2, from: "2027-01-04", class: "First", seat: "Window", extras: ["Dog"], flexible: true };
  const chat = async (over: Partial<Person> = {}, says: SharedHub["says"][number][] = []) => {
    const hub = hubOf({ messages: [asked] as Person["messages"], ...over });
    hub.says.push(...says);
    await open([computer("mac"), hub, "sam"]);
    tab(/Chat/);
    await screen.findByLabelText(/^City/);
    return hub;
  };
  const city = () => screen.getByLabelText<HTMLInputElement>(/^City/);
  const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
  const fill = () => {
    fireEvent.change(city(), { target: { value: "Leeds" } });
    fireEvent.change(screen.getByLabelText("Nights"), { target: { value: "2" } });
    fireEvent.change(screen.getByLabelText("From"), { target: { value: "2027-01-04" } });
    fireEvent.change(screen.getByLabelText("Class"), { target: { value: "First" } });
    ["Window", "Dog", "Flexible ticket"].forEach((name) => fireEvent.click(screen.getByLabelText(name)));
  };
  const valuesIn = (text: string): unknown => JSON.parse(formAnswerParts(text)!.values);

  it("is filled in and sent once, as Desk sends it, and stays answered", async () => {
    const hub = await chat();
    fill();
    press("Book it");
    await waitFor(() => expect(saysSent(hub)).toHaveLength(1));
    const [sent] = saysSent(hub);
    expect(valuesIn(sent!)).toEqual(VALUES);
    expect(sent).toMatch(/^Submitted "Trip"\n- City: Leeds\n/);
    await waitFor(() => expect(button("Submitted").disabled).toBe(true));
    expect(screen.queryByText(/```json/)).toBeNull();
    tab(/Sessions/);
    tab(/Chat/);
    expect((await screen.findByRole<HTMLButtonElement>("button", { name: "Submitted" })).disabled).toBe(true);
    expect(said()).toHaveLength(1);
  });

  it("isn’t sent before what it needs is filled in", async () => {
    await chat();
    press("Book it");
    expect(await screen.findByRole("alert")).toBeDefined();
    expect(said()).toEqual([]);
    expect(city().disabled).toBe(false);
  });

  it("goes once the computer is back, once only", async () => {
    const hub = await chat({}, ["keptButLost"]);
    act(() => native.set("mac", { link: "offline" }));
    await screen.findByText(/^You’re offline/);
    fill();
    press("Book it");
    await screen.findByText("Waiting to send");
    expect(said()).toEqual([]);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    act(() => native.set("mac", { link: "online" }));
    await vi.advanceTimersByTimeAsync(20_000);
    await waitFor(() => expect(screen.queryByText("Waiting to send")).toBeNull());
    expect(saysSent(hub)).toHaveLength(1);
    expect(new Set(said().map((s) => s.id)).size).toBe(1);
  });

  it("says when it wasn’t sent, and keeps what was filled in to change", async () => {
    await chat({}, [{ status: 403, body: { error: "This phone can’t do that.", code: "phone_not_allowed" } }]);
    fill();
    press("Book it");
    await screen.findByText("Not sent: This phone can’t do that.");
    expect(button("Submitted").disabled).toBe(true);
    press("Don’t send");
    await waitFor(() => expect(button("Book it").disabled).toBe(false));
    expect(city().value).toBe("Leeds");
    expect(city().disabled).toBe(false);
  });

  it("keeps what was filled in wherever the person goes in the app", async () => {
    await chat({}, [{ status: 403, body: { error: "This phone can’t do that.", code: "phone_not_allowed" } }]);
    const away = async () => {
      tab(/Sessions/);
      tab(/Chat/);
      await screen.findByLabelText(/^City/);
    };
    const all = () => ({
      city: city().value,
      nights: screen.getByLabelText<HTMLInputElement>("Nights").value,
      from: screen.getByLabelText<HTMLInputElement>("From").value,
      class: screen.getByLabelText<HTMLSelectElement>("Class").value,
      ticked: ["Aisle", "Window", "Bike", "Dog", "Flexible ticket"].filter((name) => screen.getByLabelText<HTMLInputElement>(name).checked),
    });
    fill();
    const filled = all();
    await away();
    expect(all()).toEqual(filled);
    press("Book it");
    await screen.findByText("Not sent: This phone can’t do that.");
    await away();
    press("Don’t send");
    await waitFor(() => expect(button("Book it").disabled).toBe(false));
    expect(all()).toEqual(filled);
    expect(filled).toEqual({ city: "Leeds", nights: "2", from: "2027-01-04", class: "First", ticked: ["Window", "Dog", "Flexible ticket"] });
  });

  it("locks each of two forms in a message as it is answered, and no other", async () => {
    const one = (title: string, name: string) => `\`\`\`wf-form\n${JSON.stringify({ title, submit_label: `Send ${title}`, fields: [{ name, label: name, type: "text" }] })}\n\`\`\``;
    const hub = hubOf({ messages: [{ ...asked, text: `First\n\n${one("Trip", "Town")}\n\nThen\n\n${one("Stay", "Hotel")}` }] as Person["messages"] });
    await open([computer("mac"), hub, "sam"]);
    tab(/Chat/);
    fireEvent.change(await screen.findByLabelText("Town"), { target: { value: "Leeds" } });
    press("Send Trip");
    await waitFor(() => expect(saysSent(hub)).toHaveLength(1));
    tab(/Sessions/);
    tab(/Chat/);
    expect((await screen.findByLabelText<HTMLInputElement>("Town")).disabled).toBe(true);
    expect(screen.getByLabelText<HTMLInputElement>("Hotel").disabled).toBe(false);
    expect(button("Send Stay").disabled).toBe(false);
  });

  it("stands on its own in a list too, and links named after it still work", async () => {
    const one = (title: string, name: string) => `   \`\`\`wf-form\n   ${JSON.stringify({ title, submit_label: `Send ${title}`, fields: [{ name, label: name, type: "text" }] })}\n   \`\`\``;
    const hub = hubOf({ messages: [{ ...asked, text: `See [the map][m]\n\n1. Go\n${one("Trip", "Town")}\n   then rest\n2. Stay\n${one("Stay", "Hotel")}\n\n[m]: https://maps.example/` }] as Person["messages"] });
    await open([computer("mac"), hub, "sam"]);
    tab(/Chat/);
    fireEvent.change(await screen.findByLabelText("Hotel"), { target: { value: "Park" } });
    fireEvent.change(screen.getByLabelText("Town"), { target: { value: "Leeds" } });
    press("Send Trip");
    await waitFor(() => expect(saysSent(hub)).toHaveLength(1));
    tab(/Sessions/);
    tab(/Chat/);
    expect((await screen.findByLabelText<HTMLInputElement>("Town")).disabled).toBe(true);
    expect(screen.getByLabelText<HTMLInputElement>("Hotel").value).toBe("Park");
    expect(button("Send Stay").disabled).toBe(false);
    expect(screen.getByText("then rest").closest("pre")).toBeNull();
    fireEvent.click(screen.getByText("the map"));
    expect(await screen.findByText("https://maps.example/")).toBeDefined();
  });

  it("stays sent when more was said than the phone reads at once", async () => {
    const hub = await chat();
    hub.fails.set("GET /api/desk/conversations/desk", { status: 200, body: { messages: [{ id: "later", from: "agent", text: "Later", at: "2026-12-25T10:00:00Z" }], more: true } });
    fill();
    press("Book it");
    await waitFor(() => expect(said()).toHaveLength(1));
    await screen.findByText("Later");
    expect(screen.queryByRole("button", { name: "Book it" })).toBeNull();
  });

  it("holds an exercise done offline as done", async () => {
    const quiz = { ...asked, text: '```wf-learn\n{"kind":"qa","lang":"pt-BR","question":"O que você fez?"}\n```' };
    const hub = hubOf({ messages: [quiz] as Person["messages"] });
    native.saved.set("mac/outbox", JSON.stringify([{ id: "o1", agent: "desk", text: "My answers", at: "", state: "refused", tried: true }]));
    await open([computer("mac"), hub, "sam"]);
    tab(/Chat/);
    await screen.findByText("My answers");
    const foot = await screen.findByText("This question was answered already.");
    expect(foot.closest("[data-unsent]")).not.toBeNull();
    press("Don’t send");
    await waitFor(() => expect(screen.queryByText("This question was answered already.")).toBeNull());
  });

  it("shows as answered when it was on the computer", async () => {
    const answer = { id: "a-1", from: "user", text: formAnswer('Submitted "Trip"\n- City: York', { city: "York", flexible: false }), at: "2026-12-25T09:01:00Z" };
    await chat({ messages: [asked, answer] as Person["messages"] });
    expect(button("Submitted").disabled).toBe(true);
    expect(city().disabled).toBe(true);
  });

  it("can’t be filled in where the phone can’t write", async () => {
    const hub = hubOf({ agents: [{ id: "desk", name: "Desk", default: true }, { id: "juno", name: "Juno", default: false }], dms: { juno: [asked] as Person["messages"] } });
    await open([computer("mac"), hub, "sam"]);
    tab(/Chat/);
    press("Choose an agent");
    fireEvent.click(await screen.findByRole("button", { name: /^Juno/ }));
    expect((await screen.findByLabelText<HTMLInputElement>(/^City/)).disabled).toBe(true);
  });
});

describe("a card in a chat", () => {
  const YES_NO = [{ label: "Monthly", suggested: true }, { label: "Yearly", suggested: false }];
  const says = (text: string, desk: object = {}, over: object = {}) => ({ id: "card-1", from: "agent", text, at: new Date().toISOString(), desk, ...over });
  const asks = (over: object = {}) => ({ item: { itemId: "i", ...over } });
  const chat = async (person: object, over: Partial<Computer> = {}) => {
    const hub = hubOf(person as Partial<Person>);
    await open([computer("mac", over), hub, "sam"]);
    tab(/Chat/);
    return hub;
  };
  const log = () => within(screen.getByRole("log"));
  const acts = () => native.asked.filter((a) => a.method === "POST").map(({ path, body }) => ({ path, body }));

  it("is answered there, once, and shows as answered", async () => {
    const asked = item("i", { title: "Which plan?", what: "Which plan? Both renew by themselves.", choices: YES_NO, revision: "r1" });
    const hub = await chat({ messages: [says("**Needs you.** Which plan?", asks())], items: [asked] });
    expect(await log().findByText("Both renew by themselves.")).toBeDefined();
    hub.settles = { state: "answered", result: "You answered: Yearly" };
    fireEvent.click(log().getByRole("button", { name: /Yearly/ }));
    fireEvent.click(log().getByRole("button", { name: /Yearly/ }));
    expect(await log().findByText("You answered: Yearly")).toBeDefined();
    expect(log().queryByRole("button", { name: /Yearly/ })).toBeNull();
    expect(acts()).toEqual([{ path: "/api/desk/needs-you/i/answer", body: { answer: "Yearly", revision: "r1" } }]);
  });

  it("has Done when only the person can do it", async () => {
    const hub = await chat({ messages: [says("**For you.** Sign the form", asks({ forYou: true }))], items: [item("i", { title: "Sign the form", what: "Sign the form", forYou: true })] });
    hub.settles = { state: "done", result: "You did it." };
    fireEvent.click(await log().findByRole("button", { name: "Done" }));
    expect(await log().findByText("You did it.")).toBeDefined();
    expect(log().getAllByText(/Sign the form/)).toHaveLength(1);
    expect(acts().map((a) => a.path)).toEqual(["/api/desk/needs-you/i/done"]);
  });

  it("shows as answered when that was on the computer", async () => {
    const hub = await chat({ messages: [says("**Needs you.** Which plan?", asks())], items: [item("i", { choices: YES_NO })] });
    await log().findByRole("button", { name: /Monthly/ });
    act(() => hub.change("sam", () => ({ items: [item("i", { state: "answered", result: "You answered: Monthly" })] })));
    expect(await log().findByText("You answered: Monthly")).toBeDefined();
    expect(log().queryByRole("button")).toBeNull();
  });

  it("is looked for again when it comes before the list has it, and only then said to be missing", async () => {
    const hub = await chat({ messages: [] });
    await waitFor(() => expect(native.asked.some((a) => a.path === "/api/desk/needs-you")).toBe(true));
    act(() => hub.change("sam", () => ({ messages: [says("**Needs you.** Which plan?", asks())] as Person["messages"] })));
    expect(await log().findByText("This isn’t in Needs you now. See it in Desk on Sam’s MacBook.")).toBeDefined();
    act(() => hub.change("sam", () => ({ items: [item("i", { choices: YES_NO })] })));
    expect(await log().findByRole("button", { name: /Monthly/ })).toBeDefined();
    expect(log().queryByText(/isn’t in Needs you/)).toBeNull();
  });

  it("can’t be answered while the computer is away", async () => {
    native.saved.set("mac/desk", JSON.stringify({ items: [item("i", { choices: YES_NO })] }));
    native.saved.set("mac/chat", JSON.stringify({ agents: { desk: { name: "Desk", used: 1, read: { messages: [{ id: "card-1", role: "assistant", content: "Which plan?", at: "2026-12-25T08:13:00Z", status: "complete", tools: [], desk: asks() }], before: null } } } }));
    await chat({}, { link: "asleep" });
    expect((await log().findByRole<HTMLButtonElement>("button", { name: /Monthly/ })).disabled).toBe(true);
  });

  it("says when an answer wasn’t taken, and offers it again", async () => {
    const hub = await chat({ messages: [says("**Needs you.** Which plan?", asks())], items: [item("i", { choices: YES_NO })] });
    hub.fails.set("POST /api/desk/needs-you/i/answer", { status: 500, body: { error: "It couldn’t be saved." } });
    fireEvent.click(await log().findByRole("button", { name: /Monthly/ }));
    expect(await log().findByRole("alert")).toBeDefined();
    expect(log().getByRole<HTMLButtonElement>("button", { name: /Monthly/ }).disabled).toBe(false);
  });

  it.each([
    ["a suggestion", { suggestions: [{ id: "s", text: "Tidy up", state: "open" }] }, "The buttons for this are in Desk on Sam’s MacBook."],
    ["an offer to move their words", asks({ kind: "move" }), "The buttons for this are in Desk on Sam’s MacBook."],
    ["a plan", { plan: { id: "p", revision: 1 } }, "The buttons for this are in Desk on Sam’s MacBook."],
    ["its directives", { directives: { bossScope: "all" } }, "The buttons for this are in Desk on Sam’s MacBook."],
    ["what can be undone", { decisions: [{ id: "d", text: "Told it to wait", undo: "undo" }] }, "The buttons for this are in Desk on Sam’s MacBook."],
    ["a roundup", { needsList: ["i"] }, "What still waits on you is in Needs you."],
  ])("says where %s is dealt with, and keeps its words", async (_, desk, where) => {
    await chat({ messages: [says("Here it is", desk)] });
    expect(await log().findByText("Here it is")).toBeDefined();
    expect(log().getByText(where)).toBeDefined();
    expect(log().queryByRole("button")).toBeNull();
  });

  it("isn’t answered as something else than was read", async () => {
    const asked = (title: string, revision: string) => item("i", { title, what: title, revision, choices: YES_NO });
    const hub = await chat({ messages: [says("**Needs you.** Which plan?", asks())], items: [asked("Which plan?", "r1")] });
    await log().findByRole("button", { name: /Yearly/ });
    act(() => hub.change("sam", () => ({ items: [asked("Cancel which plan?", "r2")] })));
    fireEvent.click(await log().findByRole("button", { name: "Show it as it is now" }));
    expect(log().getByText("Cancel which plan?")).toBeDefined();
    expect(acts()).toEqual([]);
    hub.people.sam!.items = [asked("Cancel both plans?", "r3")];
    fireEvent.click(log().getByRole("button", { name: /Yearly/ }));
    fireEvent.click(await log().findByRole("button", { name: "Show it as it is now" }));
    expect(log().getByText("Cancel both plans?")).toBeDefined();
    expect(acts().map((a) => a.body)).toEqual([{ answer: "Yearly", revision: "r2" }]);
  });

  it("takes no tap until it has stood still, nor one meant for what it asked before", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    waits.forStill = true;
    const stamps = vi.spyOn(Event.prototype, "timeStamp", "get").mockImplementation(() => performance.now());
    const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
    const asked = (title: string, revision: string) => item("i", { title, what: title, revision, choices: YES_NO });
    const hub = await chat({ messages: [says("**Needs you.** Which plan?", asks())], items: [asked("Which plan?", "r1")] });
    const tapped = async (name: RegExp | string): Promise<number> => {
      fireEvent.click(await log().findByRole("button", { name }));
      await pass(100);
      return acts().length;
    };
    expect(await tapped(/Yearly/)).toBe(0);
    await pass(700);
    act(() => hub.change("sam", () => ({ items: [asked("Cancel which plan?", "r2")] })));
    await log().findByRole("button", { name: "Show it as it is now" });
    await pass(700);
    await tapped("Show it as it is now");
    expect(await tapped(/Yearly/)).toBe(0);
    await pass(700);
    expect(await tapped(/Yearly/)).toBe(1);
    expect(acts()[0]!.body).toEqual({ answer: "Yearly", revision: "r2" });
    stamps.mockRestore();
  });

  it("is answered only where it was asked last", async () => {
    const again = says("**Still waiting on you.** Which plan?", asks(), { id: "card-2" });
    await chat({ messages: [says("**Needs you.** Which plan?", asks()), again], items: [item("i", { title: "Which plan?", choices: YES_NO })] });
    expect(await log().findAllByRole("button", { name: /Monthly/ })).toHaveLength(1);
    expect(within(log().getAllByRole("article")[1]!).getByRole("button", { name: /Monthly/ }).className).toContain("suggests");
  });

  it("is answered from a line about another channel too", async () => {
    const line = says("**Billing** · needs you: Which plan?", {}, { mark: { pointer: { conversation: "billing", updates: 1, itemId: "i" } } });
    await chat({ messages: [line], items: [item("i", { title: "Which plan?", choices: YES_NO })] });
    expect(await log().findByRole("button", { name: /Monthly/ })).toBeDefined();
  });

  it("says to write when it offers no answers", async () => {
    await chat({ messages: [says("**Needs you.** What’s the budget?", asks())], items: [item("i", { title: "What’s the budget?" })] });
    expect(await log().findByText("To answer, write a message here.")).toBeDefined();
  });

  it("leaves what a session waits on to Needs you, which can allow it", async () => {
    const waits = need("n", { who: { kind: "session", id: "one", name: "one" } } as Partial<Need>);
    await chat({ messages: [says("**Needs you.** Run it?", asks())], needs: [waits], items: [item("i", { title: "Run it?", kind: "approval", session: "one" })] });
    expect(await log().findByText("Answer this in Needs you.")).toBeDefined();
    expect(log().queryByRole("button")).toBeNull();
  });

  it("says why an answer takes the computer, when its computer says so", async () => {
    const hub = await chat({ messages: [says("**Needs you.** Which plan?", asks())], items: [item("i", { title: "Which plan?", choices: YES_NO })] });
    hub.needFaceId.add("i");
    fireEvent.click(await log().findByRole("button", { name: new RegExp(YES_NO[0]!.label) }));
    expect(await log().findByText(/Approve it in Desk on your computer/)).toBeDefined();
  });

  it("says an answer was sent when the list can’t be read after", async () => {
    const hub = await chat({ messages: [says("**Needs you.** Which plan?", asks())], items: [item("i", { title: "Which plan?", choices: YES_NO })] });
    const answer = await log().findByRole("button", { name: /Monthly/ });
    hub.fails.set("GET /api/desk/needs-you", { status: 500, body: { error: "unavailable" } });
    fireEvent.click(answer);
    expect(await log().findByText("Sent to Sam’s MacBook.")).toBeDefined();
    expect(log().queryByRole("button", { name: /Monthly/ })).toBeNull();
  });

  it("doesn’t take a later failure to read for an answer", async () => {
    const asked = (over: object) => item("i", { title: "Which plan?", choices: YES_NO, ...over });
    const hub = await chat({ messages: [says("**Needs you.** Which plan?", asks())], items: [asked({})] });
    hub.settles = { state: "snoozed" };
    fireEvent.click(await log().findByRole("button", { name: "Tomorrow" }));
    expect(await log().findByText("You put this off.")).toBeDefined();
    act(() => hub.change("sam", () => ({ items: [asked({ state: "open" })] })));
    await waitFor(() => expect(log().queryByText("You put this off.")).toBeNull());
    const reads = () => native.asked.filter((a) => a.path === "/api/desk/needs-you").length;
    const before = reads();
    hub.fails.set("GET /api/desk/needs-you", { status: 500, body: { error: "unavailable" } });
    act(() => hub.change("sam", () => ({})));
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
    await act(async () => void (await Promise.resolve()));
    expect(log().queryByText(/^Sent to/)).toBeNull();
    expect(log().getByRole("button", { name: /Monthly/ })).toBeDefined();
  });

  it("goes on from what came of it, but never takes the person from what they write", async () => {
    const asked = (id: string) => item(id, { title: `Question ${id}`, choices: YES_NO });
    const ask = (id: string) => says(`**Needs you.** Question ${id}`, asks({ itemId: id }), { id: `card-${id}` });
    const hub = await chat({ messages: [ask("i"), ask("j")], items: [asked("i"), asked("j")] });
    const card = async (n: number) => within(await waitFor(() => log().getAllByRole("region")[n]!));
    hub.settles = { state: "answered", result: "You answered: Monthly" };
    const first = (await card(0)).getByRole("button", { name: /Monthly/ });
    first.focus();
    fireEvent.click(first);
    await waitFor(() => expect(document.activeElement?.textContent).toBe("You answered: Monthly"));
    const box = screen.getByRole("textbox");
    fireEvent.click((await card(1)).getByRole("button", { name: /Monthly/ }));
    box.focus();
    await waitFor(() => expect(log().getAllByText("You answered: Monthly")).toHaveLength(2));
    expect(document.activeElement).toBe(box);
  });

  it("keeps where a plan is approved when the boss says more", async () => {
    const plan = says("Here is the plan", { plan: { id: "p", revision: 1 } }, { mark: { request_id: "r" } });
    await chat({ messages: [plan, says("Approve it on its card", {}, { id: "more" })] });
    await log().findByText("Approve it on its card");
    expect(within(log().getAllByRole("article")[0]!).getByText("The buttons for this are in Desk on Sam’s MacBook.")).toBeDefined();
  });

  it("sends a question of another channel, without answers, to the computer", async () => {
    const line = says("**Billing** · needs you: What’s the budget?", {}, { mark: { pointer: { conversation: "billing", updates: 1, itemId: "i" } } });
    await chat({ messages: [line], items: [item("i", { title: "What’s the budget?" })] });
    expect(await log().findByText("Answer this in Desk on Sam’s MacBook.")).toBeDefined();
  });

  it.each([
    ["Ship it", "Ship items today", "Ship items today"],
    ["Rotate the key", "Rotate the key. It ran out.", "It ran out."],
    ["Which fix?", "Which fix?\n- Revert it", "- Revert it"],
  ])("says what is beyond its question, in whole words: %s", async (title, what, shows) => {
    await chat({ messages: [says(`**For you.** ${title}`, asks())], items: [item("i", { title, what, forYou: true })] });
    expect(await log().findByText(shows)).toBeDefined();
  });

  it("leaves nothing under what was settled long ago, or said before the last", async () => {
    const old = Array.from({ length: 9 }, (_, i) => says(`Old ${i}`, i % 2 ? asks({ itemId: `gone-${i}` }) : { needsList: ["x"] }, { id: `old-${i}`, at: "2026-12-01T09:00:00Z" }));
    await chat({ messages: [...old, says("All done", {}, { id: "end" })] });
    await log().findByText("All done");
    await waitFor(() => expect(native.asked.filter((a) => a.path === "/api/desk/needs-you").length).toBeGreaterThan(1));
    expect(log().getAllByRole("article").map((a) => a.textContent)).toEqual([...old.map((m) => m.text), "All done"]);
  });

  it("is never nothing, though its message has no words", async () => {
    await chat({ messages: [says("", { plan: { id: "p", revision: 1 } }, { mark: { request_id: "r" } })] });
    expect(await log().findByText("The buttons for this are in Desk on Sam’s MacBook.")).toBeDefined();
  });

  it("adds nothing to an ordinary message", async () => {
    await chat({ messages: [says("All done", {})] });
    expect((await log().findByRole("article")).textContent).toBe("All done");
  });
});

describe("while an agent works on an answer", () => {
  const log = () => screen.getByRole("log");
  const inLog = (text: string) => waitFor(() => within(log()).getByText(text));
  const thinking = () => within(log()).queryByText(/ is thinking/);
  /** What VoiceOver was last told apart from the conversation. */
  const heard = () => document.querySelector(".heard")!.textContent;
  const unsure = "This phone can’t tell whether Desk is still working.";
  const state = (hub: SharedHub, over: Partial<BossView>) => act(() => hub.change("sam", ({ bosses }) => ({ bosses: bosses.map((b) => ({ ...b, ...over })) })));
  const answer = (hub: SharedHub) =>
    act(() =>
      hub.change("sam", ({ messages, bosses }) => ({
        messages: [...messages, { id: "answer", from: "desk", text: "All done", at: new Date().toISOString() }],
        bosses: bosses.map((b) => ({ ...b, state: "idle" as const })),
        working: [],
      })),
    );
  const turn = (id: string, now: string, over: Partial<Work> = {}): Work => ({
    who: { kind: "agent", id, name: id, engine: null },
    what: "",
    place: { kind: "dm" },
    since: "2026-12-25T09:00:00Z",
    heardAt: "2026-12-25T09:01:00Z",
    endedAt: null,
    outcome: null,
    gist: { purpose: null, now, at: "2026-12-25T09:01:00Z" },
    ...over,
  });
  const chat = async (over: Partial<Person> = {}) => {
    const hub = hubOf(over);
    await open([computer("mac"), hub, "sam"]);
    tab(/Chat/);
    await screen.findByRole("textbox");
    return hub;
  };

  it("says so at the end of the chat from when the computer has the message to the answer", async () => {
    const hub = await chat();
    await screen.findByText("Say something to Desk");
    expect(thinking()).toBeNull();
    write("Hello");
    await inLog("Desk is thinking");
    expect(log().querySelector(".talk-list")!.lastElementChild).toBe(thinking());
    expect(heard()).toBe("Desk is thinking");
    state(hub, { state: "working" });
    act(() => hub.change("sam", () => ({ working: [turn("desk", "Reading the billing notes. It then writes to you.")] })));
    await inLog("Desk is thinking · reading the billing notes");
    expect(heard()).toBe("Desk is thinking");
    expect(thinking()!.getAttribute("aria-live")).toBe("off");
    answer(hub);
    await screen.findByText("All done");
    await waitFor(() => expect(thinking()).toBeNull());
    expect(heard()).toBe("");
  });

  it("says nothing before the computer has the message, or when it’s refused", async () => {
    const hub = await chat();
    await screen.findByText("Say something to Desk");
    act(() => native.set("mac", { link: "offline" }));
    await screen.findByText(/^You’re offline/);
    write("Hello");
    await screen.findByText("Waiting to send");
    expect(thinking()).toBeNull();
    expect(within(log()).queryByText(unsure)).toBeNull();
    hub.says.push({ status: 403, body: { error: "This phone can’t do that.", code: "phone_not_allowed" } });
    act(() => native.set("mac", { link: "online" }));
    await screen.findByText("Not sent: This phone can’t do that.");
    expect(thinking()).toBeNull();
  });

  it("doesn’t go on guessing when the computer never says it began", async () => {
    await chat();
    await screen.findByText("Say something to Desk");
    vi.useFakeTimers({ shouldAdvanceTime: true });
    write("Hello");
    await inLog("Desk is thinking");
    await act(() => vi.advanceTimersByTimeAsync(11_000));
    expect(thinking()).toBeNull();
  });

  it("goes when the agent stops without an answer", async () => {
    const hub = await chat();
    await screen.findByText("Say something to Desk");
    write("Hello");
    act(() => hub.change("sam", () => ({ working: [turn("desk", "Now working on: Hello")] })));
    await inLog("Desk is thinking");
    act(() => hub.change("sam", () => ({ working: [] })));
    await waitFor(() => expect(thinking()).toBeNull());
  });

  it("shows any agent’s own answer being worked on, and nothing else it does", async () => {
    const agents = [{ id: "desk", name: "Desk", default: true }, { id: "juno", name: "Juno", default: false, takesPhoneMessages: true }];
    const hub = await chat({ agents, working: [turn("juno", "Old", { place: { kind: "room", room: "r", thread: null } }), turn("juno", "Old", { place: { kind: "dm", thread: "t" } }), turn("juno", "Old", { background: { kind: "work" } as unknown as Work["background"] })] });
    press("Choose an agent");
    fireEvent.click(await screen.findByRole("button", { name: /^Juno/ }));
    await screen.findByText("Say something to Juno");
    expect(thinking()).toBeNull();
    act(() => hub.change("sam", () => ({ working: [turn("juno", "From the turn before", { since: "2026-12-25T09:02:00Z" })] })));
    await inLog("Juno is thinking");
    act(() => hub.change("sam", () => ({ working: [turn("juno", "Checking the prices")] })));
    await inLog("Juno is thinking · checking the prices");
    act(() => hub.change("sam", () => ({ working: [] })));
    await waitFor(() => expect(thinking()).toBeNull());
  });

  it("says it can’t tell once the connection is lost", async () => {
    await chat({ working: [turn("desk", "Working on it now.")] });
    await inLog("Desk is thinking");
    act(() => native.set("mac", { link: "offline" }));
    await inLog(unsure);
    expect(thinking()).toBeNull();
    act(() => native.set("mac", { link: "online" }));
    await inLog("Desk is thinking");
    expect(within(log()).queryByText(unsure)).toBeNull();
  });

  it("says a boss works, not that it’s thinking here, when it works elsewhere", async () => {
    await chat({ bosses: [boss({ state: "working" })], working: [turn("desk", "Old", { place: { kind: "slack", team: null, channel: "c", thread: null } })] });
    await screen.findByRole("button", { name: "Stop Desk" });
    expect(thinking()).toBeNull();
  });

  it("goes on saying it can’t tell for as long as the connection is lost", async () => {
    await chat();
    await screen.findByText("Say something to Desk");
    vi.useFakeTimers({ shouldAdvanceTime: true });
    write("Hello");
    await inLog("Desk is thinking");
    act(() => native.set("mac", { link: "offline" }));
    await inLog(unsure);
    await act(() => vi.advanceTimersByTimeAsync(35_000));
    expect(within(log()).getByText(unsure)).toBeDefined();
    act(() => native.set("mac", { link: "online" }));
    await act(() => vi.advanceTimersByTimeAsync(11_000));
    await waitFor(() => expect(within(log()).queryByText(unsure)).toBeNull());
    expect(thinking()).toBeNull();
  });

  it("offers no Stop for an agent this phone can’t write to", async () => {
    const agents = [{ id: "desk", name: "Desk", default: true }, { id: "juno", name: "Juno", default: false, takesPhoneMessages: false }];
    await chat({ agents, working: [turn("juno", "Checking the prices")] });
    press("Choose an agent");
    fireEvent.click(await screen.findByRole("button", { name: /^Juno/ }));
    await inLog("Juno is thinking · checking the prices");
    expect(screen.queryByRole("button", { name: "Stop Juno" })).toBeNull();
  });

  it("asks who works far less often than for the answer", async () => {
    await chat();
    await screen.findByText("Say something to Desk");
    vi.useFakeTimers({ shouldAdvanceTime: true });
    write("Hello");
    await inLog("Desk is thinking");
    const asked = (path: string) => native.asked.filter((a) => a.path.startsWith(path)).length;
    const [floor, talk] = [asked("/api/desk/floor"), asked("/api/desk/conversations/desk?")];
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(asked("/api/desk/conversations/desk?") - talk).toBeGreaterThanOrEqual(9);
    expect(asked("/api/desk/floor") - floor).toBeLessThanOrEqual(3);
  });
});

describe("who the chat is with", () => {
  const withoutBoss = (person: Partial<Person> = {}) => hubOf({ bosses: [], ...person });
  const inGroup = (over: Partial<BossView>) => boss({ scope: { kind: "group", group: "g" }, ...over });
  const juno = (over: Partial<Person> = {}) =>
    hubOf({ agents: [{ id: "juno", name: "Juno", default: true }], bosses: [inGroup({ agent: "juno", name: "Juno" })], ...over });

  it("is the person’s own agent when it’s a boss and none is over everything", async () => {
    const hub = juno();
    await open([computer("mac"), hub, "sam"]);
    tab(/Chat/);
    await screen.findByText("Say something to Juno");
    write("Hello");
    await waitFor(() => expect(saysSent(hub)).toEqual(["Hello"]));
    expect(native.asked.some((a) => a.path === "/api/desk/dm/juno/say")).toBe(true);
  });

  it("is for the person to choose when their own agent isn’t a boss", async () => {
    await open([computer("mac"), juno({ bosses: [inGroup({ agent: "other", name: "Other" })] }), "sam"]);
    tab(/Chat/);
    expect(await screen.findByText("Who do you want to talk to?")).toBeDefined();
    fireEvent.click(document.querySelector(".tabbed .button.main")!);
    fireEvent.click(await over().findByText("Other"));
    expect(await screen.findByText("Say something to Other")).toBeDefined();
  });

  it("says so when the person’s agents couldn’t be read", async () => {
    const hub = withoutBoss();
    hub.fails.set("GET /api/agents", { status: 500, body: { error: "unavailable" } });
    await open([computer("mac"), hub, "sam"]);
    tab(/Chat/);
    expect(await screen.findByText("Your agents couldn’t be read")).toBeDefined();
  });

  it("neither works nor is paused as last known, once that can’t be read", async () => {
    const hub = hubOf({ bosses: [boss({ state: "working", paused: "It spent today’s budget." })] });
    await open([computer("mac"), hub, "sam"]);
    tab(/Chat/);
    await screen.findByRole("button", { name: "Stop Desk" });
    hub.fails.set("GET /api/desk/floor", { status: 500, body: { error: "unavailable" } });
    act(() => hub.change("sam", () => ({})));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Stop Desk" })).toBeNull());
    expect(screen.queryByText("It spent today’s budget.")).toBeNull();
  });

  it("keeps showing what waits to go when there is nobody to talk to", async () => {
    native.saved.set("mac/outbox", JSON.stringify([{ id: "o1", agent: "desk", text: "From before", at: "", state: "refused", tried: true }]));
    await open([computer("mac"), withoutBoss({ agents: [] }), "sam"]);
    tab(/Chat/);
    expect(await screen.findByText("No agents yet")).toBeDefined();
    expect(screen.getByText("From before")).toBeDefined();
    press("Don’t send");
    await waitFor(() => expect(screen.queryByText("From before")).toBeNull());
  });

  it("stops saying the boss is paused once it isn’t", async () => {
    const hub = hubOf({ bosses: [boss({ paused: "It spent today’s budget." })] });
    hub.says.push({ status: 200, body: { kept: true, paused: "It spent today’s budget." } });
    await open([computer("mac"), hub, "sam"]);
    tab(/Chat/);
    await screen.findByText("It spent today’s budget.");
    write("Hello");
    await waitFor(() => expect(said()).toHaveLength(1));
    act(() => hub.change("sam", () => ({ bosses: [boss()] })));
    await waitFor(() => expect(screen.queryByText("It spent today’s budget.")).toBeNull());
  });

  it("shows a message once when the computer has it and the conversation is past it", async () => {
    const hub = hubOf({});
    hub.says.push({ status: 200, body: { kept: true } });
    await open([computer("mac"), hub, "sam"]);
    tab(/Chat/);
    await screen.findByText("Say something to Desk");
    write("Hello");
    await waitFor(() => expect(said()).toHaveLength(1));
    await waitFor(() => expect(screen.queryByText("Hello")).toBeNull());
  });
});

describe("choosing an agent", () => {
  const MIDNIGHT = "2026-12-24T00:00:00Z";
  const said1 = (id: string, text: string) => [{ id, from: "assistant", text, at: MIDNIGHT }];
  const listed = (...names: string[]) => names.map((name) => ({ id: name.toLowerCase(), name, default: name === "Desk" }));
  const groupBoss = (over: Partial<BossView> = {}) => boss({ scope: { kind: "group", group: "g" }, agent: "juno", name: "Juno", ...over });
  const crew = (person: Partial<Person> = {}) =>
    hubOf({ bosses: [boss(), groupBoss()], agents: listed("Desk", "Juno", "Robin"), dms: { juno: said1("j1", "From Juno"), robin: said1("r1", "From Robin") }, ...person });
  const openChat = async (...computers: Parameters<typeof open>) => {
    await open(...computers);
    tab(/Chat/);
  };
  const choose = async (name: string, on?: string) => {
    fireEvent.click(await screen.findByRole("button", { name: /^Choose an agent/ }));
    const place = on ? within(over().getByRole("heading", { level: 2, name: on }).closest("section")!) : over();
    fireEvent.click(await place.findByText(name));
    await screen.findByRole("heading", { level: 1, name });
  };
  const rows = () => [...document.querySelectorAll(".over .rows b")].map((b) => b.textContent);
  const sentTo = () => native.asked.filter((a) => a.path.endsWith("/say")).map((a) => [a.computer, a.path.split("/")[4], (a.body as { text: string }).text]);
  const kept = (name: string) => JSON.parse(native.saved.get(`mac/${name}`)!);
  const shownHere = (text: string) => within(screen.getByRole("log")).queryByText(text) !== null;

  it("lists those of each computer, the last used first, and opens there the next time", async () => {
    const [one, two] = [computer("one", { name: "One" }), computer("two", { name: "Two" })];
    await openChat([one, crew(), "sam"], [two, crew({ bosses: [boss({ name: "Atlas" })], agents: [] }), "sam"]);
    await screen.findByText("Say something to Desk");
    press(/^Choose an agent/);
    await waitFor(() => expect(rows()).toEqual(["Desk", "Juno", "Robin", "Atlas"]));
    expect(over().getByText("Your main boss", { selector: "section:first-of-type *" })).toBeDefined();
    fireEvent.click(over().getByText("Atlas"));
    await screen.findByText("Say something to Atlas");
    await choose("Juno");
    press(/^Choose an agent/);
    expect(rows()).toEqual(["Juno", "Desk", "Robin", "Atlas"]);
    expect(over().getByRole("button", { current: true }).textContent).toContain("Juno");
    await waitFor(() => expect(JSON.parse(native.saved.get("one/chat")!).agents.juno.used).toBeGreaterThan(0), { timeout: 2_000 });

    cleanup();
    stop();
    vi.resetModules();
    await openChat([one, crew(), "sam"], [two, crew(), "sam"]);
    expect(await screen.findByRole("heading", { level: 1, name: "Juno" })).toBeDefined();
  });

  it("gives each its own conversation, draft and waiting messages", async () => {
    const hub = crew();
    await openChat([computer("mac"), hub, "sam"]);
    await screen.findByText("Say something to Desk");
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Half a thought" } });
    await choose("Juno");
    expect(await screen.findByText("From Juno")).toBeDefined();
    expect(screen.getByRole<HTMLTextAreaElement>("textbox").value).toBe("");
    act(() => native.set("mac", { link: "offline" }));
    write("For Juno");
    expect(await screen.findByText("Waiting to send")).toBeDefined();
    await choose("Desk");
    expect(shownHere("From Juno") || shownHere("For Juno")).toBe(false);
    expect(screen.getByRole<HTMLTextAreaElement>("textbox").value).toBe("Half a thought");
    press("Send");
    await screen.findByText("Half a thought");
    expect(kept("outbox").map((m: { agent: string; text: string }) => [m.agent, m.text])).toEqual([["juno", "For Juno"], ["desk", "Half a thought"]]);
    act(() => native.set("mac", { link: "online" }));
    await waitFor(() => expect(sentTo()).toHaveLength(2));
    expect(sentTo()).toEqual(expect.arrayContaining([["mac", "juno", "For Juno"], ["mac", "desk", "Half a thought"]]));
    await waitFor(() => expect(kept("outbox")).toEqual([]));
  });

  it("holds up no agent’s messages for another’s, and sends each only where it was written", async () => {
    const hub = crew();
    hub.says.push({ status: 403, body: { error: "No.", code: "phone_not_allowed" } });
    await openChat([computer("mac"), hub, "sam"]);
    await screen.findByText("Say something to Desk");
    write("/reset");
    await screen.findByText("Not sent: No.");
    await choose("Juno");
    write("Hello");
    await waitFor(() => expect(sentTo()).toEqual([["mac", "desk", "/reset"], ["mac", "juno", "Hello"]]));
    expect(hub.saidWith("sam", "desk")).toEqual([]);
    press(/^Choose an agent/);
    expect(await over().findByText("1 message for you to look at")).toBeDefined();
  });

  it("leaves a message with its agent while the person moves on before it’s taken", async () => {
    const hub = crew();
    hub.says.push({ status: 202, body: { kept: false } });
    await openChat([computer("mac"), hub, "sam"]);
    await screen.findByText("Say something to Desk");
    write("For Desk");
    await screen.findByText("On its way: it’s still busy");
    await choose("Juno");
    await waitFor(() => expect(sentTo()).toHaveLength(2), { timeout: 4_000 });
    expect(new Set(sentTo().map(([, agent]) => agent))).toEqual(new Set(["desk"]));
    expect(new Set(said().map((s) => s.id)).size).toBe(1);
    expect(shownHere("For Desk")).toBe(false);
  });

  it("ends one its computer stopped, sends the next, and sends it again only as a new one", async () => {
    const hub = crew();
    hub.says.push({ status: 200, body: { kept: false, stopped: true } });
    await openChat([computer("mac"), hub, "sam"]);
    await screen.findByText("Say something to Desk");
    write("Stopped one");
    expect(await screen.findByText("Stopped")).toBeDefined();
    write("The next");
    await waitFor(() => expect(sentTo().map(([, , text]) => text)).toEqual(["Stopped one", "The next"]));
    press(/^Choose an agent/);
    await over().findByText("Juno");
    expect(over().queryByText(/waiting to send|to look at/)).toBeNull();
    fireEvent.click(over().getByRole("button", { name: /^Desk/ }));
    press("Send again");
    await waitFor(() => expect(sentTo()).toHaveLength(3));
    expect(sentTo()[2]).toEqual(["mac", "desk", "Stopped one"]);
    expect(new Set(said().map((s) => s.id)).size).toBe(3);
    await waitFor(() => expect(kept("outbox").some((m: { state: string }) => m.state === "stopped")).toBe(false));
  });

  describe("one its computer stopped", () => {
    const STOPS = { status: 200, body: { kept: false, stopped: true } };
    const row = (id: string, from: "user" | "assistant", text: string, at: string) => ({ id, from, text, at });
    /** What the conversation shows, from its top: what was said, and how each message still on the phone stands. */
    const shown = () => [...screen.getByRole("log").querySelectorAll(".bubble, .reply, [role=status]")].map((e) => (e.querySelector("p") ?? e).textContent);
    const sends = async (text: string) => {
      const before = said().length;
      write(text);
      await waitFor(() => expect(said()).toHaveLength(before + 1));
    };
    const stops = async (hub: SharedHub, text: string) => {
      const before = screen.queryAllByText("Stopped").length;
      hub.says.push(STOPS);
      await sends(text);
      await waitFor(() => expect(screen.getAllByText("Stopped")).toHaveLength(before + 1));
    };
    const answers = (hub: SharedHub, id: string, text: string, at = new Date().toISOString()) =>
      act(() => hub.change("sam", ({ messages }) => ({ messages: [...messages, row(id, "assistant", text, at)] })));
    const begin = async (hub: SharedHub, first: string) => {
      await openChat([computer("mac"), hub, "sam"]);
      await screen.findByText(first);
    };
    const NOW = new Date().toISOString();

    it("stays where it was written, above what is sent and answered later", async () => {
      const hub = crew({ messages: [row("a1", "assistant", "Hello", NOW)] });
      await begin(hub, "Hello");
      await stops(hub, "Stopped one");
      expect(shown()).toEqual(["Hello", "Stopped one", "Stopped"]);
      await sends("The next");
      await waitFor(() => expect(shown()).toEqual(["Hello", "Stopped one", "Stopped", "The next"]));
      answers(hub, "a2", "Here it is");
      await screen.findByText("Here it is");
      expect(shown()).toEqual(["Hello", "Stopped one", "Stopped", "The next", "Here it is"]);
      expect(within(screen.getByRole("log")).getByRole("button", { name: "Leave it" })).toBeDefined();
      hub.says.push(STOPS);
      press("Send again");
      await waitFor(() => expect(shown()).toEqual(["Hello", "The next", "Here it is", "Stopped one", "Stopped"]));
    });

    it("keeps its place among several, and when the app opens again", async () => {
      const hub = crew({ messages: [row("a1", "assistant", "Hello", NOW)] });
      await begin(hub, "Hello");
      await stops(hub, "One");
      await stops(hub, "Two");
      await sends("Three");
      await waitFor(() => expect(kept("outbox")).toHaveLength(2));
      await stops(hub, "Four");
      const all = ["Hello", "One", "Stopped", "Two", "Stopped", "Three", "Four", "Stopped"];
      expect(shown()).toEqual(all);
      cleanup();
      stop();
      vi.resetModules();
      await begin(hub, "Hello");
      await waitFor(() => expect(shown()).toEqual(all));
    });

    it.each([
      ["at the very time of the others", 0],
      ["by a clock an hour behind", -3_600_000],
      ["by a clock an hour ahead", 3_600_000],
    ])("goes by what was there and not by the time: %s", async (_, off) => {
      const at = (after: number) => new Date(Date.now() - off + after).toISOString();
      const same = at(0);
      const hub = crew({ messages: [row("a1", "assistant", "Hello", same), row("a2", "assistant", "Anyone?", same)] });
      await begin(hub, "Anyone?");
      await stops(hub, "Stopped one");
      answers(hub, "a3", "Still here", off === 0 ? same : at(1));
      await screen.findByText("Still here");
      expect(shown()).toEqual(["Hello", "Anyone?", "Stopped one", "Stopped", "Still here"]);
    });

    it("is above what the phone read of a longer conversation, until what it follows is read", async () => {
      const old = Array.from({ length: 60 }, (_, i) => row(`m${i}`, "assistant", `Said ${i}`, NOW));
      const hub = crew({ messages: old });
      native.saved.set("mac/outbox", JSON.stringify([{ id: "s1", agent: "desk", text: "Stopped one", at: NOW, state: "stopped", tried: true, after: "m3" }]));
      await begin(hub, "Said 59");
      expect(shown().slice(0, 3)).toEqual(["Stopped one", "Stopped", "Said 10"]);
      press("Earlier messages");
      await screen.findByText("Said 0");
      expect(shown().slice(2, 7)).toEqual(["Said 2", "Said 3", "Stopped one", "Stopped", "Said 4"]);
    });

    it("is where one that wasn’t sent is once that is read, which is below what is shown until then", async () => {
      const old = Array.from({ length: 60 }, (_, i) => row(`m${i}`, "assistant", `Said ${i}`, NOW));
      const hub = crew({ messages: old });
      native.saved.set("mac/outbox", JSON.stringify([{ id: "s1", agent: "desk", text: "Said to it", at: NOW, state: "refused", tried: false, after: "m3" }]));
      await begin(hub, "Said 59");
      expect(shown().slice(-3)).toEqual(["Said 59", "Said to it", "Not sent"]);
      press("Earlier messages");
      await screen.findByText("Said 0");
      expect(shown().slice(2, 7)).toEqual(["Said 2", "Said 3", "Said to it", "Not sent", "Said 4"]);
      expect(shown().at(-1)).toBe("Said 59");
    });

    it("stays after one written before it that the phone reads only later", async () => {
      const hub = crew({ messages: [row("a1", "assistant", "Hello", NOW)] });
      await begin(hub, "Hello");
      hub.fails.set("GET /api/desk/conversations/desk", { status: 503, body: { error: "Not now." } });
      await sends("First");
      await stops(hub, "Stopped one");
      hub.fails.clear();
      answers(hub, "a2", "Done");
      await screen.findByText("Done");
      expect(shown()).toEqual(["Hello", "First", "Stopped one", "Stopped", "Done"]);
    });

    it("follows what the phone shows, and no note it leaves out", async () => {
      const note = { ...row("n1", "assistant", "Working on it", NOW), mark: { note: true } };
      const hub = crew({ messages: [row("a1", "assistant", "Hello", NOW), note] });
      native.saved.set("mac/outbox", JSON.stringify([{ id: "s1", agent: "desk", text: "From before", at: NOW, state: "stopped", tried: true }]));
      await begin(hub, "Hello");
      await stops(hub, "Stopped one");
      expect(shown()).toEqual(["Hello", "From before", "Stopped", "Stopped one", "Stopped"]);
    });

    it.each([
      ["refused", "Not sent", false],
      ["unsure", "May already have been sent", true],
    ] as const)("is a place that one left %s in a spoken conversation has too, until another waits for it", async (state, stands, tried) => {
      const copy = { ...row("q2", "user", "Said after", NOW), client_id: "theirs:phone:1:s2" };
      const hub = crew({ messages: [row("a1", "assistant", "Hello", NOW), copy, row("a2", "assistant", "Done", NOW)] });
      const left = [
        { id: "s1", agent: "desk", text: "Said first", at: NOW, state, tried },
        { id: "s2", agent: "desk", text: "Said after", at: NOW, state: "kept", tried: true },
      ];
      native.saved.set("mac/outbox", JSON.stringify(left));
      await begin(hub, "Done");
      await waitFor(() => expect(shown()).toEqual(["Hello", "Said first", stands, "Said after", "Done"]));
      write("Typed");
      await screen.findByText("Waiting for the one above");
      expect(shown()).toEqual(["Hello", "Said after", "Done", "Said first", stands, "Typed", "Waiting for the one above"]);
      expect(sentTo()).toEqual([]);
    });

    it("is below what is shown while nobody can say what it follows", async () => {
      const read = { messages: [{ id: "a1", role: "assistant", content: "Hello", at: NOW, status: "complete", tools: [] }], before: null };
      native.saved.set("mac/chat", JSON.stringify({ agents: { desk: { name: "Desk", used: 1, read } } }));
      native.saved.set("mac/outbox", JSON.stringify([{ id: "s1", agent: "desk", text: "Stopped one", at: NOW, state: "stopped", tried: true }]));
      await openChat([computer("mac", { link: "offline" }), crew(), "sam"]);
      await screen.findByText("Hello");
      expect(shown()).toEqual(["Hello", "Stopped one", "Stopped"]);
    });

    it("isn’t counted as unsent once its computer removed the phone", async () => {
      const m = { agent: "desk", at: NOW, tried: true };
      native.saved.set("mac/outbox", JSON.stringify([{ ...m, id: "s1", text: "Stopped one", state: "stopped" }, { ...m, id: "s2", text: "Another", state: "refused", tried: false }]));
      await begin(crew(), "Stopped one");
      act(() => native.removedBy("mac"));
      expect(await screen.findByText(/^1 message you wrote was never sent/)).toBeDefined();
    });
  });

  it("leaves a form unsent when its computer stopped it", async () => {
    const hub = crew();
    hub.says.push({ status: 200, body: { kept: false, stopped: true } });
    await openChat([computer("mac"), hub, "sam"]);
    await screen.findByText("Say something to Desk");
    const { answerForm } = await import("./chat");
    expect(await act(() => answerForm("mac/desk", "My answers"))).toBe(false);
  });

  it("keeps apart agents of one name on two computers", async () => {
    const [one, two] = [crew(), crew({ dms: { juno: said1("j2", "From the other Juno") } })];
    await openChat([computer("one", { name: "One" }), one, "sam"], [computer("two", { name: "Two", link: "offline" }), two, "sam"]);
    await choose("Juno", "One");
    expect(await screen.findByText("From Juno")).toBeDefined();
    act(() => native.set("two", { link: "online" }));
    await choose("Juno", "Two");
    expect(await screen.findByText("From the other Juno")).toBeDefined();
    expect(shownHere("From Juno")).toBe(false);
    act(() => native.set("two", { link: "offline" }));
    write("For the other");
    await screen.findByText("Waiting to send");
    await choose("Juno", "One");
    expect(shownHere("For the other")).toBe(false);
    act(() => native.set("two", { link: "online" }));
    await waitFor(() => expect(sentTo()).toEqual([["two", "juno", "For the other"]]));
    expect(one.saidWith("sam", "juno")).toHaveLength(1);
  });

  it("shows what was said with one a phone can’t write to, and where to talk to it", async () => {
    await openChat([computer("mac"), crew(), "sam"]);
    await choose("Robin");
    expect(await screen.findByText("From Robin")).toBeDefined();
    expect(screen.getByText("Robin can’t take messages from a phone. Talk to it in Desk on Sam’s MacBook.")).toBeDefined();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("never gives a removed agent’s message to another, and says it’s gone", async () => {
    const hub = crew();
    await openChat([computer("mac"), hub, "sam"]);
    await choose("Juno");
    await screen.findByText("From Juno");
    act(() => native.set("mac", { link: "offline" }));
    write("Are you there?");
    await screen.findByText("Waiting to send");
    hub.people.sam = { ...hub.people.sam!, bosses: [boss()], agents: listed("Desk", "Robin"), dms: {} };
    act(() => native.set("mac", { link: "online" }));
    expect(await screen.findByText("Not sent: It isn’t there any more, or can’t take messages from a phone.")).toBeDefined();
    expect(await screen.findByText("Juno is no longer on Sam’s MacBook. Choose another agent to talk to.")).toBeDefined();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Juno");
    expect(shownHere("From Juno")).toBe(true);
    expect(sentTo()).toEqual([["mac", "juno", "Are you there?"]]);
    press(/^Choose an agent/);
    expect(await over().findByText("No longer there")).toBeDefined();
    press("Back");
    press("Don’t send");
    await waitFor(() => expect(kept("outbox")).toEqual([]));
  });

  it("still opens what it kept of a removed agent, once the person has gone on to another", async () => {
    const hub = crew();
    await openChat([computer("mac"), hub, "sam"]);
    await choose("Juno");
    await screen.findByText("From Juno");
    await choose("Desk");
    act(() => hub.change("sam", () => ({ bosses: [boss()], agents: listed("Desk", "Robin"), dms: {} })));
    press(/^Choose an agent/);
    expect(await over().findByText("No longer there")).toBeDefined();
    fireEvent.click(over().getByText("Juno"));
    expect(await screen.findByText("From Juno")).toBeDefined();
    expect(screen.queryByRole("textbox")).toBeNull();
    await waitFor(() => expect(native.asked.some((a) => a.path.includes("/conversations/juno"))).toBe(true));
    expect(screen.queryByText(/no agent named/)).toBeNull();
  });

  it("says nothing of its own when a removed agent’s earlier messages are asked for", async () => {
    const long = Array.from({ length: 60 }, (_, i) => said1(`j${i}`, `line ${i}`)[0]!);
    const hub = crew({ dms: { juno: long } });
    await openChat([computer("mac"), hub, "sam"]);
    await choose("Juno");
    await screen.findByText("line 59");
    hub.people.sam = { ...hub.people.sam!, bosses: [boss()], agents: listed("Desk"), dms: {} };
    press("Earlier messages");
    expect(await screen.findByText(/^Juno is no longer on/)).toBeDefined();
    expect(screen.queryByText(/no agent named/)).toBeNull();
  });

  it("says when a conversation, or some of the agents, aren’t read yet", async () => {
    const hub = crew();
    hub.fails.set("GET /api/agents", { status: 500, body: { error: "unavailable" } });
    let release = () => undefined as void;
    hub.holds.set("GET /api/desk/conversations/juno", new Promise((done) => (release = done)));
    await openChat([computer("mac"), hub, "sam"]);
    press(/^Choose an agent/);
    expect(await over().findByText("Some agents couldn’t be read. Desk keeps trying.")).toBeDefined();
    fireEvent.click(over().getByText("Juno"));
    expect(await screen.findByText("Getting the conversation…")).toBeDefined();
    act(() => native.set("mac", { link: "offline" }));
    expect(await screen.findByText("This phone hasn’t read this conversation yet")).toBeDefined();
    release();
  });

  it("goes on with one that was renamed, under its new name", async () => {
    const hub = crew();
    await openChat([computer("mac"), hub, "sam"]);
    await choose("Juno");
    act(() => native.set("mac", { link: "offline" }));
    write("Still you?");
    await screen.findByText("Waiting to send");
    hub.people.sam = { ...hub.people.sam!, bosses: [boss(), groupBoss({ name: "June" })], agents: listed("Desk").concat({ id: "juno", name: "June", default: false }) };
    act(() => native.set("mac", { link: "online" }));
    expect(await screen.findByRole("heading", { level: 1, name: "June" })).toBeDefined();
    await waitFor(() => expect(sentTo()).toEqual([["mac", "juno", "Still you?"]]));
  });

  it("takes nobody for removed when the agents couldn’t be read", async () => {
    native.saved.set("mac/chat", JSON.stringify({ agents: { robin: { name: "Robin", used: 1, read: { messages: [], before: null } } } }));
    const hub = crew();
    hub.fails.set("GET /api/agents", { status: 500, body: { error: "unavailable" } });
    await openChat([computer("mac"), hub, "sam"]);
    expect(await screen.findByRole("heading", { level: 1, name: "Robin" })).toBeDefined();
    await waitFor(() => expect(native.asked.some((a) => a.path === "/api/agents")).toBe(true));
    expect(screen.queryByText(/no longer/)).toBeNull();
  });

  it("writes to any agent its computer says takes a phone’s messages", async () => {
    const [desk, juno, robin] = listed("Desk", "Juno", "Robin");
    const hub = crew({ agents: [desk!, { ...juno!, takesPhoneMessages: false }, { ...robin!, takesPhoneMessages: true }] });
    await openChat([computer("mac"), hub, "sam"]);
    await choose("Robin");
    write("Hello");
    await waitFor(() => expect(sentTo()).toEqual([["mac", "robin", "Hello"]]));
    expect(screen.queryByRole("button", { name: /^Stop/ })).toBeNull();
    expect(screen.queryByText(/^Working/)).toBeNull();
    await choose("Juno");
    expect(await screen.findByText(/^Juno can’t take messages from a phone\./)).toBeDefined();
    await waitFor(() => expect(kept("desk").agents.map((a: { takesPhoneMessages?: boolean }) => a.takesPhoneMessages)).toEqual([undefined, false, true]), { timeout: 2_000 });
  });

  const robin = (takesPhoneMessages: boolean) => listed("Desk", "Robin").map((a) => (a.id === "robin" ? { ...a, takesPhoneMessages } : a));

  it("opens and closes the message box as soon as the computer says that changed", async () => {
    const hub = crew({ agents: robin(true) });
    await openChat([computer("mac"), hub, "sam"]);
    await choose("Robin");
    await screen.findByRole("textbox");
    act(() => hub.change("sam", () => ({ agents: robin(false) })));
    expect(await screen.findByText(/^Robin can’t take messages from a phone/)).toBeDefined();
    expect(screen.queryByRole("textbox")).toBeNull();
    act(() => hub.change("sam", () => ({ agents: robin(true) })));
    expect(await screen.findByRole("textbox")).toBeDefined();
  });

  it("closes the message box when a message is refused for not being to a boss", async () => {
    const hub = crew({ agents: robin(true) });
    await openChat([computer("mac"), hub, "sam"]);
    await choose("Robin");
    await screen.findByRole("textbox");
    hub.fails.set("POST /api/desk/dm/robin/say", { status: 403, body: { error: "Only bosses.", code: "phone_bosses_only" } });
    hub.people.sam = { ...hub.people.sam!, agents: robin(false) };
    write("Hello");
    expect(await screen.findByText("Not sent: Only bosses.")).toBeDefined();
    expect(await screen.findByText(/^Robin can’t take messages from a phone/)).toBeDefined();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("points to another agent’s message the person has to settle", async () => {
    const hub = crew();
    hub.says.push({ status: 403, body: { error: "No.", code: "phone_not_allowed" } });
    await openChat([computer("mac"), hub, "sam"]);
    await screen.findByText("Say something to Desk");
    write("/reset");
    await screen.findByText("Not sent: No.");
    const button = () => screen.getByRole("button", { name: /^Choose an agent/ });
    expect(button().getAttribute("aria-label")).toBe("Choose an agent");
    await choose("Juno");
    expect(button().getAttribute("aria-label")).toBe("Choose an agent. A message to another agent wasn’t sent, or may not have been");
    expect(button().dataset.marked).toBe("true");
    await choose("Desk");
    press("Don’t send");
    await choose("Juno");
    await waitFor(() => expect(button().dataset.marked).toBeUndefined());
  });

  it("doesn’t take a failed Needs you list for agents it couldn’t read", async () => {
    const hub = crew({ bosses: [boss({ state: "working" })] });
    hub.fails.set("GET /api/desk/needs-you", { status: 500, body: { error: "unavailable" } });
    await openChat([computer("mac"), hub, "sam"]);
    expect(await screen.findByRole("button", { name: "Stop Desk" })).toBeDefined();
    press(/^Choose an agent/);
    await over().findByText("Robin");
    await waitFor(() => expect(over().queryByText("Getting the rest…")).toBeNull());
    expect(over().queryByText(/couldn’t be read/)).toBeNull();
    hub.fails.set("GET /api/desk/floor", { status: 500, body: { error: "unavailable" } });
    const { refreshAgents } = await import("./live");
    await act(() => refreshAgents());
    expect(over().getByText("Some agents couldn’t be read. Desk keeps trying.")).toBeDefined();
  });

  it("goes on showing a sent message whose agent was removed before it was read back", async () => {
    native.saved.set("mac/outbox", JSON.stringify([{ id: "o1", agent: "juno", text: "Just sent", at: "", state: "kept", tried: true }]));
    native.saved.set("mac/chat", JSON.stringify({ agents: { juno: { name: "Juno", used: 1, read: null } } }));
    await openChat([computer("mac"), crew({ bosses: [boss()], agents: listed("Desk") }), "sam"]);
    expect(await screen.findByText(/^Juno is no longer on/)).toBeDefined();
    await waitFor(() => expect(native.asked.some((a) => a.path.includes("/conversations/juno"))).toBe(true));
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(shownHere("Just sent")).toBe(true);
    expect(screen.getByText("Sent")).toBeDefined();
    expect(kept("outbox")).toHaveLength(1);
  });

  it("lets go of a removed agent when the person says so, and of nothing else", async () => {
    const left = (id: string, agent: string) => ({ id, agent, text: `for ${agent}`, at: "", state: "refused", tried: true });
    native.saved.set("mac/outbox", JSON.stringify([left("o1", "juno"), left("o2", "desk")]));
    native.saved.set("mac/chat", JSON.stringify({ agents: { juno: { name: "Juno", used: 1, read: { messages: [], before: null } } } }));
    await openChat([computer("mac"), crew({ bosses: [boss()], agents: listed("Desk") }), "sam"]);
    fireEvent.click(await screen.findByRole("button", { name: "Remove from this phone" }));
    expect(screen.getByText(/1 message you wrote may not have been sent\./)).toBeDefined();
    press("Remove");
    expect(await screen.findByRole("heading", { level: 1, name: "Desk" })).toBeDefined();
    expect(shownHere("for desk")).toBe(true);
    await waitFor(() => expect(kept("outbox").map((m: { id: string }) => m.id)).toEqual(["o2"]));
    await waitFor(() => expect(Object.keys(kept("chat").agents)).not.toContain("juno"), { timeout: 2_000 });
    press(/^Choose an agent/);
    expect(rows()).toEqual(["Desk"]);
  });

  it("keeps the conversations used last, and every one a message waits in", async () => {
    const read = { messages: [], before: null };
    const many = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`a${i}`, { name: `A${i}`, used: i + 1, read }]));
    native.saved.set("mac/chat", JSON.stringify({ agents: many }));
    native.saved.set("mac/outbox", JSON.stringify([{ id: "o1", agent: "a0", text: "Still here", at: "", state: "waiting", tried: false }]));
    await openChat([computer("mac", { link: "offline" }), crew(), "sam"]);
    await screen.findByRole("heading", { level: 1, name: "A24" });
    const { choose: chooseKey } = await import("./chat");
    act(() => chooseKey("mac/a23"));
    await waitFor(() => expect(Object.keys(kept("chat").agents)).toHaveLength(21), { timeout: 2_000 });
    expect(Object.keys(kept("chat").agents)).toEqual(expect.arrayContaining(["a0", "a5", "a23", "a24"]));
    expect(kept("outbox")).toHaveLength(1);
  });

  it("writes nothing when a conversation is read again as it was", async () => {
    await openChat([computer("mac"), crew(), "sam"]);
    await choose("Juno");
    await screen.findByText("From Juno");
    await waitFor(() => expect(kept("chat").agents.juno.read).not.toBeNull(), { timeout: 2_000 });
    const writes = vi.spyOn(native.saved, "set");
    const { readChat } = await import("./chat");
    await act(() => readChat("mac/juno"));
    await new Promise((r) => setTimeout(r, 1_200));
    expect(writes.mock.calls.filter(([name]) => name === "mac/chat")).toEqual([]);
  });

  it("takes nobody for gone while only what waits is left from before pairing again", async () => {
    native.saved.set("mac/outbox", JSON.stringify([{ id: "o1", agent: "juno", text: "Later", at: "", state: "unsure", tried: true }]));
    await openChat([computer("mac", { link: "offline" }), crew(), "sam"]);
    expect(await screen.findByText("To an agent · May already have been sent")).toBeDefined();
  });

  it("says who each waiting message is for while nobody is chosen", async () => {
    native.saved.set("mac/outbox", JSON.stringify([{ id: "o1", agent: "juno", text: "Later", at: "", state: "refused", tried: true }]));
    await openChat([computer("mac"), crew({ bosses: [groupBoss()] }), "sam"]);
    expect(await screen.findByText("To Juno · Not sent")).toBeDefined();
    expect(screen.getAllByRole("button", { name: /^Choose an agent/ })).toHaveLength(1);
  });

  it("says why it has nobody to show", async () => {
    await openChat([computer("one", { name: "One" }), hubOf({ bosses: [], agents: [] }), "sam"], [computer("two", { name: "Two", link: "asleep" }), crew(), "sam"]);
    press(/^Choose an agent/);
    expect(await over().findByText("No agents yet")).toBeDefined();
    expect(over().getByText("This phone hasn’t read Two’s agents yet")).toBeDefined();
  });
});

describe("what an earlier version kept", () => {
  const message = (id: string, content: string, author?: string) => ({ id, role: "assistant", content, at: "2026-12-24T10:00:00Z", status: "complete", tools: [], ...(author ? { author: { kind: "agent", id: author, name: author } } : {}) });
  const keep = (chat: unknown, desk: unknown, outbox: unknown[] = []) => {
    native.saved.set("mac/chat", JSON.stringify(chat));
    native.saved.set("mac/desk", JSON.stringify(desk));
    native.saved.set("mac/outbox", JSON.stringify(outbox));
  };
  const juno = boss({ agent: "juno", name: "Juno", scope: { kind: "group", group: "g" } });

  it("is shown as the conversation it was, while the computer is asleep", async () => {
    keep({ messages: [message("a", "From before")], before: null }, { floor: { bosses: [juno] }, own: "juno" });
    await open([computer("mac", { link: "asleep" }), hubOf({}), "sam"]);
    tab(/Chat/);
    expect(await screen.findByText("From before")).toBeDefined();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Juno");
  });

  it("stays with the agent who said it when another has become the boss since", async () => {
    keep({ messages: [message("a", "From before", "juno")], before: null }, { floor: { bosses: [boss(), juno] } });
    await open([computer("mac", { link: "asleep" }), hubOf({}), "sam"]);
    tab(/Chat/);
    expect(await screen.findByText("This phone hasn’t read this conversation yet")).toBeDefined();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Desk");
    expect(screen.queryByText("From before")).toBeNull();
    press(/^Choose an agent/);
    fireEvent.click(over().getByText("Juno"));
    expect(await screen.findByText("From before")).toBeDefined();
  });

  it("is sent once, under the same id and to the same agent, whoever is the boss now", async () => {
    keep({ messages: [], before: null }, { floor: { bosses: [juno] }, own: "juno" }, [
      { id: "o1", agent: "juno", text: "Sent before", at: "", state: "sending", tried: true },
      { id: "o2", agent: "juno", text: "Not yet", at: "", state: "waiting", tried: false },
    ]);
    const kept1 = { id: "row", from: "user", text: "Sent before", at: "2026-12-24T10:00:00Z", client_id: "theirs:phone:0:o1" };
    const hub = hubOf({ bosses: [boss(), juno], dms: { juno: [kept1] } });
    await open([computer("mac"), hub, "sam"]);
    await waitFor(() => expect(hub.saidWith("sam", "juno").map((m) => m.text)).toEqual(["Sent before", "Not yet"]));
    expect(said()).toEqual([{ id: "o2", text: "Not yet" }]);
    expect(saysSent(hub)).toEqual([]);
  });
});

describe("reading what the boss said", () => {
  const toldRead = () => native.asked.filter((a) => a.method === "PUT").length;

  it("is told to the computer only when it’s in view", async () => {
    const hub = hubOf({ messages: [{ id: "m1", from: "assistant", text: "One", at: "2026-12-24T10:00:00Z" }] });
    await open([computer("mac"), hub, "sam"]);
    tab(/Chat/);
    await screen.findByText("One");
    await waitFor(() => expect(toldRead()).toBe(1));
    const { push } = await import("./nav");
    act(() => push({ page: "settings" }));
    act(() => hub.change("sam", ({ messages }) => ({ messages: [...messages, { id: "m2", from: "assistant", text: "Two", at: "2026-12-24T10:01:00Z" }] })));
    await screen.findByText("Two");
    expect(toldRead()).toBe(1);
    press("Back");
    await waitFor(() => expect(toldRead()).toBe(2));
  });
});

describe("moving about", () => {
  it("takes VoiceOver to the page that opened, and back", async () => {
    await open([computer("mac"), hubOf({ sessions: [session("ours")] }), "sam"]);
    fireEvent.click(await screen.findByText("ours"));
    await waitFor(() => expect(document.activeElement).toBe(over().getByRole("heading", { level: 1 })));
    press("Back");
    await waitFor(() => expect(document.activeElement?.textContent).toBe("Sessions"));
  });

  it("keeps what the person has begun to write", async () => {
    await open([computer("mac"), hubOf({}), "sam"]);
    tab(/Chat/);
    fireEvent.change(await screen.findByRole("textbox"), { target: { value: "Half a thou" } });
    tab(/Sessions/);
    tab(/Chat/);
    expect(screen.getByRole<HTMLTextAreaElement>("textbox").value).toBe("Half a thou");
  });
});

describe("a phone that keeps the app from its keys", () => {
  it("says so, and opens once it doesn’t", async () => {
    native.locked = true;
    delete document.documentElement.dataset.theme;
    await open([computer("mac"), new SharedHub({ sam: sam() }), "sam"]);
    expect(await screen.findByText("Desk can’t open yet")).toBeDefined();
    expect(document.documentElement.dataset.theme).toBeDefined();
    press("Try again");
    expect(await screen.findByText("search-speed")).toBeDefined();
  });
});

describe("a message sent before its computer was paired again", () => {
  it("goes again only when the person says so", async () => {
    const text = "Tidy up";
    native.saved.set("mac/outbox", JSON.stringify([{ id: "m1", agent: "desk", text, at: "2026-12-01T10:00:00Z", state: "unsure", tried: true }]));
    await open([computer("mac"), new SharedHub({ sam: sam() }), "sam"]);
    tab(/Chat/);
    expect(await screen.findByText("May already have been sent")).toBeDefined();
    const sent = () => native.asked.filter((a) => a.path.endsWith("/say"));
    expect(sent()).toEqual([]);
    press("Send again");
    await waitFor(() => expect(sent().map((a) => a.body)).toEqual([{ id: "m1", text }]));
  });
});

describe("a computer that removes this phone", () => {
  it("leaves nothing of it here, and says what was never sent", async () => {
    const hub = new SharedHub({ sam: sam() });
    await open([computer("mac"), hub, "sam"]);
    await screen.findByText("search-speed");
    act(() => native.set("mac", { link: "offline" }));
    tab(/Chat/);
    await screen.findByText(/^You’re offline/);
    write("one");
    write("two");
    await waitFor(() => expect(JSON.parse(native.saved.get("mac/outbox") ?? "[]")).toHaveLength(2));
    act(() => native.removedBy("mac"));
    expect(await screen.findByText("This phone was disconnected")).toBeDefined();
    expect(screen.getByText("2 messages you wrote were never sent. What you wrote here is deleted too.")).toBeDefined();
    const [{ useLive }, { useChats }] = await Promise.all([import("./live"), import("./chat")]);
    expect(useLive.getState().desks).toEqual({});
    expect(useChats.getState().chats).toEqual({});
    await new Promise((r) => setTimeout(r, 1_100));
    expect([...native.saved.keys()]).toEqual([]);
    press("Done");
    expect(await screen.findByText("Pick up where you left off")).toBeDefined();
  });

  it("closes its own pages and no others", async () => {
    const two = new SharedHub({ sam: sam() });
    await open([computer("one", { name: "One" }), hubOf({ sessions: [session("ours")] }), "sam"], [computer("two", { name: "Two" }), two, "sam"]);
    fireEvent.click(await screen.findByText("search-speed"));
    expect(document.querySelector(".over")).not.toBeNull();
    act(() => native.removedBy("two"));
    await screen.findByText("This phone was disconnected");
    press("Done");
    expect(await screen.findByText("ours")).toBeDefined();
    expect(document.querySelector(".over")).toBeNull();
    expect(document.querySelector<HTMLElement>(".tabbed")!.inert).toBeFalsy();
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
    expect(await screen.findByText("Wants to send an email: Priya’s price list")).toBeDefined();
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

describe("how Desk looks on the computer", () => {
  const plain = (background: string) => ({ background, signal: "#C6F24E", overrides: {} });
  const ground = () => document.documentElement.style.getPropertyValue("--bg");

  it("is how the phone looks, as it changes, until the person chooses otherwise", async () => {
    const hub = hubOf({});
    hub.look({ chosen: plain("#102030"), night: plain("#111111"), day: plain("#EEEEEE") });
    await open([computer("mac"), hub, "sam"]);
    await waitFor(() => expect(ground()).toBe("#102030"));
    act(() => hub.look({ chosen: plain("#203040"), night: plain("#111111"), day: plain("#EEEEEE") }));
    await waitFor(() => expect(ground()).toBe("#203040"));
    press("Settings");
    expect(screen.getByRole("button", { name: "As Desk" }).getAttribute("aria-pressed")).toBe("true");
    press("Day");
    expect(ground()).toBe("#FBFAF7");
    press("As Desk");
    expect(ground()).toBe("#203040");
    expect(localStorage.getItem("theme")).toBe("desk");
  });

  it("is painted from the first, never another before it", async () => {
    const painted: string[] = [];
    const paint = vi.spyOn(document.documentElement.style, "setProperty").mockImplementation((name, value) => {
      if (name === "--bg") painted.push(value!);
    });
    native.saved.set("mac/desk", JSON.stringify({ appearance: { chosen: plain("#102030"), night: plain("#111111"), day: plain("#EEEEEE") } }));
    await open([computer("mac", { link: "asleep" }), hubOf({}), "sam"]);
    await screen.findByRole("navigation", { name: "Main" });
    paint.mockRestore();
    expect(new Set(painted)).toEqual(new Set(["#102030"]));
  });

  it("is that of the computer paired first", async () => {
    const [first, second] = [hubOf({}), hubOf({})];
    second.look({ chosen: plain("#203040"), night: plain("#111111"), day: plain("#EEEEEE") });
    await open([computer("mac"), first, "sam"], [computer("air"), second, "sam"]);
    await waitFor(() => expect(ground()).toBe("#203040"));
    act(() => first.look({ chosen: plain("#102030"), night: plain("#111111"), day: plain("#EEEEEE") }));
    await waitFor(() => expect(ground()).toBe("#102030"));
  });

  it("isn’t offered until a computer says how that is", async () => {
    await open([computer("mac"), hubOf({}), "sam"]);
    press("Settings");
    expect(screen.queryByRole("button", { name: "As Desk" })).toBeNull();
    expect(screen.getByRole("button", { name: "As the iPhone" }).getAttribute("aria-pressed")).toBe("true");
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
    await waitFor(() => expect(native.style).toBe("light"));
    press("As the iPhone");
    await waitFor(() => expect(native.style).toBe("system"));
  });
});

describe("Desk’s voice", () => {
  const openVoice = async (said: Speech): Promise<void> => {
    native.speech = said;
    const [{ listenToModels }, { push }] = await Promise.all([import("./speech"), import("./nav")]);
    await open([computer("mac"), hubOf({}), "sam"]);
    await listenToModels();
    await act(async () => push({ page: "voice" }));
    await screen.findByRole("heading", { name: "Voice" });
  };
  const now = (...change: Parameters<StubNative["setSpeech"]>) => act(async () => native.setSpeech(...change));
  const missing = speech(0, { type: "missing" });

  it("is in Settings, and so are the licences", async () => {
    await open([computer("mac"), hubOf({}), "sam"]);
    press("Settings");
    await screen.findByRole("heading", { name: "This app" });
    expect(over().getByRole("button", { name: /^Voice/ })).toBeDefined();
    press("Licences");
    expect(await screen.findByRole("heading", { name: "The speech library in Desk" })).toBeDefined();
    fireEvent.click(over().getByRole("link", { name: "https://github.com/k2-fsa/sherpa-onnx" }));
    fireEvent.click(await screen.findByRole("button", { name: "Open in the browser" }));
    await waitFor(() => expect(native.opened).toEqual(["https://github.com/k2-fsa/sherpa-onnx"]));
    fireEvent.click(over().getByRole("button", { name: /^The speech models/ }));
    expect(await screen.findByRole("heading", { name: "Kokoro-82M" })).toBeDefined();
    expect(over().getByText(/Apache License\s+Version 2\.0, January 2004/)).toBeDefined();
  });

  it("has licences that say they’re being opened, whose they are, and when they can’t be", async () => {
    let answer = (_: Response): void => undefined;
    vi.stubGlobal("fetch", () => new Promise<Response>((resolve) => (answer = resolve)));
    await open([computer("mac"), hubOf({}), "sam"]);
    press("Settings");
    await screen.findByRole("heading", { name: "This app" });
    press("Licences");
    fireEvent.click(await screen.findByRole("button", { name: /^The pages’ libraries/ }));
    expect(await screen.findByText("Opening the licences…")).toBeDefined();
    await act(async () => answer(Response.json([{ of: ["one 1.0.0", "two 2.0.0", "three 3.0.0"], licence: "MIT", note: "No copyright line published; author: Sam", text: "Permission is granted" }])));
    expect(over().getByRole("heading", { name: "one 1.0.0 and 2 more" })).toBeDefined();
    expect(over().getByText("one 1.0.0, two 2.0.0, three 3.0.0")).toBeDefined();
    expect(over().getByText("No copyright line published; author: Sam")).toBeDefined();
    expect(over().queryByText("Opening the licences…")).toBeNull();

    vi.stubGlobal("fetch", async () => new Response("", { status: 404 }));
    press("Back");
    fireEvent.click(await screen.findByRole("button", { name: /^The pages’ libraries/ }));
    expect((await screen.findByRole("alert")).textContent).toBe("Desk couldn’t open these licences. Go back and try again.");
    vi.unstubAllGlobals();
  });

  it("is fetched only once the person has seen its size and asked for it", async () => {
    await openVoice(missing);
    expect(await screen.findByRole("heading", { name: /^Desk needs to fetch its voice first: 257\sMB$/ })).toBeDefined();
    for (const size of ["0.6 MB", "108 MB", "149 MB"]) expect(over().getByText(size)).toBeDefined();
    expect(native.fetched).toEqual([]);
    press("Fetch it");
    expect(await screen.findByRole("heading", { name: "Fetching Desk’s voice" })).toBeDefined();
    expect(native.fetched).toEqual([["talk", "free"]]);
    expect(document.activeElement?.textContent).toBe("Fetching Desk’s voice");
    expect(over().getByText(/^If you cancel, a part that isn’t all here yet is removed/)).toBeDefined();
    await now({}, { here: 104_900_000 });
    expect(await screen.findByText("104 of 257 MB")).toBeDefined();
    expect(screen.getByRole<HTMLProgressElement>("progressbar").value).toBe(104_900_000);
    press("Cancel");
    expect(await screen.findByRole("button", { name: "Fetch it" })).toBeDefined();
  });

  it("uses mobile data only when the person says so, before and midway", async () => {
    await openVoice({ ...missing, network: "mobile" });
    expect(await screen.findByText("You’re on mobile data.")).toBeDefined();
    press("Fetch it once I’m on Wi-Fi");
    expect(await screen.findByRole("heading", { name: "Paused until you’re on Wi-Fi" })).toBeDefined();
    press("Use mobile data");
    expect(await screen.findByRole("heading", { name: "Fetching Desk’s voice" })).toBeDefined();
    expect(native.fetched).toEqual([
      ["talk", "free"],
      ["talk", "mobile"],
    ]);
  });

  it("uses a hotspot when the person says so, and not mobile data after it", async () => {
    await openVoice({ ...missing, network: "limited" });
    press("Fetch it over this one");
    expect(await screen.findByRole("heading", { name: "Fetching Desk’s voice" })).toBeDefined();
    expect(native.fetched).toEqual([["talk", "limited"]]);
    await now({ network: "none" }, { step: { type: "waiting", why: "offline" } });
    expect(await screen.findByText("It goes on by itself once you’re on Wi-Fi.")).toBeDefined();
    await now({ network: "mobile" }, { step: { type: "waiting", why: "costly" } });
    fireEvent.click(await screen.findByRole("button", { name: "Use mobile data" }));
    await waitFor(() => expect(native.fetched.at(-1)).toEqual(["talk", "mobile"]));
    await now({ network: "none" }, { step: { type: "waiting", why: "offline" } });
    expect(await screen.findByText("It goes on by itself once you’re back online.")).toBeDefined();
  });

  it("shows how long the last answers took, and that no words are kept", async () => {
    native.times = [2_100, 2_300, 9_000].map((firstSound) => ({ on: "2026-01-05", words: 700, decided: 600, judged: null, sent: 710, kept: 900, firstWords: 1_500, firstSentence: 1_800, firstSound, isInterrupted: false }));
    await openVoice(speech(3, { type: "ready" }));
    expect(await over().findByRole("heading", { name: /Usually 2.3/ })).toBeDefined();
    expect(over().getByText("The last 3")).toBeDefined();
    expect(over().getByText("Only times are kept, never what was said.")).toBeDefined();
  });

  it("speaks of each new step that came by itself, and leaves the person where they are", async () => {
    await openVoice(speech(1, { type: "fetching" }));
    const cancel = over().getByRole("button", { name: "Cancel" });
    cancel.focus();
    const spoken = () => over().getByRole("status").textContent;
    expect(spoken()).toBe("");
    for (const [step, heading] of [
      [{ type: "waiting", why: "lost" }, "Paused: the connection was lost"],
      [{ type: "fetching" }, "Fetching Desk’s voice"],
      [{ type: "waiting", why: "offline" }, "Paused: you’re offline"],
    ] as const) {
      await now({}, { step });
      await waitFor(() => expect(spoken()).toBe(heading));
      expect(document.activeElement).toBe(cancel);
    }
    await now({}, { step: { type: "ready" } });
    await waitFor(() => expect(spoken()).toBe("Desk’s voice is on this phone"));
  });

  it("goes to the step that the person’s own tap brought", async () => {
    await openVoice(speech(1, { type: "waiting", why: "lost" }));
    press("Try now");
    await waitFor(() => expect(document.activeElement?.textContent).toBe("Fetching Desk’s voice"));
    expect(over().getByRole("status").textContent).toBe("");
    await now({}, { step: { type: "waiting", why: "lost" } });
    await waitFor(() => expect(over().getByRole("status").textContent).toBe("Paused: the connection was lost"));
  });

  it("is tried again over what the person chose, and no more", async () => {
    await openVoice(speech(1, { type: "stopped", why: { type: "full", more: 182_400_000 } }, { network: "mobile" }));
    expect(await screen.findByText(/^Free 183 MB more/)).toBeDefined();
    press("Try again");
    await waitFor(() => expect(native.fetched).toEqual([["talk", "free"]]));
    await now({ network: "free" }, { step: { type: "waiting", why: "lost" }, over: "mobile" });
    fireEvent.click(await screen.findByRole("button", { name: "Try now" }));
    await waitFor(() => expect(native.fetched.at(-1)).toEqual(["talk", "mobile"]));
  });

  it("is removed when asked, and not from under a conversation", async () => {
    await openVoice(speech(3, { type: "ready" }, { inUse: true }));
    expect(await screen.findByText("It takes up 286 MB on this phone.")).toBeDefined();
    expect(over().getByRole<HTMLButtonElement>("button", { name: "Remove it" }).disabled).toBe(true);
    expect(over().getByText(/^A conversation is using it/)).toBeDefined();
    const canBeRemoved = (can: boolean, within = over()) =>
      waitFor(() => expect(within.getByRole<HTMLButtonElement>("button", { name: "Remove it" }).disabled).toBe(!can));
    await now({ inUse: false });
    await canBeRemoved(true);
    press("Remove it");
    const sheet = within(await screen.findByRole("dialog"));
    await now({ inUse: true });
    await canBeRemoved(false, sheet);
    await now({ inUse: false });
    await canBeRemoved(true, sheet);
    native.keepsModels = true;
    fireEvent.click(sheet.getByRole("button", { name: "Remove it" }));
    expect(await sheet.findByText("Desk couldn’t remove all of it. Try again.")).toBeDefined();
    native.keepsModels = false;
    fireEvent.click(sheet.getByRole("button", { name: "Remove it" }));
    expect(await screen.findByRole("heading", { name: /^Desk needs to fetch its voice first: 257\sMB$/ })).toBeDefined();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
