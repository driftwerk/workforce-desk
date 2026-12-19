import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { useChat } from "../chat/store";
import type { Agent, HubAccount } from "../chat/types";
import { ActsOnItsOwn } from "./ActsOnItsOwn";
import { ACTS_ON_ITS_OWN_FEATURE, actsOnItsOwn, ranOnItsOwn } from "../hub/asks";

// The agent's hub, asked over the paired path: each request recorded, and
// answered as `hubSays` says.
const asked = vi.hoisted(() => [] as { hub: string; method: string; path: string; body: string | null }[]);
const hubSays = vi.hoisted(() => ({ status: 200, get: {} as unknown, put: 204, ran: { status: 200, pages: {} as Record<string, unknown> } }));
vi.mock("../hub/net", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../hub/net")>()),
  pairedHub: (hub: { id: string }) => ({
    fetch: async (method: string, path: string, body?: { data: string }) => {
      asked.push({ hub: hub.id, method, path, body: body ? body.data : null });
      if (method === "PUT") {
        return hubSays.put === 204
          ? new Response(null, { status: 204 })
          : new Response(JSON.stringify({ error: "Only this agent's owner or an admin can change what it asks you about." }), { status: hubSays.put });
      }
      const json = (body: unknown, status: number) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
      if (path.includes("/ran")) {
        const before = new URL(path, "https://hub.example.com").searchParams.get("before") ?? "";
        return json(hubSays.ran.pages[before] ?? { rows: [], next: null }, hubSays.ran.status);
      }
      return json(hubSays.get, hubSays.status);
    },
    socket: () => {
      throw new Error("no sockets here");
    },
  }),
}));

afterEach(() => {
  cleanup();
  asked.length = 0;
  Object.assign(hubSays, { status: 200, get: {}, put: 204, ran: { status: 200, pages: {} } });
  useChat.setState({ hubFeatures: {} });
});

/** The hub says, in its hello, that it shows the switch to everyone its
 *  agent is listed to. */
const offered = (id = "acme") => act(() => useChat.getState().learnFeatures(id, new Set(["desk.speech", ACTS_ON_ITS_OWN_FEATURE])));

const hub: HubAccount = { id: "acme", label: "Acme", url: "https://hub.example.com", local: false, revision: "t" };
const scout: Agent = { hubId: "acme", id: "scout", name: "Scout", model: null, provider: null, isDefault: false };

const NEVER = ["would let a secret out, which can't be taken back", "would move money, which can't be undone"];

describe("Whether an agent acts on its own", () => {
  it("is read from its own hub, what it still asks and the rules people set with it", async () => {
    hubSays.get = { asks: "risky", never: [...NEVER, 7], still_asked_by: [{ by: "policy", name: "No deploys", tool: "exec.run" }, { by: "other" }] };
    expect(await actsOnItsOwn(hub, "a b")).toEqual({
      asks: "risky",
      canChange: true,
      never: NEVER,
      stillAskedBy: [{ by: "policy", name: "No deploys", tool: "exec.run" }],
    });
    expect(asked).toEqual([{ hub: "acme", method: "GET", path: "/api/agents/a%20b/sentinel-asks", body: null }]);
  });

  it("shows what it still asks while it acts on its own, and flips to asking first", async () => {
    hubSays.get = { asks: "dangerous", never: NEVER, still_asked_by: [{ by: "rule", name: "r1", tool: "email.send" }] };
    render(<ActsOnItsOwn agent={scout} hub={hub} />);
    const own = await screen.findByRole("radio", { name: "Acts on its own" });
    expect(own.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("list", { name: "What it still asks you about" }).textContent).toContain("would move money");
    expect(screen.getByRole("list", { name: "Rules that make it ask" }).textContent).toContain("email.send · a permission rule on this agent");

    fireEvent.click(screen.getByRole("radio", { name: "Asks first" }));
    await waitFor(() => expect(screen.getByRole("radio", { name: "Asks first" }).getAttribute("aria-checked")).toBe("true"));
    expect(asked.filter((a) => a.method === "PUT")).toEqual([{ hub: "acme", method: "PUT", path: "/api/agents/scout/sentinel-asks", body: JSON.stringify({ asks: "risky" }) }]);
    expect(screen.getByText("Scout asks you first before anything risky.")).toBeTruthy();
  });

  it("says who may change it when its hub refuses, and keeps what it was", async () => {
    hubSays.get = { asks: "dangerous", never: NEVER, still_asked_by: [] };
    hubSays.put = 403;
    render(<ActsOnItsOwn agent={scout} hub={hub} />);
    fireEvent.click(await screen.findByRole("radio", { name: "Asks first" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Only its owner or an admin can change this.");
    expect(screen.getByRole("radio", { name: "Acts on its own" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByRole("list", { name: "Rules that make it ask" })).toBeNull();
  });

  it("is shown read-only to someone its hub says may only see it, without what it did on its own", async () => {
    offered();
    hubSays.get = { asks: "risky", can_change: false, never: NEVER, still_asked_by: [{ by: "policy", name: "No deploys", tool: "exec.run" }] };
    render(<ActsOnItsOwn agent={scout} hub={hub} />);
    const first = await screen.findByRole("radio", { name: "Asks first" });
    expect(first.getAttribute("aria-checked")).toBe("true");
    expect((first as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Only its owner or an admin can change this.")).toBeTruthy();
    expect(screen.getByRole("list", { name: "Rules that make it ask" }).textContent).toContain("exec.run · the policy rule No deploys");
    fireEvent.click(first);
    expect(asked.filter((a) => a.method === "PUT")).toEqual([]);
    expect(screen.queryByText("What it did on its own")).toBeNull();
    expect(asked.filter((a) => a.path.includes("/ran"))).toEqual([]);
  });

  it("says only its owner or an admin can see it where its hub offers the switch but doesn't show it you", async () => {
    offered();
    hubSays.status = 404;
    render(<ActsOnItsOwn agent={scout} hub={hub} />);
    expect(await screen.findByText("Only its owner or an admin can see this.")).toBeTruthy();
    expect(screen.queryByRole("radiogroup")).toBeNull();
  });

  it("says its hub needs an update where it doesn't say it offers the switch, until it says so", async () => {
    hubSays.status = 404;
    render(<ActsOnItsOwn agent={scout} hub={hub} />);
    expect(await screen.findByText("Scout’s hub needs an update to show this here.")).toBeTruthy();
    expect(screen.queryByRole("radiogroup")).toBeNull();
    offered("elsewhere");
    expect(screen.getByText("Scout’s hub needs an update to show this here.")).toBeTruthy();
    offered();
    expect(screen.getByText("Only its owner or an admin can see this.")).toBeTruthy();
  });

  it("is read from a hub that doesn't say it offers the switch", async () => {
    hubSays.get = { asks: "risky", never: NEVER, still_asked_by: [] };
    render(<ActsOnItsOwn agent={scout} hub={hub} />);
    expect((await screen.findByRole("radio", { name: "Asks first" })).getAttribute("aria-checked")).toBe("true");
    expect(asked.filter((a) => a.method === "GET").map((a) => a.path)).toContain("/api/agents/scout/sentinel-asks");
  });

  it("says why it couldn't be read, and reads it again", async () => {
    hubSays.status = 500;
    render(<ActsOnItsOwn agent={scout} hub={hub} />);
    await screen.findByRole("alert");
    Object.assign(hubSays, { status: 200, get: { asks: "risky", never: NEVER, still_asked_by: [] } });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    const first = await screen.findByRole("radio", { name: "Asks first" });
    expect(first.getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("reads what it did on its own from its hub, a page at a time, keeping only what each says", async () => {
    hubSays.ran.pages[""] = { rows: [{ id: "9", at: "2026-12-18T10:00:00Z", tool: "web.fetch", signal: "s", read: "web.search", session: "desk:s1" }, { id: 8 }], next: "9" };
    expect(await ranOnItsOwn(hub, "a b")).toEqual({ rows: [{ id: "9", at: "2026-12-18T10:00:00Z", tool: "web.fetch", signal: "s", read: "web.search" }], next: "9" });
    expect(await ranOnItsOwn(hub, "a b", "9")).toEqual({ rows: [], next: null });
    expect(asked.map((a) => a.path)).toEqual(["/api/agents/a%20b/sentinel-asks/ran", "/api/agents/a%20b/sentinel-asks/ran?before=9"]);
  });

  it("lists what it did on its own under the switch, and shows more", async () => {
    hubSays.get = { asks: "dangerous", never: NEVER, still_asked_by: [] };
    hubSays.ran.pages[""] = {
      rows: [{ id: "9", at: "2026-12-18T10:00:00Z", tool: "coding.session", signal: "`coding.session` would run commands, which can reach anywhere", read: "advisor" }],
      next: "9",
    };
    hubSays.ran.pages["9"] = { rows: [{ id: "4", at: "2026-12-17T10:00:00Z", tool: "web.fetch", signal: "", read: "" }], next: null };
    render(<ActsOnItsOwn agent={scout} hub={hub} />);
    const list = await screen.findByRole("list", { name: "What Scout did on its own" });
    expect(list.textContent).toContain("after reading advisor");
    expect(list.textContent).toContain("coding.session would run commands, which can reach anywhere");
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    await waitFor(() => expect(screen.getByRole("list", { name: "What Scout did on its own" }).children).toHaveLength(2));
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
  });

  it("keeps what it read when the next page can't be read, and tries it again", async () => {
    hubSays.get = { asks: "dangerous", never: NEVER, still_asked_by: [] };
    hubSays.ran.pages[""] = { rows: [{ id: "9", at: "2026-12-18T10:00:00Z", tool: "web.fetch", signal: "", read: "" }], next: "9" };
    hubSays.ran.pages["9"] = { rows: [{ id: "4", at: "2026-12-17T10:00:00Z", tool: "exec.run", signal: "", read: "" }], next: null };
    render(<ActsOnItsOwn agent={scout} hub={hub} />);
    await screen.findByRole("list", { name: "What Scout did on its own" });
    hubSays.ran.status = 500;
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    await screen.findByRole("alert");
    expect(screen.getByRole("list", { name: "What Scout did on its own" }).children).toHaveLength(1);
    hubSays.ran.status = 200;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.getByRole("list", { name: "What Scout did on its own" }).children).toHaveLength(2));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says when it did nothing on its own yet, when its hub doesn't keep it, and why it couldn't be read", async () => {
    hubSays.get = { asks: "dangerous", never: NEVER, still_asked_by: [] };
    render(<ActsOnItsOwn agent={scout} hub={hub} />);
    expect(await screen.findByText("Nothing yet. What Scout does without asking you shows here.")).toBeTruthy();
    cleanup();

    hubSays.ran.status = 404;
    render(<ActsOnItsOwn agent={scout} hub={hub} />);
    expect(await screen.findByText("Scout’s hub needs an update to show this here.")).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Acts on its own" }).getAttribute("aria-checked")).toBe("true");
    cleanup();
    render(<ActsOnItsOwn agent={{ ...scout, hubId: "local" }} hub={{ ...hub, id: "local", local: true }} />);
    expect(await screen.findByText("This version of Desk can’t do that yet. Update Desk to use it.")).toBeTruthy();
    cleanup();

    hubSays.ran.status = 500;
    render(<ActsOnItsOwn agent={scout} hub={hub} />);
    await screen.findByRole("alert");
    hubSays.ran.status = 200;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Nothing yet. What Scout does without asking you shows here.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("is read and flipped on this computer's hub for an agent here", async () => {
    hubSays.get = { asks: "dangerous", can_change: true, never: NEVER, still_asked_by: [] };
    const here: HubAccount = { ...hub, id: "local", local: true };
    render(<ActsOnItsOwn agent={{ ...scout, hubId: "local" }} hub={here} />);
    fireEvent.click(await screen.findByRole("radio", { name: "Asks first" }));
    await waitFor(() => expect(asked.at(-1)).toEqual({ hub: "local", method: "PUT", path: "/api/agents/scout/sentinel-asks", body: JSON.stringify({ asks: "risky" }) }));
  });
});
