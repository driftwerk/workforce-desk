import { afterEach, expect, it, vi } from "vitest";
import { noRoute, type HubError } from "./client";
import { phonesOf } from "./phones";

const asked = vi.hoisted(() => [] as { method: string; path: string; body: unknown }[]);
const answer = vi.hoisted(() => ({ now: () => new Response(null, { status: 204 }) }));
vi.mock("./net", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./net")>()),
  pairedHub: () => ({
    fetch: async (method: string, path: string, body?: { data: string }) => {
      asked.push({ method, path, body: body && JSON.parse(body.data) });
      return answer.now();
    },
  }),
}));

afterEach(() => {
  asked.length = 0;
  answer.now = () => new Response(null, { status: 204 });
});

const phones = phonesOf({ id: "local", url: "http://127.0.0.1" });

it("asks each route the way the hub takes it", async () => {
  await phones.list();
  await phones.relay();
  await phones.setRelay({ choice: "own", relay: "https://relay.example.com" });
  await phones.change("p/1", { name: "Mine" });
  await phones.remove("p1");
  await phones.allMayRun(false);
  await phones.offer(false);
  await phones.openOffers();
  await phones.offerState("o1");
  await phones.allow("o1", true);
  await phones.decline("o1");
  expect(asked).toEqual([
    { method: "GET", path: "/api/desk/phones", body: undefined },
    { method: "GET", path: "/api/desk/phones/relay", body: undefined },
    { method: "PUT", path: "/api/desk/phones/relay", body: { choice: "own", relay: "https://relay.example.com" } },
    { method: "PATCH", path: "/api/desk/phones/p%2F1", body: { name: "Mine" } },
    { method: "DELETE", path: "/api/desk/phones/p1", body: undefined },
    { method: "PUT", path: "/api/desk/phones/may-run", body: { mayRun: false } },
    { method: "POST", path: "/api/desk/phones/offers", body: { startAgain: false } },
    { method: "GET", path: "/api/desk/phones/offers", body: undefined },
    { method: "GET", path: "/api/desk/phones/offers/o1", body: undefined },
    { method: "POST", path: "/api/desk/phones/offers/o1/allow", body: { mayRun: true } },
    { method: "POST", path: "/api/desk/phones/offers/o1/decline", body: undefined },
  ]);
});

it("knows a hub without the routes from one that refuses", async () => {
  const older = [() => new Response(null, { status: 405 }), () => new Response("<html></html>", { headers: { "content-type": "text/html" } })];
  for (const now of older) {
    answer.now = now;
    expect(noRoute(await phones.relay().catch((e: unknown) => e))).toBe(true);
  }
  answer.now = () => new Response(JSON.stringify({ error: "gone", code: "no_offer" }), { status: 404 });
  expect(noRoute(await phones.offerState("o1").catch((e: unknown) => e))).toBe(false);
});

it("hears how long a refusal asks to wait, when it says", async () => {
  const wait = async (retryInSeconds: unknown) => {
    answer.now = () => new Response(JSON.stringify({ error: "x", code: "relay_too_many", retryInSeconds }), { status: 503 });
    return ((await phones.offer(false).catch((e: unknown) => e)) as HubError).retryIn;
  };
  expect(await wait(40)).toBe(40);
  expect(await wait(null)).toBeUndefined();
});
