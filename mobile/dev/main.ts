import { BUILTIN, DAY, NIGHT } from "../../src/theme/builtin";
import type { LicencesOf } from "../src/licences";
import type { ConnectingEnd, ConnectingStep, LinkState, Pairing, Speech, TalkRefusal, WorkspaceState } from "../src/native";
import { computer, nobody, priya, sam, speech, withLanguages, workspace } from "./data";
import { SharedHub } from "./hub";
import { StubNative } from "./native";
import { many, waitsAt } from "./needs";
import { RemoteHub } from "./remote";
import { DIALOG, SESSION, SESSIONS, standsAt } from "./sessions";
import { TALKS, TIMES } from "./talks";
import { stageThreads } from "./threads";
import { FISH, LIGHTHOUSE } from "./voices";

// The app on a stubbed computer, for a browser: `?link=asleep`, `?unsent=2`,
// `?computers=0`, `?pair=words`, `?theme=day`, `?look=harbour`,
// `?needs=many`, `?needs=none`, `?needs=unread`,
// `?locked=1`, `?unsure=1`, `?workspace=connected`, `?workspace=signedOut`,
// `?unanswered=1` or `?old=1` with a workspace, `?untold=1`,
// `?unread=1`, `?connect=waiting`, `?connect=connected` or why it ended,
// `?connect=expired`, and `?voice=missing`, or another of SPEECH, for the page
// of Desk's voice, `?licences=1` and `?licence=speech`, or another of LICENCES.
// `?talk=speaking`, or another of TALKS, talks with the
// computer's boss; `?talk=explain`, `elsewhere` or `refused` doesn't yet.
// `?session=working`, or another of SESSIONS, opens a session that stands so,
// and with `&asks=1` what it asks; `&dialog=one`, or another of DIALOG, has the
// `terminal` one, or the `held` one, answered here.
// `?attach=picked`, or another of ATTACHES, has files go to a workspace's
// agent, or be in its conversation; `?attach=sheet` asks where from.
// `?sounds=own`, or another of SOUNDS, shows how the computer's boss sounds,
// with `&at=default` the default voice, with `&at=add` adding one by its id,
// and with `&at=voice` all of it in the settings; `&silent=no_credit`, or
// another code, keeps the next sample from coming.
// `?sounds=more`, or `learning`, has the boss heard in more than English, and
// `?languages=ready`, or another of SPEECH's steps, is how the model for that
// stands; `?talk=onlyEnglish`, or `cantLoad`, is what talking says of it, with
// `&learning=es`, or another code, of someone who learns that language.
// `&cantLoad=1` has that model be here without the memory to load it.
// `?talk=openai&learning=es` is before the first talk that OpenAI hears, or,
// with `&keyless=1`, may hear.
// `?agent=long` gives it a long name, and `?away=chat` leaves the screen.
// `?threads=list`, or another scene of stageThreads, shows the person's threads.

const asked = new URLSearchParams(location.search);
const native = new StubNative().install();
const needs = asked.get("needs");
const stands = asked.get("session");
const me = stands ? standsAt(sam(), stands) : needs === "many" ? many() : needs === "none" ? nobody() : sam();
if (asked.get("agent") === "long") me.bosses = [{ ...me.bosses[0]!, name: "Customer Support and Refunds Coordinator" }];
if (asked.has("talk")) me.needs = me.needs.filter((n) => n.id === "receipts" || n.who.kind !== "agent");
const hub = new SharedHub({ sam: me, priya: priya() });
const dialog = asked.get("dialog");
if (dialog) {
  hub.features.add("desk.questions");
  hub.dialogs.set("q1", DIALOG[dialog]!);
}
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
  native.add(computer("mac", stands ? { mayRun: SESSIONS[stands]!.mayRun ?? true } : {}), hub.as("sam"));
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
  const attach = asked.get("attach");
  if (attach === "seen") {
    works.files.set("f1", { type: "image/jpeg", data: drawn(1200, 900) });
    works.keep("scout", { from: "user", text: "Can you make the sky darker?", attachments: [{ artifact_id: "f1", media_type: "image/jpeg", filename: "Hill.jpeg", size: 412_000, width: 1200, height: 900 }] });
    works.files.set("f2", { type: "image/jpeg", data: drawn(900, 900) });
    works.keep("scout", {
      text: "Here it is, with the plan as a PDF.",
      attachments: [
        { artifact_id: "f2", media_type: "image/jpeg", filename: "Hill, darker.jpeg", size: 390_000, width: 900, height: 900 },
        { artifact_id: "f3", media_type: "application/pdf", filename: "Plan for the spring opening.pdf", size: 1_900_000 },
        { artifact_id: "f4", media_type: "image/png", filename: "Poster.png", size: 9_400_000 },
      ],
    });
  }
  if (attach === "going") works.opensFiles = new Promise(() => undefined);
  if (attach === "refused") works.takes.push({ status: 413, body: { error: "a file may be at most 1 MB" } });
  native.hasCopied = true;
  native.hubs.set("works", works.as());
  native.setWorkspaces({ hubs: [workspace("works", { state })] });
  Object.assign(window, { works });
}
const threads = asked.get("threads");
const staged = threads ? stageThreads(threads, native, hub, me) : null;
if (asked.has("untold")) native.setWorkspaces({ untold: [workspace("old", { name: "Old Works" })] });
native.locked = asked.has("locked");
native.workspacesLocked = asked.has("unread");
if (asked.has("unsure"))
  native.saved.set("mac/outbox", JSON.stringify([{ id: "o1", agent: "desk", text: "Tidy up the setup guide next", at: "", state: "unsure", tried: true }]));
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
const MINE = { provider: FISH, id: "fedcba9876543210fedcba9876543210", name: "My own voice", description: "Recorded at home" };
const learns = (code: string): void => {
  hub.voices.hearing = [{ place: "computer", agent: "desk", more: true, learning: code }];
  hub.voices.hears = true;
};
const own = (voice: { provider: string; model?: string; voice?: string } | null, speed = 1) => () => {
  hub.voices.custom = [MINE];
  hub.voices.agents = [{ place: "computer", agent: "desk", voice, speed }];
};
const SOUNDS: Record<string, () => void> = {
  own: own({ provider: FISH, model: "s2.1-pro", voice: MINE.id }, 1.25),
  default: () => undefined,
  fixed: own({ provider: FISH, model: "s2.1-pro-free", voice: MINE.id }),
  unlisted: own({ provider: FISH, model: "s2.1-pro", voice: LIGHTHOUSE }),
  here: own({ provider: "kokoro", voice: "bf_emma" }),
  more: () => void (hub.voices.hearing = [{ place: "computer", agent: "desk", more: true, learning: null }]),
  learning: () => learns("es"),
  oldHearing: () => void (hub.voices.hearing = undefined),
  noKey: () => hub.voices.keys.clear(),
  notMoved: () => void (hub.voices.movedOver = false),
  old: () => hub.features.delete("desk.phone_voices"),
  unread: () => hub.fails.set("GET /api/desk/voices", { status: 500, body: { error: "It’s restarting." } }),
  refused: () => {
    own({ provider: FISH, model: "s2.1-pro", voice: MINE.id })();
    hub.fails.set("PUT /api/desk/voices/agent", { status: 400, body: { error: "Choose a voice from the list.", code: "voice_unknown" } });
  },
};
const sounds = asked.get("sounds");
SOUNDS[sounds ?? ""]?.();
const learning = asked.get("learning");
if (learning) learns(learning);
if (asked.has("keyless")) hub.voices.hears = false;
if (asked.get("silent")) hub.voices.refusals.push({ status: 409, body: { error: "It can’t.", code: asked.get("silent") } });
const voice = asked.get("voice");
const talk = asked.get("talk");
native.times = asked.has("times") ? TIMES : [];
native.speech = SPEECH[voice ?? asked.get("models") ?? (talk || sounds ? "ready" : "missing")] ?? SPEECH.missing!;
const languages = asked.get("languages") ?? "missing";
native.speech = withLanguages(native.speech, SPEECH[languages]?.sets[0]!.step ?? { type: "missing" }, languages === "missing" ? 0 : HALF);
if (asked.has("cantLoad")) native.speech = { ...native.speech, cantLoad: true };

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
  const knows = (what: string, does: boolean): void => (does ? localStorage.setItem(what, "1") : localStorage.removeItem(what));
  knows("talk-known", state !== "explain");
  knows("talk-openai-known", state !== "explain" && state !== "openai");
  if (state === "elsewhere") talkWith("mac/juno");
  if (state === "refused") native.refuses = (asked.get("why") ?? "another") as TalkRefusal["code"];
  if (state === "elsewhere") await new Promise((resolve) => setTimeout(resolve, 300));
  talkWith(at);
  await new Promise((resolve) => setTimeout(resolve, 200));
  const is = TALKS[state];
  if (is) native.talks({ ...(is.phase && is.phase !== "ended" ? { microphone: "on" as const } : {}), ...is, messages: (is.messages ?? []).map((m) => ({ ...m, agent: native.talk!.agent })) });
};
/** A picture of a hill at dusk, so many points wide and high. */
function drawn(width: number, height: number): string {
  const canvas = Object.assign(document.createElement("canvas"), { width, height });
  const page = canvas.getContext("2d")!;
  const sky = page.createLinearGradient(0, 0, 0, height);
  [["0", "#27405e"], ["0.6", "#e08a5a"], ["1", "#f3cf8a"]].forEach(([at, colour]) => sky.addColorStop(Number(at), colour!));
  page.fillStyle = sky;
  page.fillRect(0, 0, width, height);
  page.fillStyle = "#1f2d2a";
  page.beginPath();
  page.ellipse(width * 0.4, height * 1.15, width * 0.8, height * 0.45, 0, 0, Math.PI * 2);
  page.fill();
  return canvas.toDataURL("image/jpeg", 0.8);
}

const PHOTO = { id: "a", name: "Hill at dusk.jpeg", type: "image/jpeg", size: 412_000, preview: drawn(480, 360) };
const TALL = { id: "b", name: "Path.jpeg", type: "image/jpeg", size: 380_000, preview: drawn(360, 480) };
const PLAN = { id: "c", name: "Plan for the spring opening, second draft.pdf", type: "application/pdf", size: 1_900_000, preview: null };
const ATTACHES = ["sheet", "picked", "problem", "camera", "going", "refused"];

const attaches = async (state: string): Promise<void> => {
  const [{ useChats, draft, say }, { attach }] = await Promise.all([import("../src/chat"), import("../src/attaching")]);
  const at = "works/scout";
  await new Promise<void>((resolve) => {
    const look = () => "works" in useChats.getState().outboxes && resolve();
    useChats.subscribe(look);
    look();
  });
  await new Promise((resolve) => setTimeout(resolve, 600));
  if (state === "sheet") return void document.querySelector<HTMLElement>(".attach")!.click();
  native.choosing = state === "camera" ? { type: "noCamera" } : { type: "attached", files: [PHOTO, PLAN, TALL], refused: state === "problem" ? [{ name: "Holiday.mov", why: "tooBig" }] : [] };
  await attach(at, "photos");
  if (state === "going" || state === "refused") {
    draft(at, "Here is the hill, and what we plan for it");
    await say(at);
  }
};

await import("../src/main");
const { push, show } = await import("../src/nav");
if (talk) await talks(talk);
const attached = asked.get("attach");
if (attached && ATTACHES.includes(attached)) await attaches(attached);
if (staged) await staged();
if (asked.get("away") === "chat") show("chat");
if (asked.get("away") === "needs") show("needs");
if (stands) push(asked.has("asks") ? { page: "need", computer: "mac", key: `floor/${me.needs[0]!.id}` } : { page: "session", computer: "mac", id: SESSION });
if (voice) push({ page: "voice" });
if (sounds) {
  await new Promise((resolve) => setTimeout(resolve, 500));
  const at = asked.get("at");
  if (at === "voice") push({ page: "voice" });
  else if (at === "default") push({ page: "defaultVoice", computer: "mac" });
  else if (at === "add") push({ page: "addVoice", computer: "mac", for: "mac/desk" });
  else push({ page: "sounds", at: state ? "works/scout" : "mac/desk" });
}
if (asked.has("licences")) push({ page: "licences" });
const licence = asked.get("licence") as LicencesOf | null;
if (licence) push({ page: "licence", of: licence });
