import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HubError } from "../hub/client";
import type { OfferState, OpenOffer, Phone, PhoneRelay, PhonesApi, RelayChoice } from "../hub/phones";
import { UNREAD_MS } from "../phones/AllowPhone";
import { ANSWER_MS, CODE_MS, LOOK_MS } from "../phones/pairing";
import { Dialog } from "../ui/Dialog";
import { Phones, WATCH_MS } from "./Phones";

vi.mock("@tauri-apps/plugin-notification", () => ({}));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: vi.fn(async () => "0.2.0") }));

const SECRET = "the-one-time-secret";
const phone = (p: Partial<Phone> = {}): Phone => ({ id: "p1", name: "Sam’s iPhone", mayRun: true, pairedAt: "2026-12-12T09:00:00Z", lastSeenAt: null, ...p });

/** The relay on a hub that keeps the person's choice of it. */
const KEEPS = { relay: "https://relay.example", default: "https://relay.example", choice: "default", connected: false, problem: null, phonesAffected: 0 } as const;

/** A hub's phones, as a test has them. */
class FakePhones implements PhonesApi {
  phones: Phone[] = [];
  all = true;
  link: PhoneRelay | HubError = { relay: "https://relay.example", connected: false, problem: null };
  states: Record<string, OfferState | HubError> = {};
  refuse: Partial<Record<"offer" | "allow" | "change" | "remove" | "decline" | "list" | "relay", HubError>> = {};
  /** Holds the next code back until it is called. */
  hold: Promise<void> | null = null;
  named: { computer?: string | null } = {};
  asked: string[] = [];
  #offers = 0;

  #does(what: keyof FakePhones["refuse"], said: string) {
    this.asked.push(said);
    const no = this.refuse[what];
    if (no) throw no;
  }
  list = async () => {
    if (this.refuse.list) throw this.refuse.list;
    return { mayRun: this.all, phones: this.phones };
  };
  relay = async () => {
    if (this.link instanceof HubError) throw this.link;
    return this.link;
  };
  setRelay = async (to: RelayChoice) => {
    this.#does("relay", `relay ${JSON.stringify(to)}`);
    this.link = { ...KEEPS, ...this.link, choice: to.choice, relay: to.choice === "own" ? to.relay : to.choice === "off" ? null : KEEPS.default };
    return this.link;
  };
  change = async (id: string, change: { name?: string; mayRun?: boolean }) => {
    this.#does("change", `change ${id} ${JSON.stringify(change)}`);
    this.phones = this.phones.map((p) => (p.id === id ? { ...p, ...change } : p));
    return this.phones.find((p) => p.id === id)!;
  };
  remove = async (id: string) => {
    this.#does("remove", `remove ${id}`);
    this.phones = this.phones.filter((p) => p.id !== id);
  };
  allMayRun = async (on: boolean) => {
    this.#does("change", `all ${on}`);
    this.all = on;
  };
  offer = async (startAgain: boolean) => {
    if (startAgain) this.phones = [];
    this.#does("offer", `offer${startAgain ? " again" : ""}`);
    const id = `o${++this.#offers}`;
    this.states[id] ??= { state: "ready" };
    await this.hold;
    return { id, secondsLeft: CODE_MS / 1000, code: { ...this.named, offer: id, secret: SECRET } };
  };
  open: OpenOffer[] = [];
  openOffers = async () => ({ offers: this.open });
  offerState = async (id: string) => {
    const state = this.states[id]!;
    if (state instanceof HubError) throw state;
    return state;
  };
  allow = async (id: string, mayRun: boolean) => this.#does("allow", `allow ${id} ${mayRun}`);
  decline = async (id: string) => this.#does("decline", `decline ${id}`);
}

let api: FakePhones;
beforeEach(() => {
  vi.useFakeTimers();
  api = new FakePhones();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const press = async (name: string | RegExp) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await pass(0);
};
const show = async () => {
  const shown = render(<Phones api={api} />, { wrapper: StrictMode });
  await pass(0);
  return shown;
};
const text = () => document.body.textContent ?? "";
const code = () => screen.queryByRole("img", { name: "Code to scan with your phone" });
const WAITING: OfferState = { state: "waiting", name: "Sam’s iPhone", words: "amber kite river" };
const comes = async () => {
  await show();
  await press("Connect a phone");
  api.states.o1 = WAITING;
  await pass(LOOK_MS);
  await pass(UNREAD_MS);
};

it("connects a phone: the code when asked, the words, the yes, and the phone in the list", async () => {
  await show();
  expect(api.asked).toEqual([]);
  expect(code()).toBeNull();
  await press("Connect a phone");
  expect(code()).toBeTruthy();
  expect(text()).toContain("2:00");

  api.states.o1 = WAITING;
  await pass(LOOK_MS);
  expect(code()).toBeNull();
  const dialog = screen.getByRole("dialog", { name: "Allow Sam’s iPhone?" });
  expect(within(dialog).getAllByRole("listitem").map((w) => w.textContent)).toEqual(["amber", "kite", "river"]);
  expect(within(dialog).getByRole("switch", { name: "Start work and type in terminals" }).getAttribute("aria-checked")).toBe("true");
  // Enter, as it comes up, allows no one.
  expect(document.activeElement).toBe(dialog);
  const described = dialog.getAttribute("aria-describedby")!.split(" ").map((id) => document.getElementById(id)?.textContent);
  expect(described).toEqual(["Does the phone show the same three words?", "amberkiteriver"]);

  await pass(UNREAD_MS);
  await press("They match, allow it");
  expect(api.asked).toEqual(["offer", "allow o1 true"]);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(text()).toContain("Connecting Sam’s iPhone…");

  api.states.o1 = { state: "paired", phone: "p1" };
  api.phones = [phone()];
  await pass(LOOK_MS);
  expect(text()).toContain("Sam’s iPhone is connected.");
  expect(within(screen.getByRole("list", { name: "Connected phones" })).getByText("Sam’s iPhone")).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByRole("region", { name: "Connect a phone" }));
});

it("allows a phone without starting work when the person turns that off", async () => {
  await comes();
  fireEvent.click(screen.getByRole("switch", { name: "Start work and type in terminals" }));
  expect(text()).toContain("an agent may act on what it’s sent");
  await press("They match, allow it");
  expect(api.asked).toContain("allow o1 false");
});

it("turns a phone down with the button and with Escape", async () => {
  await comes();
  await press("Don’t allow");
  expect(api.asked).toEqual(["offer", "decline o1"]);
  expect(text()).toContain("You didn’t allow that phone");
  await press("New code");
  api.states.o2 = WAITING;
  await pass(LOOK_MS);
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  await pass(0);
  expect(api.asked.at(-1)).toBe("decline o2");
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("says a phone turned down is connected when an earlier yes had reached the hub", async () => {
  await comes();
  api.refuse.allow = new HubError(503, "lost on the way", "unavailable");
  await press("They match, allow it");
  expect(screen.getByRole("dialog").textContent).toContain("Try again in a moment");
  api.refuse.decline = new HubError(409, "no", "not_waiting");
  api.states.o1 = { state: "paired", phone: "p1" };
  await press("Don’t allow");
  expect(text()).toContain("was connected before Desk could turn it down");
  expect(text()).not.toContain("You didn’t allow that phone");
  api.phones = [phone()];
  await pass(WATCH_MS);
  await press("Remove this phone…");
  await act(async () => fireEvent.click(within(screen.getByRole("dialog", { name: "Remove Sam’s iPhone?" })).getByRole("button", { name: "Remove" })));
  await pass(0);
  expect(api.asked.at(-1)).toBe("remove p1");
  expect(text()).not.toContain("was connected before");
  expect(screen.getByRole("button", { name: "Connect a phone" })).toBeTruthy();
});

it("says a phone is turned down only once the hub has, and asks until it does", async () => {
  await comes();
  const away = new HubError(502, "away");
  api.refuse.allow = away;
  await press("They match, allow it");
  api.refuse.decline = away;
  api.states.o1 = away;
  await press("Don’t allow");
  expect(text()).toContain("Turning Sam’s iPhone down… Desk isn’t answering just now");
  expect(text()).not.toContain("You didn’t allow");
  api.states.o1 = { state: "allowed", name: "Sam’s iPhone" };
  await pass(LOOK_MS);
  expect(text()).toContain("Turning Sam’s iPhone down…");
  api.refuse = {};
  await pass(LOOK_MS);
  expect(api.asked.slice(2)).toEqual(["decline o1", "decline o1", "decline o1"]);
  expect(text()).toContain("You didn’t allow that phone");
});

it("turns down a phone whose name changes while it is asked about", async () => {
  await comes();
  api.states.o1 = { ...WAITING, name: "Pixel" } as OfferState;
  await pass(LOOK_MS);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(api.asked).toEqual(["offer", "decline o1"]);
  expect(text()).toContain("name or words changed");
});

it("allows no phone by a click made before the question could be read", async () => {
  await show();
  await press("Connect a phone");
  api.states.o1 = WAITING;
  await pass(LOOK_MS);
  await press("They match, allow it");
  expect(api.asked).toEqual(["offer"]);
  const allow = screen.getByRole("button", { name: "They match, allow it" });
  expect([allow.getAttribute("aria-disabled"), allow.hasAttribute("disabled")]).toEqual(["true", false]);
  await pass(UNREAD_MS);
  await press("They match, allow it");
  expect(api.asked).toEqual(["offer", "allow o1 true"]);
});

it("holds the question while another dialog is open, says so, and keeps what was chosen", async () => {
  api.phones = [phone({ id: "p2", name: "Pixel" })];
  await show();
  await press("Connect a phone");
  await press("Remove Pixel");
  api.states.o1 = WAITING;
  await pass(LOOK_MS);
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  expect(screen.getByRole("dialog", { name: "Remove Pixel?" })).toBeTruthy();
  expect(text()).toContain("Sam’s iPhone wants to connect.");
  await press("Cancel");
  expect(screen.getByRole("dialog", { name: "Allow Sam’s iPhone?" })).toBeTruthy();
  expect(text()).not.toContain("wants to connect.");

  fireEvent.click(screen.getByRole("switch", { name: "Start work and type in terminals" }));
  const over = render(
    <Dialog onClose={() => {}} title={(id) => <h1 id={id}>Ask Desk</h1>}>
      <input aria-label="Ask" data-autofocus />
    </Dialog>,
  );
  await pass(0);
  expect(screen.queryByRole("dialog", { name: "Allow Sam’s iPhone?" })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Ask" }));
  over.unmount();
  await pass(0);
  expect(screen.getByRole("switch", { name: "Start work and type in terminals" }).getAttribute("aria-checked")).toBe("false");
});

it("lets a phone be removed while another waits for room, and then allowed", async () => {
  api.phones = [phone({ id: "p2", name: "Pixel" })];
  await comes();
  api.refuse.allow = new HubError(409, "x", "too_many_phones");
  await press("They match, allow it");
  await press("Choose one to remove");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(text()).toContain("Sam’s iPhone is still waiting.");
  await press("Remove Pixel");
  await act(async () => fireEvent.click(within(screen.getByRole("dialog", { name: "Remove Pixel?" })).getByRole("button", { name: "Remove" })));
  await pass(0);
  api.refuse = {};
  await press("Allow Sam’s iPhone…");
  await pass(UNREAD_MS);
  await press("They match, allow it");
  expect(api.asked).toEqual(["offer", "allow o1 true", "remove p2", "allow o1 true"]);
  expect(text()).toContain("Connecting Sam’s iPhone…");
});

it("turns down a phone there was no room for when the person goes", async () => {
  await comes();
  api.refuse.allow = new HubError(409, "x", "computer_full");
  await press("They match, allow it");
  expect(within(screen.getByRole("dialog")).getByRole("alert").textContent).toContain("its place is free once that phone has been online and told");
  expect(screen.queryByRole("button", { name: "Choose one to remove" })).toBeNull();
  cleanup();
  expect(api.asked.at(-1)).toBe("decline o1");
});

it("asks again after a reload about a phone that waits, and ends a code it can't show", async () => {
  api.open = [{ id: "o9", state: "ready" }, { ...WAITING, id: "o8" }];
  api.states = { o8: WAITING };
  await show();
  expect(api.asked).toEqual(["decline o9"]);
  expect(screen.getByRole("dialog", { name: "Allow Sam’s iPhone?" })).toBeTruthy();
  await pass(UNREAD_MS);
  await press("They match, allow it");
  expect(api.asked.at(-1)).toBe("allow o8 true");
});

it("reads what was open until the hub answers, and no more once it has or a new code is made", async () => {
  const read = vi.fn(async (): Promise<{ offers: OpenOffer[] }> => {
    throw new HubError(502, "away");
  });
  api.openOffers = read;
  await show();
  await pass(3 * LOOK_MS);
  expect(screen.queryByRole("dialog")).toBeNull();
  api.states = { o8: WAITING };
  read.mockResolvedValue({ offers: [{ ...WAITING, id: "o8" }] });
  await pass(LOOK_MS);
  expect(screen.getByRole("dialog", { name: "Allow Sam’s iPhone?" })).toBeTruthy();
  const reads = read.mock.calls.length;
  await pass(3 * LOOK_MS);
  expect(read).toHaveBeenCalledTimes(reads);
  cleanup();

  api = new FakePhones();
  read.mockRejectedValue(new HubError(502, "away"));
  api.openOffers = read;
  await show();
  await press("Connect a phone");
  read.mockClear();
  await pass(3 * LOOK_MS);
  expect(read).not.toHaveBeenCalled();
  expect(code()).toBeTruthy();
});

it("asks a hub that can't say what is open only once", async () => {
  const read = vi.fn(async () => {
    throw new HubError(405, "Method Not Allowed");
  });
  api.openOffers = read;
  await show();
  const reads = read.mock.calls.length;
  await pass(3 * LOOK_MS);
  expect(read).toHaveBeenCalledTimes(reads);
});

it("holds the question while a name is being edited", async () => {
  api.phones = [phone({ id: "p2", name: "Pixel" })];
  await show();
  await press("Connect a phone");
  await press("Rename Pixel");
  const field = screen.getByRole("textbox", { name: "Name of Pixel" });
  fireEvent.change(field, { target: { value: "Work phone" } });
  api.states.o1 = WAITING;
  await pass(LOOK_MS);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(field);
  expect(api.asked).toEqual(["offer"]);
  fireEvent.keyDown(field, { key: "Enter" });
  await pass(0);
  expect(api.asked).toContain('change p2 {"name":"Work phone"}');
  expect(screen.getByRole("dialog", { name: "Allow Sam’s iPhone?" })).toBeTruthy();
});

it("removes a phone by a press that ends the editing of its name", async () => {
  api.phones = [phone()];
  await show();
  await press("Rename Sam’s iPhone");
  const field = screen.getByRole("textbox");
  fireEvent.change(field, { target: { value: "Work phone" } });
  fireEvent.blur(field);
  fireEvent.click(screen.getByRole("button", { name: "Remove Sam’s iPhone" }));
  await pass(0);
  expect(screen.getByRole("dialog", { name: /^Remove/ })).toBeTruthy();
});

it("gives up on an answer that doesn't come, looks again, and lets the person stop waiting", async () => {
  await comes();
  await press("They match, allow it");
  const look = api.offerState;
  api.offerState = () => new Promise(() => {});
  await pass(LOOK_MS + ANSWER_MS);
  expect(text()).toContain("Connecting Sam’s iPhone… Desk isn’t answering just now");
  await press("Stop waiting");
  expect(text()).not.toContain("Connecting Sam’s iPhone");
  expect(api.asked).toEqual(["offer", "allow o1 true"]);

  api.offerState = look;
  await press("Connect a phone");
  api.states.o2 = WAITING;
  await pass(LOOK_MS);
  await pass(UNREAD_MS);
  api.allow = () => new Promise(() => {});
  await press("They match, allow it");
  await pass(ANSWER_MS);
  expect(within(screen.getByRole("dialog")).getByRole("alert").textContent).toContain("didn’t answer in time");
});

it("leaves a phone alone when the person goes after a yes that wasn't answered", async () => {
  await comes();
  api.refuse.allow = new HubError(502, "away");
  await press("They match, allow it");
  cleanup();
  expect(api.asked).toEqual(["offer", "allow o1 true"]);
});

it("says an address that can't be a relay's is wrong, not missing", async () => {
  api.link = { relay: null, connected: false, problem: "badAddress" };
  await show();
  expect(text()).toContain("isn’t one Desk can use");
  expect(text()).not.toContain("isn’t set up");
});

it("keeps asking when the hub refuses the yes, and says why", async () => {
  await comes();
  api.refuse.allow = new HubError(409, "x", "too_many_phones");
  await press("They match, allow it");
  expect(within(screen.getByRole("dialog")).getByRole("alert").textContent).toContain("as many phones as you can connect");
});

it.each<[string, OfferState, RegExp]>([
  ["went away before the yes", { state: "ended", reason: "phoneLeft" }, /went away before you allowed it/],
  ["waited too long", { state: "expired" }, /waited too long/],
])("closes the question when the phone %s", async (_, state, said) => {
  await comes();
  api.states.o1 = state;
  await pass(LOOK_MS);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getAllByRole("status").some((s) => said.test(s.textContent ?? ""))).toBe(true);
  expect(screen.getByRole("button", { name: "New code" })).toBeTruthy();
});

it("says a phone was lost after the yes", async () => {
  await comes();
  await press("They match, allow it");
  api.states.o1 = { state: "lost" };
  await pass(LOOK_MS);
  expect(text()).toContain("went away before it finished connecting");
});

it("takes the code down after two minutes and never makes another by itself, though the hub can't be heard", async () => {
  await show();
  await press("Connect a phone");
  api.states.o1 = new HubError(502, "away");
  await pass(CODE_MS + 1_000);
  expect(code()).toBeNull();
  expect(text()).toContain("ran out before a phone used it");
  api.states.o1 = WAITING;
  await pass(LOOK_MS);
  expect(screen.getByRole("dialog")).toBeTruthy();
  await pass(10 * CODE_MS);
  expect(api.asked).toEqual(["offer"]);
});

it("ends a code that is hidden, replaced or left behind", async () => {
  const shown = await show();
  await press("Connect a phone");
  await press("Hide code");
  expect(code()).toBeNull();
  await press("Connect a phone");
  await press("New code");
  shown.unmount();
  expect(api.asked).toEqual(["offer", "decline o1", "offer", "decline o2", "offer", "decline o3"]);
});

it("ends a code that comes after the person left", async () => {
  let go = () => {};
  api.hold = new Promise((r) => (go = r));
  const shown = await show();
  await press("Connect a phone");
  shown.unmount();
  go();
  await pass(0);
  expect(api.asked).toEqual(["offer", "decline o1"]);
});

it("leaves a phone being connected when the person goes", async () => {
  await comes();
  await press("They match, allow it");
  cleanup();
  expect(api.asked).toEqual(["offer", "allow o1 true"]);
});

it("keeps the code's secret out of the page's words, storage and log", async () => {
  const log = (["log", "info", "warn", "error", "debug"] as const).map((k) => vi.spyOn(console, k));
  await show();
  await press("Connect a phone");
  const kept = () => document.documentElement.outerHTML + JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage });
  expect(kept()).not.toContain(SECRET);
  const drawn = code()!.querySelector("path")!.getAttribute("d")!;
  await press("Hide code");
  expect(kept()).not.toContain(drawn);
  expect(JSON.stringify(log.flatMap((l) => l.mock.calls))).not.toContain(SECRET);
  log.forEach((l) => l.mockRestore());
});

it("says what the phone will call this computer only when the hub does", async () => {
  await show();
  for (const [named, said] of [[{}, false], [{ computer: null }, false], [{ computer: "Studio" }, true]] as const) {
    api.named = named;
    await press(/Connect a phone|New code/);
    expect(text().includes("Your phone will call this computer “Studio”.")).toBe(said);
  }
});

it("says a relay it can't reach, and tries again when asked", async () => {
  api.refuse.offer = new HubError(503, "The relay couldn't be reached.", "relay_unreachable");
  await show();
  await press("Connect a phone");
  expect(text()).toContain("Desk couldn’t reach the relay");
  api.refuse = {};
  await press("Try again");
  expect(code()).toBeTruthy();
});

it("offers no code with no relay set, and says why", async () => {
  api.link = { relay: null, connected: false, problem: null };
  await show();
  expect(text()).toContain("the relay they come through isn’t set up");
  expect(screen.queryByRole("button", { name: "Connect a phone" })).toBeNull();
});

it("starts again with lost keys only after saying that every phone goes", async () => {
  api.phones = [phone()];
  api.link = { relay: "https://relay.example", connected: false, problem: "keysLost" };
  await show();
  expect(screen.getByRole("alert").textContent).toContain("missing or can’t be read");
  await press("Start again…");
  expect(api.asked).toEqual([]);
  expect(screen.getByRole("dialog").textContent).toContain("Every phone connected to this computer is removed");
  api.link = { relay: "https://relay.example", connected: false, problem: null };
  await press("Remove every phone");
  expect(api.asked).toEqual(["offer again"]);
  expect(code()).toBeTruthy();
  expect(text()).toContain("No phones yet");
});

it("says in the hub's words why it wouldn't make a code or allow a phone, when Desk has none", async () => {
  api.refuse.offer = new HubError(503, "The relay is being moved.", "relay_moving");
  await show();
  await press("Connect a phone");
  expect(text()).toContain("The relay is being moved.");
  api.refuse = { allow: new HubError(409, "There's no room for this phone.", "no_room") };
  await press("Try again");
  api.states.o1 = WAITING;
  await pass(LOOK_MS);
  await pass(UNREAD_MS);
  await press("They match, allow it");
  expect(within(screen.getByRole("dialog")).getByRole("alert").textContent).toContain("no room for this phone");
});

it("says why starting again failed, and offers it still", async () => {
  api.link = { relay: "https://relay.example", connected: false, problem: "keysLost" };
  api.refuse.offer = new HubError(503, "x", "unavailable");
  await show();
  await press("Start again…");
  await press("Remove every phone");
  expect(text()).toContain("Try again in a moment");
  expect(screen.getByRole("button", { name: "Start again…" })).toBeTruthy();
});

it("offers to start again when making a code finds the keys lost", async () => {
  api.refuse.offer = new HubError(409, "x", "keys_lost");
  await show();
  await press("Connect a phone");
  expect(screen.getByRole("button", { name: "Start again…" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

it("renames, switches and removes a phone", async () => {
  api.phones = [phone(), phone({ id: "p2", name: "Pixel" })];
  await show();
  await press("Rename Pixel");
  const field = screen.getByRole("textbox", { name: "Name of Pixel" });
  fireEvent.change(field, { target: { value: " Work phone " } });
  fireEvent.keyDown(field, { key: "Enter" });
  await pass(0);
  expect(api.asked).toEqual(['change p2 {"name":"Work phone"}']);

  fireEvent.click(screen.getByRole("switch", { name: "Start work and type in terminals from Work phone" }));
  await pass(0);
  expect(api.asked.at(-1)).toBe('change p2 {"mayRun":false}');

  await press("Remove Work phone");
  expect(api.asked).toHaveLength(2);
  await act(async () => fireEvent.click(within(screen.getByRole("dialog", { name: "Remove Work phone?" })).getByRole("button", { name: "Remove" })));
  await pass(0);
  expect(screen.queryByText("Work phone")).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Connected phones" }));
});

it("leaves a name as it was on Escape, when emptied, or unchanged", async () => {
  api.phones = [phone()];
  await show();
  for (const [value, key] of [["Other", "Escape"], [" ", "Enter"], ["Sam’s iPhone", "Enter"]] as const) {
    await press("Rename Sam’s iPhone");
    const field = screen.getByRole("textbox");
    fireEvent.change(field, { target: { value } });
    fireEvent.keyDown(field, { key });
    await pass(0);
  }
  expect(api.asked).toEqual([]);
});

it("takes a phone already removed elsewhere as removed, and says any other failure", async () => {
  api.phones = [phone()];
  await show();
  const yes = async () => {
    await act(async () => fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Remove" })));
    await pass(0);
  };
  await press("Remove Sam’s iPhone");
  api.refuse.remove = new HubError(500, "boom");
  await yes();
  expect(screen.getByRole("dialog").textContent).toContain("Something broke");
  api.refuse.remove = new HubError(404, "That phone isn't paired with this computer.");
  api.phones = [];
  await yes();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(text()).toContain("No phones yet");
});

it("turns every phone's work off with one switch, which its own then goes by", async () => {
  api.phones = [phone()];
  await show();
  fireEvent.click(screen.getByRole("switch", { name: "Let phones start work and type in terminals" }));
  await pass(0);
  expect(api.asked).toEqual(["all false"]);
  const own = screen.getByRole("switch", { name: "Start work and type in terminals from Sam’s iPhone" });
  expect([own.getAttribute("aria-checked"), own.hasAttribute("disabled")]).toEqual(["false", true]);
  expect(text()).toContain("an agent may act on what it’s sent");
});

it("says when paired phones can't come through, and nothing when there is no phone to come", async () => {
  api.link = { relay: "https://relay.example", connected: false, problem: "unreachable" };
  await show();
  expect(text()).not.toMatch(/can’t reach this computer/);
  api.phones = [phone()];
  await pass(WATCH_MS);
  expect(text()).toContain("Its connection to the relay they come through is down.");
  api.link = { relay: "https://relay.example", connected: false, problem: "keysUnavailable" };
  await pass(WATCH_MS);
  expect(text()).toContain("Nothing is lost. Desk keeps trying by itself.");
  api.link = { relay: "https://relay.example", connected: true, problem: null };
  await pass(WATCH_MS);
  expect(text()).not.toMatch(/can’t reach this computer/);
});

const radio = (name: string) => screen.getByRole("radio", { name });
const pickRelay = async (name: string) => {
  fireEvent.click(radio(name));
  await pass(0);
};
const typeRelay = async (address: string) => {
  fireEvent.change(screen.getByRole("textbox", { name: "Your relay’s address" }), { target: { value: address } });
  await press("Save");
};

it("has no choice of relay on a hub that doesn't keep one", async () => {
  await show();
  expect(screen.queryByRole("radiogroup", { name: "Relay" })).toBeNull();
});

it("asks before Off even with no phone connected, and ends a code that shows only once it is off", async () => {
  api.link = KEEPS;
  await show();
  await press("Connect a phone");
  api.refuse.relay = new HubError(500, "no");
  await pickRelay("Off");
  expect(api.asked).toEqual(["offer"]);
  const off = screen.getByRole("dialog", { name: "Turn the relay off?" });
  expect(off.textContent).not.toContain("other people");
  await press("Turn it off");
  expect(code()).toBeTruthy();
  expect(api.asked).not.toContain("decline o1");
  api.refuse = {};
  api.asked.length = 0;
  await press("Turn it off");
  expect(api.asked).toEqual(['relay {"choice":"off"}', "decline o1"]);
  expect(code()).toBeNull();
  expect(text()).toContain("the relay they come through is off, below");
  expect(screen.queryByRole("button", { name: "Connect a phone" })).toBeNull();
  await pickRelay("Desk’s own");
  expect(api.asked.at(-1)).toBe('relay {"choice":"default"}');
  expect(screen.getByRole("button", { name: "Connect a phone" })).toBeTruthy();
});

it("changes nothing for My own until an address that can be one is saved", async () => {
  api.link = KEEPS;
  await show();
  await pickRelay("My own");
  expect(radio("My own").getAttribute("aria-checked")).toBe("true");
  await typeRelay("http://relay.example.org");
  expect(screen.getByRole("alert").textContent).toContain("isn’t a relay’s address");
  expect(api.asked).toEqual([]);
  await typeRelay(" relay.example.org/ ");
  expect(api.asked).toEqual(['relay {"choice":"own","relay":"https://relay.example.org"}']);
  expect((screen.getByRole("textbox", { name: "Your relay’s address" }) as HTMLInputElement).value).toBe("https://relay.example.org");
  expect(screen.queryByRole("alert")).toBeNull();
});

it("goes back to what is kept when My own is left without saving", async () => {
  api.link = KEEPS;
  await show();
  await pickRelay("My own");
  await pickRelay("Desk’s own");
  expect(api.asked).toEqual([]);
  expect(screen.queryByRole("textbox", { name: "Your relay’s address" })).toBeNull();
});

it("says that phones, other people's too, have to be connected again before it changes their relay", async () => {
  api.link = KEEPS;
  await show();
  api.link = { ...KEEPS, phonesAffected: 1 };
  await pickRelay("My own");
  await typeRelay("https://relay.example.org");
  expect(api.asked).toEqual([]);
  expect(screen.getByRole("dialog", { name: "Change the relay?" }).textContent).toMatch(/other people who share this computer\. They work again if you go back to their relay, or once they’re connected again/);
  await press("Cancel");
  expect(api.asked).toEqual([]);
  await press("Save");
  await press("Change it");
  expect(api.asked).toEqual(['relay {"choice":"own","relay":"https://relay.example.org"}']);
  await pickRelay("Off");
  expect(screen.getByRole("dialog", { name: "Turn the relay off?" })).toBeTruthy();
  await press("Turn it off");
  api.link = { ...KEEPS, choice: "off", relay: null, phonesAffected: 0 };
  await pickRelay("Desk’s own");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(api.asked.at(-1)).toBe('relay {"choice":"default"}');
});

it("keeps the page when the choice can't be read, and lets the person choose again", async () => {
  api.link = new HubError(503, "reading which relay was chosen", "relay_unread");
  api.phones = [phone()];
  await show();
  expect(text()).toContain("Sam’s iPhone");
  expect(text()).toContain("couldn’t read which relay was chosen");
  expect(screen.queryByRole("button", { name: "Connect a phone" })).toBeNull();
  expect(screen.queryByRole("radio", { checked: true })).toBeNull();
  await pickRelay("Desk’s own");
  expect(api.asked).toEqual([]);
  expect(screen.getByRole("dialog", { name: "Change the relay?" }).textContent).toContain("other people");
  api.setRelay = async () => (api.link = KEEPS);
  await press("Change it");
  expect(radio("Desk’s own").getAttribute("aria-checked")).toBe("true");
  expect(screen.getByRole("button", { name: "Connect a phone" })).toBeTruthy();
});

it("keeps a code that shows while the relay can't be read for a moment", async () => {
  api.link = KEEPS;
  await show();
  await press("Connect a phone");
  api.link = new HubError(503, "no", "unavailable");
  await pass(WATCH_MS);
  expect(code()).toBeTruthy();
  expect(text()).toContain("may be out of date");
});

it("offers the choice again when making a code finds that it can't be read", async () => {
  api.link = KEEPS;
  await show();
  api.refuse.offer = new HubError(503, "can't be read", "relay_unread");
  api.link = new HubError(503, "can't be read", "relay_unread");
  await press("Connect a phone");
  expect(text()).toContain("Choose one again, below.");
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  api.refuse = {};
  api.setRelay = async () => (api.link = KEEPS);
  await pickRelay("Desk’s own");
  await press("Change it");
  await press("Connect a phone");
  expect(code()).toBeTruthy();
});

it("says the relay was changed when that ends a phone's pairing after Allow", async () => {
  api.link = KEEPS;
  await show();
  await press("Connect a phone");
  api.states.o1 = WAITING;
  await pass(LOOK_MS);
  await pass(UNREAD_MS);
  await press("They match, allow it");
  api.states.o1 = { state: "ended", reason: "relayChanged", error: "x" };
  await pass(LOOK_MS);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(text()).toContain("This computer’s relay was changed. Make a new code.");
  expect(text()).not.toContain("went away");
});

it("offers no new choice while the relay only can't be read just now, and keeps trying", async () => {
  api.link = new HubError(503, "no", "unavailable");
  api.phones = [phone()];
  await show();
  expect(text()).toContain("Sam’s iPhone");
  expect(text()).toContain("just now. Still trying.");
  expect(text()).not.toContain("Choose one again");
  expect(screen.queryByRole("radiogroup", { name: "Relay" })).toBeNull();
  api.link = KEEPS;
  await pass(WATCH_MS);
  expect(radio("Desk’s own").getAttribute("aria-checked")).toBe("true");
  api.link = new HubError(503, "no", "unavailable");
  await pickRelay("Off");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("alert").textContent).toContain("Try again in a moment");
  expect(api.asked).toEqual([]);
});

it("keeps the keyboard's place among the relays when Off is reached by an arrow and not wanted, and picks nothing meanwhile", async () => {
  api.link = KEEPS;
  await show();
  const own = radio("Desk’s own");
  own.focus();
  fireEvent.keyDown(own, { key: "ArrowLeft" });
  expect(radio("Off").getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(radio("My own"));
  await pass(50);
  const dialog = screen.getByRole("dialog", { name: "Turn the relay off?" });
  expect(dialog.contains(document.activeElement)).toBe(true);
  await press("Cancel");
  expect(screen.getByRole("radiogroup", { name: "Relay" }).contains(document.activeElement)).toBe(true);
  expect(own.getAttribute("aria-checked")).toBe("true");
  expect(api.asked).toEqual([]);
});

it("ends no code when what is chosen comes to the relay already in force", async () => {
  api.link = KEEPS;
  await show();
  await press("Connect a phone");
  await pickRelay("My own");
  await typeRelay(KEEPS.relay);
  expect(api.asked).toEqual(["offer", `relay {"choice":"own","relay":"${KEEPS.relay}"}`]);
  expect(code()).toBeTruthy();
});

it("doesn't ask when the relay stays the same one", async () => {
  api.link = { ...KEEPS, phonesAffected: 2 };
  await show();
  await pickRelay("My own");
  await typeRelay(KEEPS.relay);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(api.asked).toHaveLength(1);
});

it("says why the hub wouldn't keep a relay, and keeps what was typed", async () => {
  api.link = KEEPS;
  api.refuse.relay = new HubError(400, "a relay's address is https:// and a host, with nothing after it", "bad_relay");
  await show();
  await pickRelay("My own");
  await typeRelay("https://relay.example.org");
  expect(screen.getByRole("alert").textContent).toContain("It has to look like https://relay.example.com");
  expect((screen.getByRole("textbox", { name: "Your relay’s address" }) as HTMLInputElement).value).toBe("https://relay.example.org");
  api.refuse.relay = new HubError(403, "not from here", "desk_only");
  await pickRelay("Off");
  await press("Turn it off");
  expect(screen.getByRole("dialog").textContent).toContain("Only Desk itself, on this computer, can connect a phone or change the relay.");
});

it("names no address for a relay this computer came without", async () => {
  api.link = { ...KEEPS, relay: null, default: null };
  await show();
  expect(screen.getByRole("radiogroup", { name: "Relay" })).toBeTruthy();
  expect(text()).not.toContain("It’s at");
});

it("shows nothing broken on an older hub: none of it, or the phones it lists without connecting more", async () => {
  api.refuse.list = new HubError(405, "Method Not Allowed");
  await show();
  expect(text()).toContain("This version of Desk can’t connect phones yet");
  cleanup();
  api = new FakePhones();
  api.phones = [phone()];
  api.link = new HubError(405, "Method Not Allowed");
  await show();
  expect(text()).toContain("can’t connect a new phone yet");
  expect(screen.getByRole("button", { name: "Remove Sam’s iPhone" })).toBeTruthy();
});

it("says it couldn't read the phones, and keeps showing them when a later read fails", async () => {
  api.refuse.list = new HubError(503, "away");
  await show();
  expect(screen.getByRole("alert").textContent).toContain("Desk couldn’t read your phones just now");
  api.refuse = {};
  api.phones = [phone()];
  await press("Try again");
  expect(text()).toContain("Sam’s iPhone");
  api.refuse.list = new HubError(503, "away");
  await pass(WATCH_MS);
  expect(text()).toContain("Sam’s iPhone");
  expect(text()).toContain("this may be out of date");
});

it("waits for Desk", async () => {
  render(<Phones />);
  expect(text()).toContain("Desk isn’t ready yet.");
});
