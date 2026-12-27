import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computer, sam, workspace } from "../dev/data";
import { SharedHub } from "../dev/hub";
import { StubNative } from "../dev/native";
import { RemoteHub } from "../dev/remote";
import type { Attached, WorkspaceState } from "./native";
import type { Parcel } from "./parcels";

vi.setConfig({ testTimeout: 20_000 });

let native: StubNative;
let hub: RemoteHub;
let close: (() => void) | undefined;

const PIXEL = "data:image/png;base64,iVBORw0KGgo=";
const photo = (id: string, name = "Dog.jpeg"): Attached => ({ id, name, type: "image/jpeg", size: 300_000, preview: PIXEL });
const pdf = (id: string): Attached => ({ id, name: "Plan.pdf", type: "application/pdf", size: 2_000_000, preview: null });

const open = async (): Promise<void> => {
  vi.resetModules();
  const [{ App }, { listenToComputers }, { followDesks }, { restoreTheme }, { listenToWorkspaces }] = await Promise.all([
    import("./App"),
    import("./computers"),
    import("./live"),
    import("./theme"),
    import("./workspaces"),
  ]);
  restoreTheme();
  const stop = followDesks();
  close = () => {
    cleanup();
    stop();
    close = undefined;
  };
  await Promise.all([listenToComputers(), listenToWorkspaces()]);
  await act(async () => void render(<App />));
};

const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const press = async (name: string | RegExp): Promise<void> => {
  await act(async () => void fireEvent.click(screen.getByRole("button", { name })));
};
const talk = (): HTMLElement => screen.getByRole("log");
const box = () => screen.findByRole("textbox");
const write = async (text: string): Promise<void> => void fireEvent.change(await box(), { target: { value: text } });
const attach = async (from: string, files: Attached[] = []): Promise<void> => {
  if (files.length > 0) native.choosing = { type: "attached", files, refused: [] };
  await box();
  await press("Add a photo or file");
  await press(from);
};
const stands = async (state: WorkspaceState): Promise<void> => {
  native.setWorkspace("w", { state });
  await pass(0);
};
const sent = () => hub.heard.filter((f) => f.type === "chat");
const parcels = (): Parcel[] => JSON.parse(native.saved.get("w/parcels") ?? "[]") as Parcel[];
const settled = () =>
  waitFor(() => {
    expect(parcels()).toEqual([]);
    expect(native.saved.get("w/outbox") ?? "[]").toBe("[]");
  });

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  localStorage.clear();
  vi.stubGlobal("ResizeObserver", class {
    observe(): void {}
    disconnect(): void {}
  });
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }));
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  native = new StubNative().install();
  hub = new RemoteHub("w", undefined, () => native.cut("w"));
  native.hubs.set("w", hub.as());
  native.workspaces = { ...native.workspaces, hubs: [workspace("w")] };
});
afterEach(() => {
  close?.();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("what goes with a message", () => {
  it("is shown before it’s sent, looked at, and removed", async () => {
    await open();
    await attach("Photos", [photo("a"), pdf("b")]);
    const list = screen.getByRole("list", { name: "Goes with your message" });
    expect(within(list).getByText("Plan.pdf")).toBeDefined();
    expect(within(list).getByText("PDF · 1.9 MB")).toBeDefined();
    await press("Look at Dog.jpeg");
    expect(native.viewed).toEqual(["Dog.jpeg"]);
    await press("Remove Dog.jpeg");
    expect([...native.attached.keys()]).toEqual(["w/b"]);
    await press("Remove Plan.pdf");
    expect(screen.queryByRole("list", { name: "Goes with your message" })).toBeNull();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send" }).disabled).toBe(true);
    expect(native.attached.size).toBe(0);
  });

  it("goes without words, once, and is in the conversation, with nothing left on the phone", async () => {
    await open();
    await attach("Photos", [photo("a")]);
    await press("Send");
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]).toMatchObject({ content: "", attachments: [{ filename: "Dog.jpeg", mime_type: "image/jpeg", artifact_id: "w-file-1" }] });
    await settled();
    const picture = await within(talk()).findByRole("button", { name: "Picture, Dog.jpeg" });
    expect(picture.querySelector("img")!.getAttribute("src")).toBe(PIXEL);
    expect(within(talk()).getAllByRole("button", { name: "Picture, Dog.jpeg" })).toHaveLength(1);
    expect(native.attached.size).toBe(0);
  });

  it("says why something can’t go, and keeps the rest", async () => {
    await open();
    native.choosing = { type: "attached", files: [photo("a")], refused: [{ name: "Film.mov", why: "tooBig" }, { name: "Notes", why: "empty" }] };
    await attach("Files");
    expect(screen.getByRole("alert").textContent).toBe("Film.mov is over 25 MB. Notes is empty.");
    expect(screen.getByRole("button", { name: "Look at Dog.jpeg" })).toBeDefined();
  });

  it("isn’t more than ten files", async () => {
    await open();
    await attach("Photos", Array.from({ length: 10 }, (_, i) => photo(`p${i}`, `${i}.jpeg`)));
    await attach("Photos");
    expect(screen.getByRole("alert").textContent).toMatch(/^That’s 10 already/);
    expect(native.choseFrom).toHaveLength(1);
  });

  it("can’t be sent while more is made ready", async () => {
    await open();
    await write("Look");
    let ready = (): void => undefined;
    native.opensPicker = new Promise((resolve) => {
      ready = resolve;
    });
    await attach("Photos", [photo("a")]);
    expect(screen.getByText("Getting it ready…")).toBeDefined();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send" }).disabled).toBe(true);
    await act(async () => ready());
    expect(await screen.findByRole("button", { name: "Look at Dog.jpeg" })).toBeDefined();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send" }).disabled).toBe(false);
  });

  it("needs the camera to be allowed, and leads there", async () => {
    await open();
    native.choosing = { type: "noCamera" };
    await attach("Camera");
    await press("Allow it in Settings");
    expect(native.settingsOpened).toBe(1);
  });

  it("is pasted, where something was copied", async () => {
    await open();
    await box();
    await press("Add a photo or file");
    expect(screen.queryByRole("button", { name: "Paste" })).toBeNull();
    await press("Cancel");
    native.hasCopied = true;
    await attach("Paste", [photo("a")]);
    expect(native.choseFrom).toEqual(["paste"]);
    native.choosing = { type: "attached", files: [photo("b", "Cat.jpeg")], refused: [] };
    const pasted = (files: unknown[], text: string) => act(async () => void fireEvent.paste(screen.getByRole("textbox"), { clipboardData: { files, getData: () => text } }));
    await pasted([{}], "words of a page");
    await pasted([], "words");
    expect(native.choseFrom).toHaveLength(1);
    await pasted([{}], "");
    expect(await screen.findByRole("button", { name: "Look at Cat.jpeg" })).toBeDefined();
  });

  it("doesn’t go with a command, and nothing is lost", async () => {
    await open();
    await attach("Photos", [photo("a")]);
    await write("/new");
    await press("Send");
    expect(screen.getByRole("alert").textContent).toMatch(/^A command can’t take/);
    expect(screen.getByRole<HTMLTextAreaElement>("textbox").value).toBe("/new");
    expect(hub.files.size).toBe(0);
  });
});

describe("words that begin with a path", () => {
  it("go with a file, as they are no command", async () => {
    await open();
    await attach("Photos", [photo("a")]);
    await write("/tmp is full");
    await press("Send");
    await settled();
    expect(sent()).toMatchObject([{ content: "/tmp is full", attachments: [{ filename: "Dog.jpeg" }] }]);
  });
});

describe("what goes with a message to the paired computer", () => {
  let mac: SharedHub;
  const begins = async (): Promise<void> => {
    await open();
    await act(async () => fireEvent.click(within(await screen.findByRole("navigation")).getByRole("button", { name: /Chat/ })));
    await box();
  };
  const left = (name: string): unknown => JSON.parse(native.saved.get(`mac/${name}`) ?? "[]");
  const said = () => mac.people.sam!.messages.filter((m) => m.from === "user" && m.attachments);

  beforeEach(() => {
    mac = new SharedHub({ sam: sam() });
    native.workspaces = { ...native.workspaces, hubs: [] };
    native.add(computer("mac"), mac.as("sam"));
  });

  it("goes once, though answers were lost, and is shown", async () => {
    await begins();
    mac.takes.push("lostAfter");
    mac.says.push("keptButLost");
    await attach("Photos", [photo("a"), pdf("b")]);
    await press("Send");
    await pass(5_000);
    await waitFor(() => expect(said()).toHaveLength(1));
    await pass(10_000);
    await waitFor(() => expect([left("parcels"), left("outbox")]).toEqual([[], []]));
    expect(said()).toHaveLength(1);
    expect(said()[0]!.attachments).toMatchObject([{ artifact_id: "at-a" }, { artifact_id: "at-b" }]);
    expect(await within(talk()).findByRole("button", { name: "Picture, Dog.jpeg" })).toBeDefined();
    expect(native.attached.size).toBe(0);
  });

  it("is let go of there when it doesn’t go after all", async () => {
    await begins();
    mac.takes.push("lostAfter");
    await attach("Photos", [photo("a")]);
    await press("Send");
    await waitFor(() => expect(mac.files.size).toBe(1));
    await press("Don’t send");
    await waitFor(() => expect(mac.files.size).toBe(0));

    mac.says.push({ status: 409, body: { error: "Not that." } });
    await attach("Photos", [photo("b")]);
    await press("Send");
    expect(await within(talk()).findByText(/^Not sent/)).toBeDefined();
    expect(mac.files.size).toBe(1);
    await press("Don’t send");
    await waitFor(() => expect(mac.files.size).toBe(0));
    expect(said()).toEqual([]);
  });

  it("is let go of there though it came after that", async () => {
    await begins();
    const as = mac.as("sam");
    let come = (): void => undefined;
    const comes = new Promise<void>((resolve) => (come = resolve));
    native.hubs.set("mac", { ...as, upload: async (agent, file) => comes.then(() => as.upload!(agent, file)) });
    await attach("Photos", [photo("a")]);
    await press("Send");
    await press("Don’t send");
    await act(async () => come());
    await pass(1_000);
    expect([mac.files.size, native.attached.size]).toEqual([0, 0]);
  });

  it("is given once more when it’s tried again, as the computer may have let go of it", async () => {
    await begins();
    mac.says.push({ status: 409, body: { error: "A file of this message isn't here any more." } });
    await write("The plan");
    await attach("Files", [pdf("a")]);
    await press("Send");
    expect(await within(talk()).findByText(/^Not sent: A file/)).toBeDefined();
    expect(native.attached.size).toBe(1);
    mac.files.clear();
    await press("Try again");
    await waitFor(() => expect(said()).toHaveLength(1));
    expect([said()[0]!.text, mac.files.size]).toEqual(["The plan", 1]);
    await waitFor(() => expect(native.attached.size).toBe(0));
  });

  it("is given once more, all of it, when one of its files was refused", async () => {
    await begins();
    await attach("Photos", [photo("a"), pdf("b")]);
    mac.takes.push("lostAfter", { status: 200, body: { artifact_id: "at-a", media_type: "image/jpeg", filename: "Dog.jpeg", size: 1 } }, { status: 413, body: { error: "too big" } });
    await press("Send");
    await pass(6_000);
    expect(await within(talk()).findByText(/too big/)).toBeDefined();
    mac.files.clear();
    await press("Try again");
    await waitFor(() => expect(said()).toHaveLength(1));
    expect([...mac.files.keys()]).toEqual(["a", "b"]);
  });

  it("is given once more when it was stopped and is sent again", async () => {
    await begins();
    mac.says.push({ status: 200, body: { kept: false, stopped: true } });
    await attach("Photos", [photo("a")]);
    await press("Send");
    await screen.findByRole("button", { name: "Send again" });
    mac.files.clear();
    await press("Send again");
    await waitFor(() => expect(said()).toHaveLength(1));
    expect(mac.files.size).toBe(1);
    await waitFor(() => expect([left("parcels"), native.attached.size]).toEqual([[], 0]));
  });

  it("is given once more after the phone was opened, or paired, again", async () => {
    const files = [{ id: "a", artifact_id: "at-a", media_type: "image/jpeg", filename: "Dog.jpeg", size: 1 }];
    const agent = mac.people.sam!.bosses[0]!.agent;
    const [at, id] = [new Date(Date.now() - 50 * 3_600_000).toISOString(), "3f0c1e2a-0000-4000-8000-000000000001"];
    native.saved.set("mac/outbox", JSON.stringify([{ id, agent, text: "Look", at, state: "waiting", tried: false, files }]));
    native.attached.set("mac/a", photo("a"));
    await begins();
    await waitFor(() => expect(said()).toHaveLength(1));
    expect([...mac.files.keys()]).toEqual(["a"]);
    await waitFor(() => expect([left("parcels"), native.attached.size]).toEqual([[], 0]));
    await pass(30_000);
    expect(said()).toHaveLength(1);
  });

  it("isn’t said not to have gone when its computer may have it", async () => {
    const files = [{ id: "a", artifact_id: "at-a", media_type: "image/jpeg", filename: "Dog.jpeg", size: 1 }];
    const agent = mac.people.sam!.bosses[0]!.agent;
    native.saved.set("mac/outbox", JSON.stringify([{ id: "3f0c1e2a-0000-4000-8000-000000000001", agent, text: "Look", at: new Date().toISOString(), state: "held", tried: true, files }]));
    native.attached.set("mac/a", photo("a"));
    const taken = vi.fn();
    const as = mac.as("sam");
    native.hubs.set("mac", { ...as, takeBack: taken });
    mac.takes.push({ status: 413, body: { error: "too big" } });
    await begins();
    expect(await within(talk()).findByText("May already have been sent: too big")).toBeDefined();
    expect(screen.getByRole("button", { name: "Leave it" })).toBeDefined();
    const shown = { artifact_id: "at-a", media_type: "image/jpeg", filename: "Dog.jpeg", size: 1, width: 4, height: 3 };
    const late = { id: "late", from: "user" as const, text: "Look", at: new Date().toISOString(), client_id: "theirs:phone:0:3f0c1e2a-0000-4000-8000-000000000001", attachments: [shown] };
    const tried = native.asked.filter((a) => a.path.endsWith("/say")).length;
    await act(async () => mac.change("sam", ({ messages }) => ({ messages: [...messages, late] })));
    await pass(5_000);
    await waitFor(() => expect(screen.queryByText(/^May already have been sent/)).toBeNull());
    expect([left("parcels"), left("outbox"), native.attached.size]).toEqual([[], [], 0]);
    expect(within(talk()).getAllByText("Look")).toHaveLength(1);
    expect(native.asked.filter((a) => a.path.endsWith("/say"))).toHaveLength(tried);
    expect(taken).not.toHaveBeenCalled();
  });

  it("is let go of, when its message was given back and is there after all", async () => {
    await begins();
    mac.says.push({ status: 409, body: { error: "Not that." } });
    await write("Look");
    await attach("Photos", [photo("a")]);
    await press("Send");
    await within(talk()).findByText(/^Not sent/);
    expect(native.attached.size).toBe(1);
    const { id, files } = (left("outbox") as { id: string; files: object[] }[])[0]!;
    const late = { id: "late", from: "user" as const, text: "Look", at: new Date().toISOString(), client_id: `theirs:phone:0:${id}`, attachments: files as never };
    await act(async () => mac.change("sam", ({ messages }) => ({ messages: [...messages, late] })));
    await pass(5_000);
    await waitFor(() => expect([left("outbox"), native.attached.size]).toEqual([[], 0]));
    expect(within(talk()).queryByText(/^Not sent/)).toBeNull();
    expect(said()).toHaveLength(1);
  });

  it("goes once more though it goes on being talked with", async () => {
    await begins();
    const { startTalking } = await import("./chat");
    const key = `mac/${mac.people.sam!.bosses[0]!.agent}`;
    mac.says.push({ status: 409, body: { error: "Not that." } });
    await attach("Photos", [photo("a")]);
    await press("Send");
    await within(talk()).findByText(/^Not sent/);
    mac.files.clear();
    await act(async () => void (await startTalking(key)));
    await act(async () => native.talks({ phase: "listening", microphone: "on" }));
    await act(async () => (await import("./nav")).show("chat"));
    const { sendAgain, useChats } = await import("./chat");
    const { id } = useChats.getState().outboxes.mac![0]!;
    await act(async () => sendAgain(key, id));
    await pass(1_000);
    expect(mac.files.size).toBe(1);
    expect(native.talk!.messages).toMatchObject([{ id, state: "waiting", files: [{ id: "a" }] }]);
    expect(native.attached.size).toBe(1);
  });

  it("waits until its Desk has said whether it takes any, and is given back by an older one", async () => {
    await begins();
    native.set("mac", { link: "offline" });
    await pass(0);
    await attach("Photos", [photo("a")]);
    await press("Send");
    mac.features.delete("desk.phone_files");
    native.set("mac", { link: "online" });
    await pass(1_000);
    expect(await within(talk()).findByText(/^Not sent: Desk on your computer can’t take/)).toBeDefined();
    expect(native.attached.size).toBe(1);
  });

  it("says that too many wait there", async () => {
    await begins();
    const full = { status: 429, body: { error: "Too many files wait here: send or remove some first." } };
    mac.takes.push(full, full, full, full, full);
    await attach("Photos", [photo("a")]);
    await press("Send");
    await pass(80_000);
    expect(await within(talk()).findByText("Not sent: Too many files wait here: send or remove some first.")).toBeDefined();
  });

  it("doesn’t go with a command", async () => {
    await begins();
    await attach("Photos", [photo("a")]);
    await write("/new");
    await press("Send");
    expect(screen.getByRole("alert").textContent).toMatch(/^A command can’t take/);
    expect(mac.files.size).toBe(0);
  });

  it("needs a Desk that takes files, which is said", async () => {
    mac.features.delete("desk.phone_files");
    await begins();
    await press("Add a photo or file");
    expect(screen.getByText(/^Desk on your computer can’t take pictures/)).toBeDefined();
    expect(screen.queryByRole("button", { name: "Photos" })).toBeNull();
  });
});

describe("a message whose files are on their way", () => {
  it("goes once, though an answer was lost, and holds up no words", async () => {
    await open();
    hub.takes.push("lostAfter");
    await attach("Photos", [photo("a"), pdf("b")]);
    await write("Both of these");
    await press("Send");
    expect(within(talk()).getByText("Both of these")).toBeDefined();
    expect(within(talk()).getByText("Sending 1 of 2 files…")).toBeDefined();
    expect((await box() as HTMLTextAreaElement).value).toBe("");
    await write("And quickly");
    await press("Send");
    await waitFor(() => expect(sent()).toHaveLength(1));
    await pass(5_000);
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent().map((f) => f.content)).toEqual(["And quickly", "Both of these"]);
    expect((sent()[1]!.attachments as { artifact_id: string }[]).map((a) => a.artifact_id)).toEqual(["w-file-2", "w-file-3"]);
    await settled();
    await pass(60_000);
    expect(sent()).toHaveLength(2);
  });

  it("rests ever longer when it can’t be taken, and is given back in the end", async () => {
    await open();
    hub.takes.push(...Array.from({ length: 5 }, () => ({ status: 503, body: { error: "no artifact store" } })));
    await attach("Photos", [photo("a"), pdf("b")]);
    await press("Send");
    await pass(4_000);
    expect(hub.takes).toHaveLength(4);
    await pass(6_000);
    expect(hub.takes).toHaveLength(3);
    await pass(3_000);
    expect(hub.takes).toHaveLength(3);
    await pass(67_000);
    expect(hub.takes).toHaveLength(0);
    expect(within(talk()).getByText("Not sent: Dog.jpeg: It can’t take files just now.")).toBeDefined();
    await pass(600_000);
    expect(hub.files.size).toBe(0);
    await press("Try again");
    await waitFor(() => expect(sent()).toHaveLength(1));
    await settled();
  });

  it("goes at once when its workspace is back, though it was resting", async () => {
    await open();
    hub.takes.push("lost", "lost", "lost");
    await attach("Photos", [photo("a")]);
    await press("Send");
    await pass(16_000);
    expect(hub.takes).toHaveLength(0);
    await stands("offline");
    await stands("connected");
    await pass(500);
    await waitFor(() => expect(sent()).toHaveLength(1));
    await settled();
  });

  it("holds up no other whose files are taken", async () => {
    hub.agents.push({ id: "ada", name: "Ada" });
    await open();
    hub.takes.push("lost");
    await attach("Photos", [photo("a")]);
    await press("Send");
    await waitFor(() => expect(hub.takes).toHaveLength(0));
    const { say, draft } = await import("./chat");
    const { attach: choose } = await import("./attaching");
    native.choosing = { type: "attached", files: [photo("b", "Cat.jpeg")], refused: [] };
    await act(async () => {
      await choose("w/ada", "photos");
      draft("w/ada", "For Ada");
      await say("w/ada");
    });
    expect([...hub.files.keys()]).toEqual(["w-file-1"]);
    expect(parcels().map((p) => p.agent)).toEqual(["scout"]);
    await pass(5_000);
    await waitFor(() => expect(sent().map((f) => f.agent_id)).toContain("scout"));
    await settled();
  });

  it("isn’t taken from the person before the phone has read what it kept", async () => {
    await open();
    await attach("Photos", [photo("a")]);
    await write("Look");
    const { useParcels, pack } = await import("./parcels");
    const was = useParcels.getState();
    act(() => useParcels.setState({}, true));
    await press("Send");
    expect(screen.getByRole("alert").textContent).toMatch(/^This phone is still reading/);
    expect(screen.getByRole<HTMLTextAreaElement>("textbox").value).toBe("Look");
    await expect(pack("w", { id: "p", agent: "scout", text: "", at: "", files: [] })).rejects.toThrow();
    act(() => useParcels.setState(was, true));
    await press("Send");
    await waitFor(() => expect(sent()).toHaveLength(1));
    await settled();
  });

  it("can be let go of once it was given back, though it may have been handed over", async () => {
    const at = new Date(Date.now() - 25 * 3_600_000).toISOString();
    native.saved.set("w/parcels", JSON.stringify([{ id: "p", agent: "scout", text: "Look", at, files: [photo("a")], isHandedOver: true }]));
    await open();
    await screen.findByText("May already have been sent: It waited for more than a day.");
    await press("Leave it");
    expect(parcels()).toEqual([]);
  });

  it("is sent again with its files when nobody answered it", async () => {
    await open();
    hub.does.push({ fails: "The model broke.", row: true });
    await attach("Photos", [photo("a")]);
    await press("Send");
    await waitFor(() => expect(sent()).toHaveLength(1));
    await pass(16_000);
    expect(await screen.findByText(/^Sent, but not answered/)).toBeDefined();
    await press("Send again");
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent()[1]!.attachments).toEqual(sent()[0]!.attachments);
    expect(sent()[1]!.desk).not.toEqual(sent()[0]!.desk);
  });

  it("goes on where it was once the app is opened again, and leftovers are deleted", async () => {
    await open();
    hub.takes.push("lostAfter");
    await attach("Photos", [photo("a")]);
    await press("Send");
    await waitFor(() => expect(parcels()).toHaveLength(1));
    native.attached.set("w/old", photo("old"));
    close!();
    await open();
    await waitFor(() => expect(native.attached.has("w/old")).toBe(false));
    await waitFor(() => expect(sent()).toHaveLength(1));
    await settled();
    expect(hub.saidWith("scout").filter((m) => m.from === "user")).toHaveLength(1);
  });

  it("goes once, though the app was closed as it was handed over", async () => {
    const id = "3f0c1e2a-0000-4000-8000-000000000001";
    const carried = { artifact_id: "f", media_type: "image/jpeg", filename: "Dog.jpeg", size: 1 };
    const parcel: Parcel = { id, agent: "scout", text: "Look", at: new Date().toISOString(), files: [{ ...photo("a"), carried }], isHandedOver: true };
    hub.keep("scout", { from: "user", text: "Look", client_id: id });
    native.saved.set("w/parcels", JSON.stringify([parcel]));
    await open();
    await pass(30_000);
    await settled();
    expect(sent()).toEqual([]);

    close!();
    native.saved.set("w/parcels", JSON.stringify([parcel]));
    native.saved.set("w/outbox", JSON.stringify([{ id, agent: "scout", text: "Look", at: parcel.at, state: "waiting", tried: true, files: [carried] }]));
    await open();
    await pass(30_000);
    await settled();
    expect(sent()).toEqual([]);
  });

  it("waits while its workspace can’t be reached, and is taken back", async () => {
    await open();
    await attach("Photos", [photo("a")]);
    await stands("offline");
    await press("Send");
    expect(within(talk()).getByText("Waiting to send")).toBeDefined();
    await press("Don’t send");
    expect(parcels()).toEqual([]);
    expect(native.attached.size).toBe(0);
    await stands("connected");
    await pass(10_000);
    expect(hub.files.size).toBe(0);
  });

  it("is given back with why it was refused, words and all, and tried again", async () => {
    await open();
    hub.takes.push({ status: 413, body: { error: "a file may be at most 1 MB" } });
    await attach("Files", [pdf("a")]);
    await write("The plan");
    await press("Send");
    expect(await within(talk()).findByText("Not sent: a file may be at most 1 MB")).toBeDefined();
    expect(within(talk()).getByText("The plan")).toBeDefined();
    await pass(60_000);
    expect(sent()).toEqual([]);
    await press("Try again");
    await waitFor(() => expect(sent()).toHaveLength(1));
    await settled();
  });

  it("is given back by a workspace too old for files", async () => {
    native.hubs.set("w", { ...hub.as(), upload: undefined });
    await open();
    await attach("Photos", [photo("a")]);
    await press("Send");
    expect(await within(talk()).findByText("Not sent: This workspace is too old to take pictures and files.")).toBeDefined();
  });

  it("is given back after a day", async () => {
    await open();
    await attach("Photos", [photo("a")]);
    await stands("offline");
    await press("Send");
    await waitFor(() => expect(parcels()).toHaveLength(1));
    close!();
    vi.setSystemTime(Date.now() + 25 * 3_600_000);
    await open();
    await stands("connected");
    expect(await within(await screen.findByRole("log")).findByText("Not sent: It waited for more than a day.")).toBeDefined();
    expect(hub.files.size).toBe(0);
  });

  it("goes with what is said, while the person talks with its agent", async () => {
    await open();
    await box();
    const { startTalking } = await import("./chat");
    await act(async () => void (await startTalking("w/scout")));
    await act(async () => native.talks({ phase: "listening", microphone: "on" }));
    await act(async () => (await import("./nav")).show("chat"));
    const { say, draft } = await import("./chat");
    const { attach: choose } = await import("./attaching");
    native.choosing = { type: "attached", files: [photo("a")], refused: [] };
    await act(async () => {
      await choose("w/scout", "photos");
      draft("w/scout", "This one");
      await say("w/scout");
    });
    expect(native.talk!.messages).toMatchObject([{ text: "This one", files: [{ artifact_id: "w-file-1" }] }]);
    expect(parcels()).toEqual([]);
    expect(sent()).toEqual([]);
  });

  it("isn’t taken for the last thing written when something was written since", async () => {
    const { lastWritten } = await import("./parcels");
    const { outgoing } = await import("./outbox");
    const [early, late] = ["2026-12-26T10:00:00.000Z", "2026-12-26T11:00:00.000Z"];
    const parcel = (at: string): Parcel => ({ id: "p", agent: "scout", text: "", at, files: [] });
    const message = (at: string) => outgoing("scout", "Hi", "m", at);
    expect(lastWritten([parcel(early)], [message(late)])).toBe("m");
    expect(lastWritten([parcel(late)], [message(early)])).toBe("p");
    expect(lastWritten([], [message(early)])).toBe("m");
    expect(lastWritten([parcel(early)], [])).toBe("p");
  });

  it("is counted among what disconnecting its workspace loses", async () => {
    await open();
    await attach("Photos", [photo("a")]);
    await stands("offline");
    await press("Send");
    const { leftWith, useParcels } = await import("./parcels");
    expect(leftWith([], useParcels.getState().w!)).toEqual({ unsent: 1, unsure: 0 });
  });
});

describe("a file in a conversation", () => {
  const has = (id: string, media_type: string, filename: string, size = 1_000, pixels: object = { width: 4, height: 3 }): void => {
    hub.files.set(id, { type: media_type, data: media_type.startsWith("image/") ? PIXEL : "words" });
    hub.keep("scout", { text: "", attachments: [{ artifact_id: id, media_type, filename, size, ...pixels }] });
  };

  it("is shown if it’s a picture, and opened", async () => {
    has("f1", "image/png", "Chart.png");
    has("f2", "application/pdf", "Report.pdf", 2_000_000);
    await open();
    const picture = await within(await screen.findByRole("log")).findByRole("button", { name: "Picture, Chart.png" });
    await waitFor(() => expect(picture.querySelector("img")?.getAttribute("src")).toMatch(/^data:image\/png;base64,/));
    await act(async () => void fireEvent.click(picture));
    await press(/Report\.pdf/);
    expect(native.viewed).toEqual(["Chart.png", "Report.pdf"]);
  });

  it("is opened no more when the person doesn’t wait for it", async () => {
    has("f2", "application/pdf", "Report.pdf", 2_000_000);
    await open();
    native.opensFile = new Promise(() => undefined);
    await act(async () => void fireEvent.click(await screen.findByRole("button", { name: /Report\.pdf/ })));
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: /Tap to stop/ })));
    expect(await screen.findByRole("button", { name: /Report\.pdf.*1\.9 MB/ })).toBeDefined();
    expect(native.viewed).toEqual([]);
  });

  it("isn’t drawn unasked when it has more pixels than the phone can hold, or doesn’t say", async () => {
    has("f1", "image/png", "Vast.png", 90_000, { width: 30_000, height: 30_000 });
    has("f2", "image/png", "Unsaid.png", 90_000, {});
    await open();
    expect(await screen.findByRole("button", { name: /Vast\.png/ })).toBeDefined();
    expect(screen.getByRole("button", { name: /Unsaid\.png/ })).toBeDefined();
    expect(screen.queryByRole("button", { name: /^Picture/ })).toBeNull();
  });

  it("waits to be asked for when it’s big, and says when it’s gone", async () => {
    has("f1", "image/png", "Poster.png", 9_000_000);
    has("f2", "image/png", "Gone.png");
    hub.files.delete("f2");
    await open();
    expect(await screen.findByRole("button", { name: /Poster\.png.*8\.6 MB/ })).toBeDefined();
    expect(await screen.findByRole("button", { name: /^PNG.*Gone\.png|Gone\.png/ })).toBeDefined();
    await waitFor(() => expect(screen.queryByText("Getting the picture…")).toBeNull());
  });
});
