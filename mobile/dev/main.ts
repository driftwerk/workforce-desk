import { BUILTIN, DAY, NIGHT } from "../../src/theme/builtin";
import type { LicencesOf } from "../src/licences";
import type { ConnectingEnd, ConnectingStep, LinkState, Offer, Pairing, Passage, Speech, Stopped, TalkRefusal, WorkspaceState } from "../src/native";
import { computer, nobody, priya, sam, speech, workspace } from "./data";
import { SharedHub } from "./hub";
import { StubNative } from "./native";
import { many, waitsAt } from "./needs";
import { RemoteHub } from "./remote";
import { TALKS, TIMES } from "./talks";

// The app on a stubbed computer, for a browser: `?link=asleep`, `?unsent=2`,
// `?computers=0`, `?pair=words`, `?theme=day`, `?look=harbour`,
// `?needs=many`, `?needs=none`, `?needs=unread`,
// `?locked=1`, `?unsure=1`, `?workspace=connected`, `?workspace=signedOut`,
// `?unanswered=1` or `?old=1` with a workspace, `?untold=1`,
// `?unread=1`, `?connect=waiting`, `?connect=connected` or why it ended,
// `?connect=expired`, `?through=choose`, `asking`, `mixed`, `connected` or why
// it stopped, and `?voice=missing`, or another of SPEECH, for the page
// of Desk's voice, `?licences=1` and `?licence=speech`, or another of LICENCES.
// `?talk=speaking`, or another of TALKS, talks with the
// computer's boss; `?talk=explain`, `elsewhere` or `refused` doesn't yet.
// `?agent=long` gives it a long name, and `?away=chat` leaves the screen.

const asked = new URLSearchParams(location.search);
const native = new StubNative().install();
const needs = asked.get("needs");
const me = needs === "many" ? many() : needs === "none" ? nobody() : sam();
if (asked.get("agent") === "long") me.bosses = [{ ...me.bosses[0]!, name: "Customer Support and Refunds Coordinator" }];
if (asked.has("talk")) me.needs = me.needs.filter((n) => n.id === "receipts" || n.who.kind !== "agent");
const hub = new SharedHub({ sam: me, priya: priya() });
if (needs === "unread") hub.fails.set("GET /api/desk/floor", { status: 500, body: { error: "It’s restarting." } });
hub.needFaceId.add("push");
const look = BUILTIN.find((t) => t.id === asked.get("look"));
if (look) hub.look({ chosen: look, night: NIGHT, day: DAY });

const STEPS: Record<string, Pairing[]> = {
  words: [{ type: "scanned" }, { type: "words", words: ["amber", "kite", "river"] }],
  paired: [{ type: "scanned" }, { type: "paired", computer: "mac" }],
  expired: [{ type: "ended", why: "expired" }],
  late: [{ type: "ended", why: "late" }],
  noCamera: [{ type: "ended", why: "noCamera" }],
};
native.pairing = STEPS[asked.get("pair") ?? ""] ?? [];

if (asked.get("theme")) localStorage.setItem("theme", asked.get("theme")!);

if (asked.get("computers") !== "0") {
  native.add(computer("mac"), hub.as("sam"));
  if (asked.get("computers") === "2") native.add(computer("server", { name: "build-server" }), hub.as("priya"));
}
const connect = asked.get("connect");
const CONNECTING: Record<string, ConnectingStep> = { waiting: { type: "waiting", code: "K7Q2XM", reached: true }, connected: { type: "connected" } };
native.connecting = [CONNECTING[connect ?? "waiting"] ?? { type: "ended", why: connect as ConnectingEnd }];
const state = asked.get("workspace") as WorkspaceState | null;
if (state) {
  const works = new RemoteHub("works", [{ id: "scout", name: "Scout", default: true }, { id: "ledger", name: "Ledger" }], () => native.cut("works"));
  works.keep("scout", { from: "user", text: "Which orders are late?", client_id: "3f0c1e2a-0000-4000-8000-000000000001" });
  works.keep("scout", { text: "Two of them. Both leave **tomorrow**." });
  if (asked.has("unanswered")) works.keep("scout", { from: "user", text: "Tell the shop, please", client_id: "3f0c1e2a-0000-4000-8000-000000000002" });
  if (asked.has("old")) works.hasConversations = "notFound";
  if (needs && needs !== "none") waitsAt(works);
  native.hubs.set("works", works.as());
  native.setWorkspaces({ hubs: [workspace("works", { state })] });
  Object.assign(window, { works });
}
if (asked.has("untold")) native.setWorkspaces({ untold: [workspace("old", { name: "Old Works" })] });
native.locked = asked.has("locked");
native.workspacesLocked = asked.has("unread");
if (asked.has("unsure"))
  native.saved.set("mac/outbox", JSON.stringify([{ id: "o1", agent: "desk", text: "Tidy up the setup guide next", at: "", state: "unsure", tried: true }]));
const passes = asked.get("through");
const theirs = (id: string, name: string, connected = false): Offer => ({ id, name, address: `https://${id}.example.com`, connected });
const OFFERS = [theirs("acme", "Acme"), theirs("globex", "Globex Engineering"), theirs("works", "Example Works", true)];
const PASSAGES: Record<string, Passage["workspaces"]> = {
  mixed: [
    { ...OFFERS[0]!, fate: "connected" },
    { ...OFFERS[1]!, fate: "signInThere" },
    { ...theirs("initech", "Initech"), fate: "adminsOnly" },
    { ...theirs("hooli", "Hooli"), fate: "deskCantReach" },
  ],
  tooMany: [
    { ...OFFERS[0]!, fate: "connected" },
    { ...OFFERS[1]!, fate: "tooMany" },
  ],
  connected: OFFERS.slice(0, 2).map((o) => ({ ...o, fate: "connected" })),
  joining: OFFERS.slice(0, 2).map((o, i) => ({ ...o, fate: i ? "waiting" : "connected" })),
  asking: OFFERS.slice(0, 2).map((o) => ({ ...o, fate: "waiting" })),
};
if (passes) native.offers = passes in PASSAGES || passes === "choose" ? OFFERS : (passes as Stopped);
const link = asked.get("link") as LinkState | null;
const change = () => native.set("mac", { link: link ?? "online", unsent: Number(asked.get("unsent") ?? 0), seenAt: new Date(Date.now() - 26 * 60_000).toISOString() });
if (link) setTimeout(change, 600);

const HALF = 41_300_000;
const SPEECH: Record<string, Speech> = {
  missing: speech(0, { type: "missing" }),
  mobile: speech(0, { type: "missing" }, { network: "mobile" }),
  limited: speech(0, { type: "missing" }, { network: "limited" }),
  offline: speech(0, { type: "missing" }, { network: "none" }),
  rest: speech(2, { type: "missing" }),
  fetching: speech(1, { type: "fetching" }, {}, HALF),
  settling: speech(1, { type: "settling" }, {}, 108_035_095),
  waitsOffline: speech(1, { type: "waiting", why: "offline" }, { network: "none" }, HALF),
  waitsCostly: speech(1, { type: "waiting", why: "costly" }, { network: "mobile" }, HALF),
  waitsLimited: speech(1, { type: "waiting", why: "costly" }, { network: "limited" }, HALF),
  waitsLost: speech(1, { type: "waiting", why: "lost" }, {}, HALF),
  full: speech(1, { type: "stopped", why: { type: "full", more: 182_400_000 } }, {}, HALF),
  damaged: speech(1, { type: "stopped", why: { type: "damaged" } }),
  gone: speech(1, { type: "stopped", why: { type: "gone" } }),
  refused: speech(1, { type: "stopped", why: { type: "refused" } }, {}, HALF),
  untrusted: speech(1, { type: "stopped", why: { type: "untrusted" } }, {}, HALF),
  failed: speech(1, { type: "stopped", why: { type: "failed" } }, {}, HALF),
  ready: speech(3, { type: "ready" }),
  inUse: speech(3, { type: "ready" }, { inUse: true }),
};
const voice = asked.get("voice");
const talk = asked.get("talk");
native.times = asked.has("times") ? TIMES : [];
native.speech = SPEECH[voice ?? asked.get("models") ?? (talk ? "ready" : "missing")] ?? SPEECH.missing!;

Object.assign(window, { native, hub });

const talks = async (state: string): Promise<void> => {
  const [{ useChats }, { talkWith }] = await Promise.all([import("../src/chat"), import("../src/talking")]);
  const isWorks = asked.has("workspace");
  const at = isWorks ? "works/scout" : "mac/desk";
  await new Promise<void>((resolve) => {
    const look = () => (isWorks ? "works" : "mac") in useChats.getState().outboxes && resolve();
    useChats.subscribe(look);
    look();
  });
  await new Promise((resolve) => setTimeout(resolve, 900));
  if (state !== "explain") localStorage.setItem("talk-known", "1");
  if (state === "elsewhere") talkWith("mac/juno");
  if (state === "refused") native.refuses = (asked.get("why") ?? "another") as TalkRefusal["code"];
  if (state === "elsewhere") await new Promise((resolve) => setTimeout(resolve, 300));
  talkWith(at);
  await new Promise((resolve) => setTimeout(resolve, 200));
  const is = TALKS[state];
  if (is) native.talks({ ...(is.phase && is.phase !== "ended" ? { microphone: "on" as const } : {}), ...is, messages: (is.messages ?? []).map((m) => ({ ...m, agent: native.talk!.agent })) });
};
await import("../src/main");
const { push, show } = await import("../src/nav");
if (passes) push({ page: "through" });
if (passes && passes in PASSAGES) native.setPassage({ way: { type: passes === "asking" || passes === "joining" ? passes : "over" }, workspaces: PASSAGES[passes]! });
const waits = Number(asked.get("wait") ?? 0);
if (passes && waits) native.setPassage({ way: { type: "ended", why: passes as Stopped }, waitSecs: waits });
if (talk) await talks(talk);
if (asked.get("away") === "chat") show("chat");
if (asked.get("away") === "needs") show("needs");
if (voice) push({ page: "voice" });
if (asked.has("licences")) push({ page: "licences" });
const licence = asked.get("licence") as LicencesOf | null;
if (licence) push({ page: "licence", of: licence });
