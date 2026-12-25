import { BUILTIN, DAY, NIGHT } from "../../src/theme/builtin";
import type { ConnectingEnd, ConnectingStep, LinkState, Pairing, WorkspaceState } from "../src/native";
import { computer, priya, sam, workspace } from "./data";
import { SharedHub } from "./hub";
import { StubNative } from "./native";

// The app on a stubbed computer, for a browser: `?link=asleep`, `?unsent=2`,
// `?computers=0`, `?pair=words`, `?theme=day`, `?look=harbour`,
// `?locked=1`, `?unsure=1`, `?workspace=signedOut`, `?untold=1`,
// `?unread=1`, `?connect=waiting`, `?connect=connected` or why it ended,
// `?connect=expired`.

const asked = new URLSearchParams(location.search);
const native = new StubNative().install();
const hub = new SharedHub({ sam: sam(), priya: priya() });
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
if (state) native.setWorkspaces({ hubs: [workspace("works", { state })] });
if (asked.has("untold")) native.setWorkspaces({ untold: [workspace("old", { name: "Old Works" })] });
native.locked = asked.has("locked");
native.workspacesLocked = asked.has("unread");
if (asked.has("unsure"))
  native.saved.set("mac/outbox", JSON.stringify([{ id: "o1", agent: "desk", text: "Tidy up the setup guide next", at: "", state: "unsure", tried: true }]));
const link = asked.get("link") as LinkState | null;
const change = () => native.set("mac", { link: link ?? "online", unsent: Number(asked.get("unsent") ?? 0), seenAt: new Date(Date.now() - 26 * 60_000).toISOString() });
if (link) setTimeout(change, 600);

Object.assign(window, { native, hub });
await import("../src/main");
