import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HubAccount } from "../chat/types";
import type { Checked, Minted } from "../hub/boardSync";
import type { SyncHub } from "../hub/types";

/** Desk's own file: what outlives a restart. */
const file = vi.hoisted(() => new Map<string, unknown>());
/** What was done, in order. */
const done = vi.hoisted(() => [] as string[]);
/** Whether Desk's file can be read, and written. */
const disk = vi.hoisted(() => ({ read: true, written: true, loading: null as Promise<unknown> | null }));
vi.mock("../restore/boot", () => ({
  deskState: {
    get fileRead() {
      return !disk.loading;
    },
    get loaded() {
      return disk.loading ?? Promise.resolve({});
    },
    get: (k: string) => (disk.read && !disk.loading ? file.get(k) : undefined),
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
  /** This computer's hub given a pasted key: what it does with it. */
  put: (async () => null) as () => Promise<unknown>,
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
    putHub: async () => world.put(),
  }),
  mintSyncToken: (...a: Parameters<typeof mint>) => mint(...a),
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
const { NewTokenDialog } = await import("../board/LinkBoard");
const { KeyAsked } = await import("./KeyAsked");
const { deskKeyKept, turnOf } = await import("./keyRecord");
const { keysMoved, keyWords, resetKeys, useKeyAsk } = await import("./keys");

/** Made up, and built so no scanner takes it for a real one. */
const KEY = ["wfr", "SENTINEL", "0".repeat(16)].join("_");
const home: HubAccount = { id: "home", label: "This computer", url: "http://127.0.0.1:4100", local: true, revision: "h" };
const far: HubAccount = { id: "far", label: "Harbor", url: "https://far.example", local: false, revision: "r1" };
const box: HubAccount = { id: "machine:box", label: "Build box", url: "http://box", local: false, machine: "box", revision: "m" };
const link: SyncHub = { id: "far", name: "Harbor HQ", url: "https://far.example", hasToken: true };

const WORKS: Checked = { ok: true, check: { offered: true } };
const refusing = (paused: object | null, status = 422): Checked => ({ ok: false, error: "no", paused, status }) as unknown as Checked;
/** The record of a key Desk made for this account, once they signed in again. */
const MADE = { by: "desk", person: "sam", spent: false, told: false };
const recorded = () => file.get("hub.key.far");
const REFUSED = refusing({ kind: "noToken" });

const mint = vi.fn<(remote: string, local: string, id: string, name: string) => Promise<Minted>>();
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
  Object.assign(disk, { read: true, written: true, loading: null });
  world.links = [link];
  world.check = () => REFUSED;
  world.person = "sam";
  world.answer = null;
  world.put = async () => null;
  file.set("hub.key.far", MADE);
  warned.mockClear();
  mint.mockReset().mockImplementation(async () => {
    done.push("made");
    world.check = () => WORKS;
    return { kind: "kept", offers: null };
  });
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 503 })));
  restart();
  linkWith(mint, NewTokenDialog);
  useChat.setState({ hubs: [home, far, box], rosterTrouble: {}, me: {} });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("a kept key a workspace refuses", () => {
  it("is replaced once Desk is signed in again, for the same link, at its address and under its name", async () => {
    file.set("hub.key.far", { ...MADE, spent: true, told: true });
    await signInAgain("r2");
    expect(mint.mock.calls).toEqual([["far", "home", "far", "Harbor HQ"]]);
    expect(told()).toBeNull();
  });

  it("is replaced once, whichever hub answers last, and nothing after a restart makes a second", async () => {
    await keysMoved(home);
    expect(mint).toHaveBeenCalledTimes(1);
    expect(recorded()).toEqual({ ...MADE, spent: true });
    world.check = () => REFUSED;
    for (let i = 0; i < 3; i++) {
      restart();
      await keysMoved(home);
      await keysMoved(far);
    }
    expect(mint).toHaveBeenCalledTimes(1);
  });

  it("is left alone while it works, or while that can't be told", async () => {
    const answers: [Checked, boolean][] = [
      [WORKS, true],
      [refusing({ kind: "missing", tools: [] }), true],
      // Also a limit reached, or an answer that makes no sense: not the key.
      [refusing({ kind: "refused", reason: "it is being asked too often" }), false],
      [refusing({ kind: "hubOffline", since: "" }), false],
      [refusing(null, 502), false],
      [refusing(null, 404), false],
    ];
    for (const [answer, works] of answers) {
      restart();
      file.set("hub.key.far", MADE);
      world.check = () => answer;
      await keysMoved(far);
      // Only one seen to work uses up what the sign-in is owed.
      expect(recorded()).toEqual({ ...MADE, spent: works });
    }
    expect(mint).not.toHaveBeenCalled();
    expect(told()).toBeNull();
    world.check = () => REFUSED;
    await keysMoved(far);
    expect(mint).toHaveBeenCalledTimes(1);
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

  it.each([
    ["Desk has no record of", undefined, "Desk doesn’t know who made that key, so it hasn’t replaced it. Make a new key to carry on."],
    ["was seen to work, with no record of who made it", { by: null, person: null, spent: false, told: false }, "Desk doesn’t know who made that key, so it hasn’t replaced it. Make a new key to carry on."],
    ["the person added by hand", { by: "person", person: null, spent: false, told: false }, "You added that key yourself, so Desk hasn’t replaced it. Make a new key to carry on."],
    ["was made for another account", { ...MADE, person: "alex" }, "It was made for another account than the one you’re signed in with there now, so Desk hasn’t replaced it. Make a new key to use this account."],
  ])("isn't replaced without asking when it is one that %s: they're told once", async (_, record, words) => {
    if (record) file.set("hub.key.far", record);
    else file.delete("hub.key.far");
    await keysMoved(far);
    expect(told()).toBe(`Harbor HQ no longer takes the key Desk uses for boards and agents there. ${words}`);
    expect(useDesk.getState().error?.fix?.label).toBe("Make a new key");
    for (let i = 0; i < 2; i++) {
      restart();
      await keysMoved(far);
      expect(told()).toBeNull();
    }
    await signInAgain("r2");
    expect(told()).toContain(words);
    expect(mint).not.toHaveBeenCalled();
  });

  it("stays not known to be Desk's when it is only seen to work", async () => {
    file.clear();
    world.check = () => WORKS;
    await keysMoved(far);
    expect(recorded()).toEqual({ by: null, person: null, spent: true, told: false });
    world.check = () => REFUSED;
    await signInAgain("r2");
    expect(mint).not.toHaveBeenCalled();
  });
});

describe("who made the kept key", () => {
  const ASKED = { talk: { id: "t1", hub: "far", agent: "desk", peer: "quill", state: "open" } };
  const choice = { paired: "far", id: "far", name: "Harbor", url: "https://far.example", kept: null };
  const paste = () => {
    fireEvent.change(document.querySelector('input[type="password"]')!, { target: { value: KEY } });
    fireEvent.submit(screen.getByRole("form"));
  };

  it("is Desk, for one made to allow a talk, and it is replaced after the next sign-in", async () => {
    file.clear();
    useTalks.setState({ lists: { home: [{ ...ASKED.talk, state: "asking" } as never] } });
    world.answer = () => {
      if (!mint.mock.calls.length) throw new HubError(409, "no", undefined, undefined, undefined, undefined, "key_refused");
      return ASKED;
    };
    expect(await decideTalk({ hubId: "home", id: "t1" }, "once")).toBe(true);
    await waitFor(() => expect(recorded()).toEqual({ ...MADE, spent: true }));
    world.check = () => REFUSED;
    await signInAgain("r2");
    expect(mint).toHaveBeenCalledTimes(2);
  });

  it("is Desk, for one the link dialog has made; not known while whose account it is for isn't", async () => {
    for (const [person, record] of [
      ["sam", { ...MADE, spent: true }],
      [null, { by: null, person: null, spent: true, told: false }],
    ] as const) {
      file.clear();
      world.person = person;
      render(<NewTokenDialog choice={choice} onClose={() => undefined} />);
      await waitFor(() => expect(recorded()).toEqual(record));
      cleanup();
    }
  });

  it("is the person, for one they paste, which is never replaced without asking", async () => {
    file.set("hub.key.far", { ...MADE, spent: true });
    let during: unknown;
    world.put = async () => void (during = recorded());
    render(<NewTokenDialog choice={choice} pasted onClose={() => undefined} />);
    paste();
    await waitFor(() => expect(recorded()).toEqual({ by: "person", person: null, spent: true, told: false }));
    // Not Desk's from before it was handed over, whatever stops Desk then.
    expect(during).toMatchObject({ by: null, person: null });
    expect(done).toContain(`written ${JSON.stringify(during)}`);
    await signInAgain("r2");
    expect(mint).not.toHaveBeenCalled();
    expect(told()).toBe(keyWords("key_yours", "Harbor HQ"));
  });

  it("stays as it was when the hub turned the pasted one down, and isn't known when it can't be told", async () => {
    for (const [fails, by] of [
      [new HubError(422, "no"), "desk"],
      [new Error("Load failed"), null],
    ] as const) {
      file.set("hub.key.far", MADE);
      world.put = () => Promise.reject(fails);
      render(<NewTokenDialog choice={choice} pasted onClose={() => undefined} />);
      paste();
      await screen.findByRole("alert");
      expect(recorded()).toMatchObject({ by });
      cleanup();
    }
  });
});

describe("a key the person pastes", () => {
  const choice = { paired: "far", id: "far", name: "Harbor", url: "https://far.example", kept: null };
  const put = vi.fn(async (): Promise<unknown> => null);
  const settled = () => act(async () => new Promise((r) => setTimeout(r, 0)));
  const paste = () => {
    render(<NewTokenDialog choice={choice} pasted onClose={() => undefined} />);
    fireEvent.change(document.querySelector('input[type="password"]')!, { target: { value: KEY } });
    fireEvent.submit(screen.getByRole("form"));
  };
  const THEIRS = { by: "person", person: null, spent: true, told: false };
  beforeEach(() => {
    put.mockReset().mockResolvedValue(null);
    world.put = put;
  });

  it("isn't handed over when Desk can't write that the kept one is no longer its own, and they're told it wasn't kept", async () => {
    disk.written = false;
    paste();
    expect((await screen.findByRole("alert")).textContent).toBe("Desk couldn’t write to its own file on this computer, so it didn’t keep that token. Check the disk has space, then paste it again.");
    expect(put).not.toHaveBeenCalled();
    expect(recorded()).toEqual(MADE);
  });

  it("waits for Desk's file, which may say the kept one is Desk's", async () => {
    let read = () => {};
    disk.loading = new Promise<void>((r) => {
      read = () => {
        disk.loading = null;
        r();
      };
    });
    let during: unknown;
    put.mockImplementation(async () => void (during = recorded()));
    paste();
    await settled();
    expect(put).not.toHaveBeenCalled();
    read();
    await waitFor(() => expect(recorded()).toEqual(THEIRS));
    expect(during).toMatchObject({ by: null });
  });

  it("waits for a key Desk is making by itself, so theirs is the one kept", async () => {
    let made = () => {};
    mint.mockImplementation(() => new Promise((r) => (made = () => r({ kind: "kept", offers: null }))));
    const mending = keysMoved(far);
    await vi.waitFor(() => expect(mint).toHaveBeenCalledTimes(1));
    paste();
    await settled();
    expect(put).not.toHaveBeenCalled();
    made();
    await mending;
    await waitFor(() => expect(recorded()).toEqual(THEIRS));
    expect(put).toHaveBeenCalledTimes(1);
  });

  it("keeps any other from being noted as Desk's until the hub has answered", async () => {
    let answered = () => {};
    put.mockImplementation(() => new Promise((r) => (answered = () => r(null))));
    paste();
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    await deskKeyKept("far", turnOf("far"));
    expect(recorded()).toMatchObject({ by: null });
    answered();
    await waitFor(() => expect(recorded()).toEqual(THEIRS));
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
    expect(told()).toBe(keyWords("key_ended", "Harbor HQ"));
  });

  it("writes the try down before it makes the key", async () => {
    await keysMoved(far);
    expect(done).toEqual(["checked", 'written {"by":"desk","person":"sam","spent":true,"told":false}', "made"]);
  });

  it("isn't made for one that worked under this sign-in and was ended there since, until the next sign-in", async () => {
    world.check = () => WORKS;
    await keysMoved(far);
    world.check = () => REFUSED;
    for (let i = 0; i < 2; i++) {
      restart();
      await keysMoved(far);
      expect(told()).toBe(i ? null : keyWords("key_ended", "Harbor HQ"));
    }
    expect(mint).not.toHaveBeenCalled();
    await signInAgain("r2");
    expect(mint).toHaveBeenCalledTimes(1);
  });

  it("isn't put off by a check from before the person signed in again", async () => {
    let answer = (_: Checked) => {};
    world.check = () => new Promise((r) => (answer = r));
    file.set("hub.key.far", { ...MADE, spent: true });
    const before = keysMoved(far);
    await vi.waitFor(() => expect(done).toEqual(["checked"]));
    const again = signInAgain("r2");
    await new Promise((r) => setTimeout(r, 0));
    world.check = () => REFUSED;
    answer(WORKS);
    await Promise.all([before, again]);
    expect(mint).toHaveBeenCalledTimes(1);
  });

  it("makes none when Desk can't write down that it will, and doesn't say it tried", async () => {
    disk.written = false;
    for (let i = 0; i < 3; i++) {
      restart();
      file.set("hub.key.far", MADE);
      await keysMoved(far);
      expect(told()).toBe(keyWords("key_no_record", "Harbor HQ"));
    }
    expect(mint).not.toHaveBeenCalled();
  });

  it("makes none when Desk's file can't be read, as it can't tell whose the key is", async () => {
    disk.read = false;
    for (let i = 0; i < 3; i++) {
      restart();
      await keysMoved(far);
      expect(told()).toBe(keyWords("key_not_known", "Harbor HQ"));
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
    for (const why of ["key_not_allowed", "key_by_hand", "key_refused_again", "key_not_made"]) {
      expect(keyWords(why, "Harbor")).toMatch(/^Harbor /);
      expect(keyWords(why, "Harbor")).toMatch(/add it here|Make a new key/);
    }
    // Left alone, so not said to have been tried.
    for (const why of ["key_not_known", "key_yours", "key_other_account", "key_ended", "key_no_record"]) {
      expect(keyWords(why, "Harbor")).toMatch(/^Harbor .* Make a new key to /);
      expect(keyWords(why, "Harbor")).not.toMatch(/couldn’t replace|try again/);
    }
  });

  it("sends them to whoever runs the workspace when no agent there lets them in", async () => {
    mint.mockRejectedValue(
      new HubError(502, "Harbor HQ made a token but Desk couldn't keep it: Harbor HQ has no agent that lets you in; ask whoever runs it to let you use one. The board needs a new token."),
    );
    await keysMoved(far);
    expect(told()).toBe(
      "Harbor HQ no longer takes the key Desk uses for boards and agents there, and has no agent that lets you in, so a new key can’t work yet. Ask whoever runs it to let you use one, then make a new key.",
    );
  });

  it("waits its turn behind another problem on screen", async () => {
    mint.mockResolvedValue({ kind: "notAllowed", status: 404, error: "" });
    useDesk.setState({ error: { plain: "Something else." } });
    await keysMoved(far);
    expect(told()).toBe("Something else.");
    useDesk.getState().clearError();
    expect(told()).toBe(keyWords("key_by_hand", "Harbor HQ"));
  });

  it("has the new key made with one press, as theirs to have asked for", async () => {
    file.clear();
    await keysMoved(far);
    expect(mint).not.toHaveBeenCalled();
    render(<KeyAsked />);
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => useDesk.getState().error!.fix!.run!());
    await waitFor(() => expect(mint.mock.calls).toEqual([["far", "home", "far", "Harbor HQ"]]));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(recorded()).toEqual({ ...MADE, spent: true }));
  });

  it("opens where they paste a key, making none, after one Desk made was refused", async () => {
    mint.mockRejectedValue(new HubError(502, "Harbor HQ made a token but Desk couldn't keep it: Harbor HQ refused that token; make a new one there."));
    await keysMoved(far);
    expect(useDesk.getState().error?.fix?.label).toBe("Add a key");
    render(<KeyAsked />);
    act(() => useDesk.getState().error!.fix!.run!());
    expect(useKeyAsk.getState().ask).toMatchObject({ pasted: true, choice: { paired: "far", id: "far", url: "https://far.example" } });
    expect(document.querySelector('input[type="password"]')).not.toBeNull();
    expect(mint).toHaveBeenCalledTimes(1);
  });

  it("never shows, keeps or logs a key, whatever either hub answers", async () => {
    for (const fails of [
      async (): Promise<Minted> => ({ kind: "notAllowed", status: 403, error: `no ${KEY}` }),
      async (): Promise<Minted> => Promise.reject(new HubError(502, `Harbor HQ refused that token ${KEY}`)),
      async (): Promise<Minted> => Promise.reject(new Error(KEY)),
    ]) {
      file.set("hub.key.far", MADE);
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
