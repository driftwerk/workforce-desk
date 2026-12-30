import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HubAccount } from "../chat/types";
import type { Checked, Minted } from "../hub/boardSync";
import type { SyncHub } from "../hub/types";

/** Desk's own file: what outlives a restart. */
const file = vi.hoisted(() => new Map<string, unknown>());
/** What was done, in order. */
const done = vi.hoisted(() => [] as string[]);
/** Whether Desk's file can be read, and written. */
const disk = vi.hoisted(() => ({ read: true, written: true }));
vi.mock("../restore/boot", () => ({
  deskState: {
    fileRead: true,
    loaded: Promise.resolve({}),
    get fileHeld() {
      return disk.read;
    },
    get: (k: string) => file.get(k),
    set: (k: string, v: unknown) => void file.set(k, v),
    remove: (k: string) => void file.delete(k),
    setWritten: async (k: string, v: unknown) => {
      if (!disk.written) throw new Error("disk full");
      file.set(k, v);
      done.push(`written ${JSON.stringify(v)}`);
    },
  },
}));

/** This computer's hub, and the workspace a key is tried on. */
const world = vi.hoisted(() => ({
  links: [] as SyncHub[],
  /** What trying the kept key says. */
  check: null as unknown as () => Checked | Promise<Checked>,
  /** Who Desk is there; null: its sign-in doesn't work. */
  person: "sam" as string | null,
  /** What this computer's hub answers to anything else. */
  answer: null as (() => unknown) | null,
}));
vi.mock("../hub/boardSync", async (original) => ({
  ...(await original<typeof import("../hub/boardSync")>()),
  boardSyncOf: () => ({
    hubs: async () => world.links,
    check: async () => {
      done.push("checked");
      return world.check();
    },
  }),
}));
vi.mock("../platform", async (original) => ({ ...(await original<typeof import("../platform")>()), hubAccounts: vi.fn(async () => []) }));

const { HubError } = await import("../hub/client");
vi.mock("../hub/client", async (original) => {
  const real = await original<typeof import("../hub/client")>();
  return {
    ...real,
    hubCall: vi.fn(async (_hub: unknown, _method: string, path: string) => {
      if (path === "/api/me" && world.person) return { id: world.person };
      if (path !== "/api/me" && world.answer) return world.answer();
      throw new real.HubError(401, "unauthorized");
    }),
  };
});

const { hubAccounts } = await import("../platform");
const { useChat } = await import("../chat/store");
const { useDesk } = await import("../hub/store");
const { savePairedHub } = await import("../hubs/PairHub");
const { decideTalk, linkWith, resetTalks, useTalks } = await import("./store");
const { KeyAsked } = await import("./KeyAsked");
const { keysMoved, keyWords, resetKeys, useKeyAsk } = await import("./keys");

const KEY = "wfr_SENTINEL_0123456789abcdef";
const home: HubAccount = { id: "home", label: "This computer", url: "http://127.0.0.1:4100", local: true, revision: "h" };
const far: HubAccount = { id: "far", label: "Harbor", url: "https://far.example", local: false, revision: "r1" };
const box: HubAccount = { id: "machine:box", label: "Build box", url: "http://box", local: false, machine: "box", revision: "m" };
const link: SyncHub = { id: "far", name: "Harbor HQ", url: "https://far.example", hasToken: true };

const WORKS: Checked = { ok: true, check: { offered: true } };
const refusing = (paused: object | null, status = 422): Checked => ({ ok: false, error: "no", paused, status }) as unknown as Checked;
const REFUSED = refusing({ kind: "noToken" });

const mint = vi.fn<(remote: string, local: string, id: string, name: string) => Promise<Minted>>();
/** The dialog, as the main window has it: a press keeps a key. */
const Dialog = ({ why, pasted, onKept, onClose }: { why: string; pasted: boolean; onKept: () => void; onClose: () => void }) => (
  <div role="dialog" data-pasted={pasted}>
    <p>{why}</p>
    <button
      type="button"
      onClick={() => {
        onKept();
        onClose();
      }}
    >
      Keep it
    </button>
  </div>
);

/** Desk closed and opened again, signed in as it was. */
const restart = () => {
  resetKeys();
  resetTalks();
  useDesk.setState({ error: null });
};
/** Signed in to the workspace again, through the pairing dialog's own end. */
const signInAgain = async (revision: string) => {
  const hubs = useChat.getState().hubs.map((h) => (h.id === "far" ? { ...h, revision } : h));
  vi.mocked(hubAccounts).mockResolvedValue(hubs);
  await savePairedHub("far");
  await keysMoved(hubs.find((h) => h.id === "far")!);
};
const told = () => useDesk.getState().error?.plain ?? null;

const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);

beforeEach(() => {
  file.clear();
  done.length = 0;
  Object.assign(disk, { read: true, written: true });
  world.links = [link];
  world.check = () => REFUSED;
  world.person = "sam";
  world.answer = null;
  warned.mockClear();
  mint.mockReset().mockImplementation(async () => {
    done.push("made");
    world.check = () => WORKS;
    return { kind: "kept", offers: null };
  });
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 503 })));
  restart();
  linkWith(mint, Dialog);
  useChat.setState({ hubs: [home, far, box], rosterTrouble: {}, me: {} });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("a kept key a workspace refuses", () => {
  it("is replaced once Desk is signed in again, for the same link, at its address and under its name", async () => {
    file.set("hub.key.far", { spent: true, told: true, person: "sam" });
    await signInAgain("r2");
    expect(mint.mock.calls).toEqual([["far", "home", "far", "Harbor HQ"]]);
    expect(told()).toBeNull();
  });

  it("is replaced for someone who signed in before Desk could do this, whichever hub answers last", async () => {
    await keysMoved(home);
    expect(mint).toHaveBeenCalledTimes(1);
  });

  it("is left alone while it works, or while that can't be told", async () => {
    for (const answer of [WORKS, refusing({ kind: "missing", tools: [] }), refusing({ kind: "refused", reason: "that token isn’t one for Desk" }), refusing({ kind: "hubOffline", since: "" }), refusing(null, 502), refusing(null, 404)]) {
      restart();
      world.check = () => answer;
      await keysMoved(far);
    }
    expect(done.filter((d) => d === "checked")).toHaveLength(6);
    expect(mint).not.toHaveBeenCalled();
    expect(told()).toBeNull();
  });

  it("waits for a sign-in that works, and is replaced then", async () => {
    world.person = null;
    await keysMoved(far);
    expect(mint).not.toHaveBeenCalled();
    world.person = "sam";
    await keysMoved(far);
    expect(mint).toHaveBeenCalledTimes(1);
  });

  it("makes no link: none kept, one without a key, one to another address, or one let go of meanwhile", async () => {
    for (const links of [[], [{ ...link, hasToken: false }], [{ ...link, url: "https://other.example" }], [{ ...link, url: "https://far.example:8443" }]]) {
      restart();
      world.links = links;
      await keysMoved(far);
    }
    expect(done).toEqual([]);
    world.links = [link];
    world.check = () => {
      world.links = [];
      return REFUSED;
    };
    await keysMoved(far);
    expect(mint).not.toHaveBeenCalled();
  });

  it("is replaced by the main window alone, and never on a machine", async () => {
    await keysMoved(box);
    expect(done).toEqual([]);
    vi.resetModules();
    const elsewhere = await import("./keys");
    const { useChat: chat } = await import("../chat/store");
    chat.setState({ hubs: [home, far] });
    await elsewhere.keysMoved(far);
    expect(done).toEqual([]);
    expect(mint).not.toHaveBeenCalled();
  });

  it("isn't replaced for another account than it was for", async () => {
    file.set("hub.key.far", { spent: false, told: false, person: "alex" });
    await keysMoved(far);
    expect(mint).not.toHaveBeenCalled();
    expect(told()).toBe(
      "Harbor HQ no longer takes the key Desk uses for boards and agents there. You’re signed in there with another account now, so Desk didn’t make a new one. Add a key to use this account.",
    );
  });
});

describe("replacing a key can't loop", () => {
  const failures: [string, () => Promise<Minted>][] = [
    ["the workspace refuses to make one", async () => ({ kind: "notAllowed", status: 403, error: "not here" })],
    ["the workspace refuses the new one", async () => Promise.reject(new HubError(502, "Harbor HQ made a token but Desk couldn't keep it: Harbor HQ refused that token; make a new one there. The board needs a new token."))],
    ["the workspace stops answering", async () => Promise.reject(new HubError(502, "Couldn't reach the workspace: timed out"))],
  ];
  for (const [name, fails] of failures)
    it(`when ${name}: one try, none on another link or restart, and one more for each sign-in`, async () => {
      mint.mockImplementation(fails);
      for (let i = 0; i < 3; i++) await keysMoved(far);
      expect(mint).toHaveBeenCalledTimes(1);
      for (let i = 0; i < 3; i++) {
        restart();
        await keysMoved(home);
        await keysMoved(far);
      }
      expect(mint).toHaveBeenCalledTimes(1);
      for (const [i, revision] of ["r2", "r3"].entries()) {
        await signInAgain(revision);
        await keysMoved({ ...far, revision });
        restart();
        await keysMoved({ ...far, revision });
        expect(mint).toHaveBeenCalledTimes(2 + i);
      }
    });

  it("makes no other when the one it made is refused later, and says so", async () => {
    await keysMoved(far);
    expect(mint).toHaveBeenCalledTimes(1);
    world.check = () => REFUSED;
    restart();
    await keysMoved(far);
    expect(mint).toHaveBeenCalledTimes(1);
    expect(told()).toBe(keyWords("", "Harbor HQ"));
  });

  it("writes the try down before it makes the key", async () => {
    await keysMoved(far);
    expect(done).toEqual(["checked", 'written {"spent":true,"told":false,"person":"sam"}', "made"]);
  });

  it("isn't made for one that worked under this sign-in and was ended there since, until the next sign-in", async () => {
    world.check = () => WORKS;
    await keysMoved(far);
    world.check = () => REFUSED;
    for (let i = 0; i < 2; i++) {
      restart();
      await keysMoved(far);
      expect(told()).toBe(i ? null : keyWords("", "Harbor HQ"));
    }
    expect(mint).not.toHaveBeenCalled();
    await signInAgain("r2");
    expect(mint).toHaveBeenCalledTimes(1);
  });

  it("isn't put off by a check from before the person signed in again", async () => {
    let answer = (_: Checked) => {};
    world.check = () => new Promise((r) => (answer = r));
    file.set("hub.key.far", { spent: true, told: false, person: "sam" });
    const before = keysMoved(far);
    await vi.waitFor(() => expect(done).toEqual(["checked"]));
    const again = signInAgain("r2");
    await new Promise((r) => setTimeout(r, 0));
    world.check = () => REFUSED;
    answer(WORKS);
    await Promise.all([before, again]);
    expect(mint).toHaveBeenCalledTimes(1);
  });

  it.each([{ read: false }, { written: false }])("makes none when Desk can't keep count of it: %o", async (broken) => {
    Object.assign(disk, broken);
    for (let i = 0; i < 3; i++) {
      restart();
      file.clear();
      await keysMoved(far);
      expect(told()).toBe(keyWords("", "Harbor HQ"));
    }
    expect(mint).not.toHaveBeenCalled();
  });

  it("shares one new key with an answer of yours given meanwhile", async () => {
    useTalks.setState({ lists: { home: [{ id: "t1", hub: "far", agent: "desk", peer: "quill", state: "asking" } as never] } });
    let refused = true;
    let checked = () => {};
    world.check = () => new Promise((r) => (checked = () => r(REFUSED)));
    mint.mockImplementation(async () => {
      refused = false;
      return { kind: "kept", offers: null };
    });
    world.answer = () => {
      if (refused) throw new HubError(409, "no", undefined, undefined, undefined, undefined, "key_refused");
      return { talk: { id: "t1", hub: "far", agent: "desk", peer: "quill", state: "open" } };
    };
    const mending = keysMoved(far);
    await vi.waitFor(() => expect(done).toEqual(["checked"]));
    const answer = decideTalk({ hubId: "home", id: "t1" }, "once");
    await new Promise((r) => setTimeout(r, 0));
    checked();
    await mending;
    expect(await answer).toBe(true);
    expect(mint).toHaveBeenCalledTimes(1);
  });
});

describe("what the person is told of a key Desk can't replace", () => {
  it("names the workspace, says what to do, and says it once", async () => {
    mint.mockResolvedValue({ kind: "notAllowed", status: 403, error: "not here" });
    await keysMoved(far);
    expect(told()).toBe(
      "Harbor HQ no longer takes the key Desk uses for boards and agents there, and doesn’t let Desk make a new one. Ask an administrator there to allow it, or make a key there and add it here.",
    );
    for (let i = 0; i < 2; i++) {
      restart();
      await keysMoved(far);
      expect(told()).toBeNull();
    }
  });

  it("has words with a next step for every reason", () => {
    for (const why of ["key_not_allowed", "key_by_hand", "key_refused_again", "key_other_account", "key_not_made"]) {
      expect(keyWords(why, "Harbor")).toMatch(/^Harbor /);
      expect(keyWords(why, "Harbor")).toMatch(/[Aa]dd (?:it here|a key)/);
    }
  });

  it("waits its turn behind another problem on screen", async () => {
    mint.mockResolvedValue({ kind: "notAllowed", status: 404, error: "" });
    useDesk.setState({ error: { plain: "Something else." } });
    await keysMoved(far);
    expect(told()).toBe("Something else.");
    useDesk.getState().clearError();
    expect(told()).toBe(keyWords("key_by_hand", "Harbor HQ"));
  });

  it("opens where they add a key, and has none made after one Desk made was refused", async () => {
    mint.mockRejectedValue(new HubError(502, "Harbor HQ made a token but Desk couldn't keep it: Harbor HQ refused that token; make a new one there."));
    await keysMoved(far);
    render(<KeyAsked />);
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => useDesk.getState().error!.fix!.run!());
    expect(screen.getByRole("dialog").dataset.pasted).toBe("true");
    expect(useKeyAsk.getState().ask?.choice).toMatchObject({ paired: "far", id: "far", url: "https://far.example" });
    fireEvent.click(screen.getByRole("button", { name: "Keep it" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(file.get("hub.key.far")).toEqual({ spent: true, told: false, person: "sam" });
  });

  it("never shows, keeps or logs a key, whatever either hub answers", async () => {
    for (const fails of [
      async (): Promise<Minted> => ({ kind: "notAllowed", status: 403, error: `no ${KEY}` }),
      async (): Promise<Minted> => Promise.reject(new HubError(502, `Harbor HQ refused that token ${KEY}`)),
      async (): Promise<Minted> => Promise.reject(new Error(KEY)),
    ]) {
      file.clear();
      restart();
      mint.mockImplementation(fails);
      await keysMoved(far);
      expect(told()).not.toBeNull();
      const shown = JSON.stringify([useDesk.getState().error, [...file], warned.mock.calls.map((c) => c.map(String))]);
      expect(shown.includes("SENTINEL")).toBe(false);
    }
    expect(warned).toHaveBeenCalledTimes(3);
  });
});
