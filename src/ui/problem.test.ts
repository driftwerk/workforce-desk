import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeskHub, hubCall, HubError } from "../hub/client";
import { useDesk } from "../hub/store";
import { useUi } from "../shell/ui";
import { plainError } from "./plainError";
import { useChat } from "../chat/store";
import type { HubAccount } from "../chat/types";
import { answeredBy } from "../hub/transport";
import { explain, readable, setSessionOpener, setSettingsOpener, setStarter } from "./problem";

const j = (...p: string[]): string => p.join("");
const INTERNAL = /\bhub\b|desk-hubd|\b[45]\d\d\b|\[[a-z_.]+\]|[{}`]/i;

beforeEach(() => {
  useUi.setState({ settings: null });
  setStarter(null);
});
afterEach(() => setStarter(null));

describe("explain: hub refusals", () => {
  it("a 401 that doesn't say whose it is claims no workspace is signed out", () => {
    const p = explain(new HubError(401, "unauthorized"));
    expect(p.plain).toBe("Desk wasn’t allowed to do that.");
    expect(p.fix).toMatchObject({ label: "Ask Desk to fix it", ask: true });
    expect(p.details).toBe("unauthorized");
  });

  it("403 is no dead end: it hands the problem to Desk", () => {
    const p = explain(new HubError(403, "forbidden: browser.use"));
    expect(p.plain).toBe("Desk wasn’t allowed to do that.");
    expect(p.fix).toMatchObject({ label: "Ask Desk to fix it", ask: true });
    expect(p.details).toBe("forbidden: browser.use");
  });

  it("5xx offers Retry when the caller can, else Ask Desk", () => {
    const retry = vi.fn();
    const p = explain(new HubError(500, "pg: connection reset"), { retry });
    expect(p.plain).toBe("Something broke while Desk was doing that.");
    expect(p.fix?.label).toBe("Retry");
    p.fix?.run?.();
    expect(retry).toHaveBeenCalled();
    expect(explain(new HubError(503, "x")).fix?.ask).toBe(true);
  });

  it("429 and 408 say Desk was asked for too much, and offer Retry", () => {
    expect(explain(new HubError(429, "slow down"), { retry: () => {} }).fix?.label).toBe("Retry");
  });

  it("404 says it's gone, with the raw text under details", () => {
    const p = explain(new HubError(404, "no such session s-1"));
    expect(p.plain).toBe("That isn’t there any more.");
    expect(p.details).toBe("no such session s-1");
  });

  it("keeps a readable 4xx as the headline", () => {
    expect(explain(new HubError(409, "That ticket changed while this was being done; look at it again.")).plain).toBe(
      "That ticket changed while this was being done; look at it again.",
    );
  });

  it("403 without a Desk agent still has a real next step", () => {
    const f = explain(new HubError(403, "forbidden")).fix!;
    expect(f.alt?.label).toBe("Open settings");
    f.alt?.run?.();
    expect(useUi.getState().settings).toBe("computer");
  });

  it("says workspaces for hubs", () => {
    expect(explain(new HubError(400, "None of the hubs answered.")).plain).toBe("None of the workspaces answered.");
  });

  it("never shows the hub's developer text as the headline", () => {
    const p = explain(new HubError(400, 'the body is {"fields": {name: value}}'));
    expect(p.plain).toBe("Desk couldn’t do that.");
    expect(p.details).toBe('the body is {"fields": {name: value}}');
    expect(p.fix?.ask).toBe(true);
  });

  it("calls the hub Desk when only the word is internal", () => {
    const p = explain(new HubError(400, "The hub is busy."));
    expect(p.plain).toBe("Desk is busy.");
    expect(p.details).toBe("The hub is busy.");
  });
});

describe("a grid's window opens Settings in the main window", () => {
  it("through the registered opener", () => {
    const open = vi.fn();
    setSettingsOpener(open);
    explain("Claude sign-in ended without a token.").fix?.run?.();
    expect(open).toHaveBeenCalledWith("providers");
    setSettingsOpener(null);
  });
  it("shows the raw text as it is: it's the person's own machine", () => {
    const p = explain(new HubError(500, j("upstream said Authoriz", "ation: Bea", "rer q1w2e3r4t5y6")));
    expect(p.details).toBe(j("upstream said Authoriz", "ation: Bea", "rer q1w2e3r4t5y6"));
  });
});

describe("explain: reaching Desk's own helper", () => {
  it("offers Start it when this computer's helper is down and the app can start it", () => {
    const start = vi.fn();
    setStarter(start);
    const p = explain(new TypeError("Failed to fetch"), { localDown: true });
    expect(p.plain).toBe("Desk can’t reach your agents right now.");
    expect(p.fix?.label).toBe("Start it");
    p.fix?.run?.();
    expect(start).toHaveBeenCalled();
  });

  it("falls back to Ask Desk where nothing can start it (a grid window)", () => {
    expect(explain(new TypeError("x"), { localDown: true }).fix?.ask).toBe(true);
  });

  it("offers Retry when the helper is up", () => {
    expect(explain(new TypeError("x"), { retry: () => {} }).fix?.label).toBe("Retry");
  });

  it("knows the broker's and the helper's own words", () => {
    setStarter(() => {});
    const p = explain("This computer's hub isn't running yet.");
    expect(p.plain).toBe("Desk’s helper on this computer isn’t running.");
    expect(p.fix?.label).toBe("Start it");
  });
});

describe("explain: the app's own texts", () => {
  it("sign-in that ended without a token: Sign in again at Providers, the CLI tail in details", () => {
    const raw = "Claude sign-in ended without a token. Error: browser closed\nTry again";
    const p = explain(raw);
    expect(p.plain).toBe("Claude sign-in didn’t finish.");
    expect(p.fix?.label).toBe("Sign in again");
    p.fix?.run?.();
    expect(useUi.getState().settings).toBe("providers");
    expect(p.details).toBe(raw);
  });

  it("ChatGPT sign-in", () => {
    expect(explain("ChatGPT sign-in didn't finish.").plain).toBe("ChatGPT sign-in didn’t finish.");
  });

  it("session start: not a folder, branch taken, git's stderr", () => {
    expect(explain(new HubError(400, "/Users/me/x is not a folder")).plain).toBe("That isn’t a folder Desk can open.");
    expect(explain(new HubError(409, "a branch called fix-1 already exists")).plain).toBe("A branch called fix-1 already exists. Pick another name.");
    const git = explain(new HubError(500, "git worktree add /tmp/w: fatal: 'main' is already checked out"));
    expect(git.details).toContain("fatal:");
    const plain = explain(new Error("git worktree add /tmp/w: fatal: 'main' is already checked out"));
    expect(plain.plain).toBe("Desk couldn’t set up a separate copy of the project to work in.");
    expect(plain.fix?.ask).toBe(true);
  });

  it("an unknown multi-line error is a generic headline with the text in details", () => {
    const p = explain(new Error("boom\n  at x (a.js:1:2)"), { retry: () => {} });
    expect(p.plain).toBe("Desk couldn’t finish that.");
    expect(p.fix?.label).toBe("Retry");
    expect(p.details).toBe("boom\n  at x (a.js:1:2)");
  });

  it("carries what Desk was doing, for the agent", () => {
    expect(explain(new HubError(500, "x"), { what: "starting a session" }).what).toBe("starting a session");
  });
});

describe("no internal term reaches a headline", () => {
  const samples: unknown[] = [
    new HubError(400, "desk-hubd: bad [desk.memory] key"),
    new HubError(502, "upstream 502"),
    new HubError(400, "unknown field `name`"),
    "This computer's hub isn't running yet.",
    "This hub doesn’t have that yet.",
    new Error("request failed with status 418"),
    new Error("invalid_request_error"),
    new TypeError("x"),
    new HubError(400, "set desk.memory.retain_days in the config"),
    new HubError(400, "cannot read /Users/me/.desk/state.json"),
    new HubError(400, "C:\\Users\\me\\x is gone"),
    new HubError(400, "none of the hubs answered"),
  ];
  it.each(samples.map((s, i) => [i, s] as const))("sample %i", (_i, e) => {
    expect(explain(e).plain).not.toMatch(INTERNAL);
  });
  it("plainError is the headline", () => {
    expect(plainError(new HubError(403, "x"))).toBe("Desk wasn’t allowed to do that.");
  });
  it("readable rejects machinery", () => {
    expect(readable("Desk is busy.")).toBe(true);
    expect(readable("the hub said 500")).toBe(false);
  });
});

describe("the store's fail", () => {
  it("keeps a Problem, marking the helper down when it is", () => {
    useDesk.setState({ connected: false, error: null });
    setStarter(() => {});
    useDesk.getState().fail(new TypeError("Failed to fetch"));
    expect(useDesk.getState().error?.fix?.label).toBe("Start it");
    useDesk.getState().clearError();
    expect(useDesk.getState().error).toBeNull();
  });
});

describe("plainError keeps the raw text where there is no Details", () => {
  it("appends it, on one line, to the generic headline", () => {
    expect(plainError(new Error("boom\n  at x"))).toBe("Desk couldn’t finish that. (boom at x)");
    expect(plainError(new HubError(400, "the body is {x}"))).toBe("Desk couldn’t do that. (the body is {x})");
  });
  it("leaves a specific headline alone", () => {
    expect(plainError(new HubError(404, "no such session"))).toBe("That isn’t there any more.");
  });
});

describe("inline errors past what they show", () => {
  it("keep the whole text for Copy details", async () => {
    const { fullDetailsOf } = await import("./plainError");
    const long = `boom ${"x".repeat(600)}\nsecond line`;
    const said = plainError(new Error(long));
    expect(said.length).toBeLessThan(500);
    expect(fullDetailsOf(said)).toBe(long);
    expect(fullDetailsOf(plainError(new Error("boom\nshort")))).toBeNull();
  });
});

describe("a key the provider refused", () => {
  it("is shown in the hub's own words, which already say the fix", async () => {
    const { HubError, KEY_REFUSED } = await import("../hub/client");
    const said = "Anthropic didn't accept that key. Check it was copied whole, or make a new one: create a key at console.anthropic.com under API keys.";
    const p = explain(new HubError(400, said, KEY_REFUSED), { what: "saving the key" });
    expect(p.plain).toBe(said);
    expect(p.details).toBeUndefined();
    // Without the mark, the same words are treated as any refusal.
    expect(explain(new HubError(400, said)).plain).not.toBe(said);
  });
});

describe("a worktree another session holds", () => {
  it("says so plainly, and opens the session the hub names", async () => {
    const { HubError, WORKTREE_TAKEN } = await import("../hub/client");
    const said = "/dev/crm/.worktrees/man-515 is in use: MAN-515 still runs in it";
    const opened: string[] = [];
    setSessionOpener((id) => (id === "s-515" ? () => opened.push(id) : null));
    try {
      const p = explain(new HubError(409, said, WORKTREE_TAKEN, undefined, "s-515"), { what: "starting a session" });
      expect(p.plain).toBe("That branch’s copy is in use by another session.");
      expect(p.details).toBe(said);
      expect(p.fix?.label).toBe("Open that session");
      p.fix?.run?.();
      expect(opened).toEqual(["s-515"]);
      // Named, but not a session Desk lists: Desk is asked.
      const gone = explain(new HubError(409, said, WORKTREE_TAKEN, undefined, "s-9"));
      expect(gone.plain).toBe("That branch’s copy is in use by another session.");
      expect(gone.fix?.ask).toBe(true);
    } finally {
      setSessionOpener(null);
    }
  });

  it("says something else is in the folder when no session holds it", async () => {
    const { HubError, WORKTREE_TAKEN } = await import("../hub/client");
    const folder = "/dev/crm/.worktrees/man-9 is there already on main, not man-9: move it away";
    const q = explain(new HubError(409, folder, WORKTREE_TAKEN));
    expect(q.plain).toBe("Something else is in that branch’s folder.");
    expect(q.details).toBe(folder);
    expect(q.fix?.ask).toBe(true);
  });

  it("keeps which of a refusal's reasons the hub names", async () => {
    const { refusal } = await import("../hub/client");
    const body = { error: "talks_not_offered", reason: "needs_updating", said: "That hub needs updating." };
    const refused = await refusal(new Response(JSON.stringify(body), { status: 409 }));
    expect([refused.message, refused.reason]).toEqual(["That hub needs updating.", "needs_updating"]);
    expect((await refusal(new Response(JSON.stringify({ error: "x", reason: 3 }), { status: 409 }))).reason).toBeUndefined();
  });

  it("is read from the hub's refusal with its holder", async () => {
    const { refusal, WORKTREE_TAKEN } = await import("../hub/client");
    const res = new Response(JSON.stringify({ error: "in use", code: WORKTREE_TAKEN, holder: "s-1" }), { status: 409 });
    const e = await refusal(res);
    expect([e.code, e.holder]).toEqual([WORKTREE_TAKEN, "s-1"]);
    const none = await refusal(new Response(JSON.stringify({ error: "a folder", code: WORKTREE_TAKEN, holder: null }), { status: 409 }));
    expect(none.holder).toBeUndefined();
  });
});

describe("explain: a hub that turns Desk away", () => {
  const home: HubAccount = { id: "local", label: "This computer", url: "http://127.0.0.1:4100", local: true, revision: "a" };
  const acme: HubAccount = { id: "acme", label: "Acme Hub", url: "https://acme.example.com", local: false, revision: "b" };
  const beta: HubAccount = { id: "beta", label: "beta.example.com", url: "https://beta.example.com", local: false, revision: "c" };
  const box: HubAccount = { id: "machine:box", label: "Build box", url: "http://box", local: false, machine: "box", revision: "d" };
  const no = () => new Response(JSON.stringify({ error: "not allowed" }), { status: 401, headers: { "content-type": "application/json" } });
  /** What asking `hub` for `path` throws, through the page's own way there. */
  const refusedBy = (hub: HubAccount, method: string, path: string): Promise<unknown> => hubCall(hub, method, path).then(() => null, (e: unknown) => e);

  /** Whether each workspace still lists its agents. */
  let lists: Record<string, number>;
  const refreshRoster = useChat.getState().refreshRoster;
  /** Each test begins long after the sign-ins were last read. */
  let clock = Date.now();
  const later = () => vi.spyOn(Date, "now").mockReturnValue((clock += 60_000));
  const reads = () => vi.mocked(fetch).mock.calls.filter(([u]) => String(u) === "https://acme.example.com/api/agents").length;
  beforeEach(() => {
    lists = {};
    later();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (u: URL | string) => {
        const url = new URL(u);
        if (url.pathname !== "/api/agents") return no();
        const status = lists[url.host] ?? 200;
        return new Response(JSON.stringify({ agents: [] }), { status, headers: { "content-type": "application/json" } });
      }),
    );
    useChat.setState({ hubs: [home, acme, beta, box], roster: [], rosterErrors: {}, rosterTrouble: {}, refreshRoster });
    useDesk.setState({ error: null });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    useChat.setState({ hubs: [], rosterTrouble: {}, rosterErrors: {} });
    useDesk.setState({ error: null });
  });

  it("names the workspace whose sign-in has ended, however its name reads", async () => {
    lists = { "acme.example.com": 401, "beta.example.com": 401 };
    for (const [hub, plain] of [
      [acme, "You’re signed out of Acme Hub."],
      [beta, "You’re signed out of beta.example.com."],
    ] as const) {
      useUi.setState({ settings: null });
      const p = explain(await refusedBy(hub, "GET", "/api/desk/library"));
      expect(p.plain).toBe(plain);
      expect(p.fix?.label).toBe("Sign in again");
      p.fix?.run?.();
      expect(useUi.getState().settings).toBe("hubs");
    }
  });

  it("says what a workspace refused, never that you're signed out, while its sign-in works", async () => {
    const read = explain(await refusedBy(acme, "GET", "/api/monitors/sort-rules?owner=SENTINEL"));
    expect(read.plain).toBe("Acme Hub wouldn’t show Desk mail sorting.");
    expect(read.details).toBe("GET /api/monitors/sort-rules: not allowed");
    expect(explain(await refusedBy(beta, "POST", "/api/desk/rooms")).plain).toBe("beta.example.com wouldn’t let Desk change rooms.");
    const retry = vi.fn();
    const told = explain(await refusedBy(acme, "GET", "/api/x"), { what: "reading its rules", retry });
    expect(told.plain).toBe("Acme Hub refused this: reading its rules.");
    expect(told.fix).toMatchObject({ label: "Retry", run: retry });
    for (const p of [read, told]) p.fix?.run?.();
    expect(useUi.getState().settings).not.toBe("hubs");
  });

  it("never takes a refusal by this computer's own hub, or a machine's, for a workspace signed out", async () => {
    // Even where Settings would call the sign-in there ended.
    useChat.setState({ rosterTrouble: { local: "signedOut", "machine:box": "signedOut" } });
    const admin = (id: string) =>
      answeredBy({ id }, {
        fetch: async () => no(),
        socket: () => {
          throw new Error("no socket here");
        },
      });
    const refusals = [
      await refusedBy(home, "GET", "/api/desk/sync-hubs"),
      await refusedBy(box, "GET", "/api/desk/sessions"),
      await new DeskHub(admin("local")).rooms().catch((e: unknown) => e),
      await new DeskHub(admin("machine:box")).rooms().catch((e: unknown) => e),
    ];
    expect(refusals.map((e) => explain(e).plain)).toEqual([
      "This computer wouldn’t show Desk boards.",
      "Build box wouldn’t show Desk sessions.",
      "This computer wouldn’t show Desk rooms.",
      "Build box wouldn’t show Desk rooms.",
    ]);
    for (const e of refusals) {
      const { fix } = explain(e);
      expect(fix?.label).not.toBe("Sign in again");
      fix?.alt?.run?.();
      expect(useUi.getState().settings).not.toBe("hubs");
    }
  });

  it("reads whether the sign-in works as Settings does, so what is shown agrees with it", async () => {
    lists["acme.example.com"] = 401;
    useDesk.getState().fail(await refusedBy(acme, "GET", "/api/desk/library"));
    expect(useDesk.getState().error?.plain).toBe("You’re signed out of Acme Hub.");
    expect(useChat.getState().rosterTrouble.acme).toBe("signedOut");

    later();
    lists["acme.example.com"] = 200;
    useDesk.getState().fail(await refusedBy(acme, "GET", "/api/desk/library"));
    expect(useDesk.getState().error?.plain).toBe("Acme Hub wouldn’t show Desk the Library.");
    expect(useChat.getState().rosterTrouble.acme).toBeUndefined();
  });

  it("says it inline too the first time, though the sign-in had just been read as working", async () => {
    lists["acme.example.com"] = 401;
    expect(plainError(await refusedBy(acme, "GET", "/api/desk/library"))).toBe("You’re signed out of Acme Hub.");
  });

  it("reads the sign-ins once for a burst of refusals, not after each, nor for its own refusal or who you are", async () => {
    lists["acme.example.com"] = 401;
    await refusedBy(acme, "GET", "/api/me");
    expect(reads()).toBe(0);
    await Promise.all(Array.from({ length: 5 }, () => refusedBy(acme, "GET", "/api/desk/library")));
    await refusedBy(acme, "GET", "/api/desk/library");
    expect(reads()).toBe(1);
    later();
    await refusedBy(acme, "GET", "/api/desk/library");
    expect(reads()).toBe(2);
  });

  it("isn't set off again by what a slow read of its own has asked for", async () => {
    let began = 0;
    let end = () => {};
    useChat.setState({
      refreshRoster: () => {
        began += 1;
        return new Promise<void>((done) => (end = () => done()));
      },
    });
    const first = refusedBy(acme, "GET", "/api/desk/library");
    await vi.waitFor(() => expect(began).toBe(1));
    // Longer than a read is taken as fresh for.
    later();
    end();
    await first;
    // The list just read has its threads asked for, which are refused.
    await refusedBy(acme, "GET", "/api/desk/library");
    expect(began).toBe(1);
    later();
    const next = refusedBy(acme, "GET", "/api/desk/library");
    await vi.waitFor(() => expect(began).toBe(2));
    end();
    await next;
  });

  it("doesn't hold a refusal up for a read that takes long, and puts what is shown right once it ends", async () => {
    let end = () => {};
    useChat.setState({
      refreshRoster: () =>
        new Promise((done) => {
          end = () => {
            useChat.setState({ rosterTrouble: { acme: "signedOut" } });
            done();
          };
        }),
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const refused = refusedBy(acme, "GET", "/api/desk/library");
      await vi.advanceTimersByTimeAsync(3_000);
      useDesk.getState().fail(await refused);
      expect(useDesk.getState().error?.plain).toBe("Acme Hub wouldn’t show Desk the Library.");
      end();
      await vi.advanceTimersByTimeAsync(0);
      expect(useDesk.getState().error?.plain).toBe("You’re signed out of Acme Hub.");
    } finally {
      vi.useRealTimers();
    }
  });
});
