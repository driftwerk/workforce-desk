import { afterEach, describe, expect, it, vi } from "vitest";
import { approvalState, decideApprovals, readBatch } from "./surface";

const hub = { id: "dw", label: "Driftwerk", url: "https://dw.example", local: false, revision: "t" };

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const serve = (answer: (url: string, body: unknown) => Response) => {
  const asked: { url: string; method: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      asked.push({ url: String(input), method: init?.method ?? "GET", body });
      return answer(String(input), body);
    }),
  );
  return asked;
};

afterEach(() => vi.unstubAllGlobals());

describe("a hub's approvals", () => {
  it("reads a batch's card by when it stands and its message", async () => {
    const asked = serve(() => json({ requests: [] }));
    await readBatch(hub, { id: "b1", since: "2026-12-22T06:10:00+00:00", card: "c 1" });
    expect(asked[0]!.url).toBe("https://dw.example/api/approvals/batches/b1?since=2026-12-22T06%3A10%3A00%2B00%3A00&card=c%201");
  });

  it("reads no batch, and no request, from a hub that has none for you", async () => {
    serve(() => json({ error: "no such batch" }, 404));
    expect(await readBatch(hub, { id: "b1", since: "2026-12-22T06:10:00Z", card: "c1" })).toBeNull();
    expect(await approvalState(hub, "q1")).toBeNull();
  });

  it("decides a long batch a part at a time, in order, answering each request", async () => {
    const decisions = Array.from({ length: 1200 }, (_, i) => ({ request_id: `r${i}`, choice: "allow_once" as const }));
    const asked = serve((_, body) => json({ results: (body as { decisions: { request_id: string }[] }).decisions.map((d) => ({ request_id: d.request_id, status: "approved" })) }));
    const results = await decideApprovals(hub, decisions);
    expect(asked.map((a) => (a.body as { decisions: unknown[] }).decisions.length)).toEqual([500, 500, 200]);
    expect(asked.every((a) => a.method === "POST" && a.url === "https://dw.example/api/approvals/decisions")).toBe(true);
    expect(results.map((r) => r.request_id)).toEqual(decisions.map((d) => d.request_id));
  });

  it("says why a decision was refused", async () => {
    serve(() => json({ error: "only a person decides an approval: sign in, or pair this device to yourself" }, 403));
    await expect(decideApprovals(hub, [{ request_id: "r1", choice: "deny_once" }])).rejects.toThrow("only a person decides an approval");
  });
});
