import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computer, nobody, session, workspace } from "../dev/data";
import { SharedHub, type Person } from "../dev/hub";
import { StubNative } from "../dev/native";
import { RemoteHub } from "../dev/remote";
import { Pull } from "./Pull";

const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const status = (): string | null => document.querySelector(".pull-said")!.textContent;
const room = (): string => document.querySelector<HTMLElement>(".pull-room")!.style.height;

type At = [x: number, y: number];
const touches = (...at: At[]) => at.map(([clientX, clientY]) => ({ clientX, clientY }));
const down = (el: Element, ...at: At[]) => fireEvent.touchStart(el, { touches: touches(...at) });
/** Whether the page's own scrolling was held back. */
const move = (el: Element, ...at: At[]): boolean => {
  const event = createEvent.touchMove(el, { touches: touches(...at), cancelable: true, bubbles: true });
  fireEvent(el, event);
  return event.defaultPrevented;
};
const up = (el: Element, at: At) => fireEvent.touchEnd(el, { touches: [], changedTouches: touches(at) });

/** One finger down at `from`, through `via`, and up at the last of them. */
const drags = (el: Element, from: At, ...via: At[]): void => {
  down(el, from);
  via.forEach((at) => move(el, at));
  up(el, via.at(-1)!);
};
const pull = (el: Element): void => drags(el, [200, 100], [200, 130], [202, 260]);

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("pulling a page down", () => {
  let release: (isAllRead: boolean) => void;
  const refresh = vi.fn((_asked?: boolean) => new Promise<boolean>((done) => (release = done)));

  const shown = (): HTMLElement => {
    render(
      <main className="screen">
        <Pull refresh={refresh} />
        <p>Words</p>
        <input aria-label="Name" />
        <dialog open>
          <p>A question</p>
        </dialog>
      </main>,
    );
    return screen.getByText("Words");
  };
  beforeEach(() => void refresh.mockClear());

  it("follows the finger, refreshes once let go past the mark, and shows it until all is read", async () => {
    const words = shown();
    down(words, [200, 100]);
    expect(move(words, [200, 103])).toBe(false);
    expect(move(words, [200, 150])).toBe(true);
    expect(parseFloat(room())).toBeGreaterThan(20);
    move(words, [200, 260]);
    expect(refresh).not.toHaveBeenCalled();
    up(words, [200, 260]);
    expect(refresh).toHaveBeenCalledExactlyOnceWith(true);
    await pass(5_000);
    expect(status()).toBe("Refreshing…");
    expect(room()).toBe("56px");
    await act(async () => release(true));
    expect(status()).toBe("Up to date");
    expect(room()).toBe("0px");
  });

  it("never says it’s up to date when something wasn’t read", async () => {
    pull(shown());
    await act(async () => release(false));
    await pass(600);
    expect(status()).toBe("");
    expect(room()).toBe("0px");
  });

  it("is seen for a moment, however fast the reading, and refreshes again after", async () => {
    const words = shown();
    pull(words);
    await act(async () => release(true));
    expect(status()).toBe("Refreshing…");
    pull(words);
    expect(refresh).toHaveBeenCalledTimes(1);
    await pass(600);
    pull(words);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it.each<[string, (words: HTMLElement) => void]>([
    ["too short", (el) => drags(el, [200, 100], [200, 130], [200, 150])],
    ["taken back", (el) => drags(el, [200, 100], [200, 260], [200, 110])],
    ["upwards", (el) => drags(el, [200, 300], [200, 270], [200, 100])],
    ["sideways first", (el) => drags(el, [100, 100], [130, 110], [130, 300])],
    ["from the left edge, which goes back", (el) => drags(el, [10, 100], [12, 130], [12, 300])],
    ["in a field", () => drags(screen.getByLabelText("Name"), [200, 100], [200, 130], [200, 300])],
    ["on a sheet over the page", () => drags(screen.getByText("A question"), [200, 100], [200, 130], [200, 300])],
    [
      "from further down the page",
      (el) => {
        el.closest("main")!.scrollTop = 40;
        drags(el, [200, 100], [200, 130], [200, 300]);
      },
    ],
    [
      "scrolled meanwhile",
      (el) => {
        down(el, [200, 100]);
        el.closest("main")!.scrollTop = 40;
        move(el, [200, 300]);
        up(el, [200, 300]);
      },
    ],
    [
      "with a second finger",
      (el) => {
        down(el, [200, 100]);
        move(el, [200, 260]);
        down(el, [200, 260], [100, 260]);
        move(el, [200, 300], [100, 300]);
        up(el, [200, 300]);
      },
    ],
    [
      "taken over by the iPhone",
      (el) => {
        down(el, [200, 100]);
        move(el, [200, 260]);
        fireEvent.touchCancel(el);
        up(el, [200, 300]);
      },
    ],
  ])("does nothing %s", (_, does) => {
    does(shown());
    expect(refresh).not.toHaveBeenCalled();
    expect(["", "0px"]).toContain(room());
  });

  it("is a button for who can’t pull", async () => {
    shown();
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(refresh).toHaveBeenCalledExactlyOnceWith(true);
    expect(screen.getByRole("status").textContent).toBe("Refreshing…");
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});

describe("a page pulled down", () => {
  let native: StubNative;
  let stop: () => void;

  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
    vi.stubGlobal("ResizeObserver", class {
      observe(): void {}
      disconnect(): void {}
    });
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }));
    native = new StubNative().install();
  });
  afterEach(() => {
    stop();
    vi.unstubAllGlobals();
  });

  const hubOf = (person: Partial<Person> = {}): SharedHub => new SharedHub({ sam: { ...nobody(), ...person } });
  const open = async (page: RegExp): Promise<void> => {
    const [{ App }, { listenToComputers }, { followDesks }, { listenToWorkspaces }] = await Promise.all([import("./App"), import("./computers"), import("./live"), import("./workspaces")]);
    const { restoreTheme } = await import("./theme");
    restoreTheme();
    stop = followDesks();
    await Promise.all([listenToComputers(), listenToWorkspaces()]);
    await act(async () => void render(<App />));
    fireEvent.click(within(await screen.findByRole("navigation")).getByRole("button", { name: page }));
    await pass(100);
    native.asked.length = 0;
  };
  const asked = (): string[] => [...new Set(native.asked.map((a) => `${a.computer} ${a.path.split("?")[0]}`))].sort();
  const title = (name: string) => screen.getByRole("heading", { name });

  it("reads what waits on the person in every place", async () => {
    native.add(computer("mac"), hubOf().as("sam"));
    const works = new RemoteHub("works");
    works.keepsList = true;
    native.hubs.set("works", works.as());
    native.setWorkspaces({ hubs: [workspace("works")] });
    await open(/Needs you/);
    pull(title("Needs you"));
    await pass(600);
    expect(asked()).toEqual(["mac /api/desk/floor", "mac /api/desk/needs-you", "works /api/desk/floor", "works /api/desk/needs-you"]);
    expect(status()).toBe("Up to date");
  });

  it("tries a place again that isn’t reached, and names what couldn’t be read", async () => {
    const hub = hubOf();
    native.add(computer("mac", { name: "Studio" }), hub.as("sam"));
    native.setWorkspaces({ hubs: [workspace("works", { state: "unreachable" })] });
    native.unreached.add("works");
    await open(/Needs you/);
    hub.fails.set("GET /api/desk/floor", { status: 500, body: { error: "down" } });
    pull(title("Needs you"));
    await pass(600);
    expect(native.checked).toContain("works");
    expect(screen.getByText("Studio and Example Works couldn’t be read.")).toBeDefined();
    expect(status()).toBe("");
  });

  it("doesn’t name a place that was removed meanwhile", async () => {
    const hub = hubOf();
    native.add(computer("mac", { name: "Studio" }), hub.as("sam"));
    native.setWorkspaces({ hubs: [workspace("works", { state: "unreachable" })] });
    await open(/Needs you/);
    let release = () => undefined as void;
    hub.holds.set("GET /api/desk/floor", new Promise((done) => (release = done)));
    pull(title("Needs you"));
    act(() => native.setWorkspaces({ hubs: [] }));
    await pass(50);
    await act(async () => release());
    await pass(600);
    expect(screen.queryByText(/couldn’t be read/)).toBeNull();
    expect(status()).toBe("Up to date");
  });

  it("reads the sessions, and never puts back what changed while they were on their way", async () => {
    const hub = hubOf({ sessions: [session("one"), session("two")] });
    native.add(computer("mac"), hub.as("sam"));
    await open(/Sessions/);
    hub.people.sam!.sessions = [session("one"), session("three")];
    pull(title("Sessions"));
    await screen.findByText("three");
    expect(screen.queryByText("two")).toBeNull();
    expect(asked()).toEqual(["mac /api/desk/floor", "mac /api/desk/needs-you", "mac /api/desk/sessions"]);
    await pass(600);
    let release = () => undefined as void;
    hub.holds.set("GET /api/desk/sessions", new Promise((done) => (release = done)));
    pull(title("Sessions"));
    await pass(10);
    act(() => hub.change("sam", () => ({ sessions: [session("four")] })));
    await screen.findByText("four");
    await act(async () => release());
    await pass(600);
    expect(screen.queryByText("three")).toBeNull();
    expect(screen.getByText("four")).toBeDefined();
  });

  it("reads the agents, from the page over the tabs", async () => {
    const hub = hubOf();
    native.add(computer("mac"), hub.as("sam"));
    await open(/Chat/);
    fireEvent.click(await screen.findByRole("button", { name: /Choose an agent/ }));
    await pass(50);
    hub.people.sam!.agents = [...nobody().agents, { id: "juno", name: "Juno", default: false }];
    pull(title("Choose an agent"));
    await waitFor(() => expect(within(document.querySelector<HTMLElement>(".over")!).getByText("Juno")).toBeDefined());
  });

  it("leaves the agents to be scrolled back up by a finger that goes down", async () => {
    native.add(computer("mac"), hubOf().as("sam"));
    await open(/Chat/);
    fireEvent.click(await screen.findByRole("button", { name: /Choose an agent/ }));
    await pass(50);
    native.asked.length = 0;
    document.querySelector(".over")!.scrollTop = 40;
    const at = title("Choose an agent");
    down(at, [200, 100]);
    expect(move(at, [200, 260])).toBe(false);
    up(at, [200, 260]);
    await pass(600);
    expect(asked()).toEqual([]);
  });
});
