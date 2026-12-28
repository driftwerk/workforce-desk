import "@fontsource-variable/bricolage-grotesque";
import "@fontsource-variable/figtree";
import "@fontsource-variable/geist-mono";
import "../../src/styles/app.css";
import "../../src/styles/crew.css";
import "../../src/styles/problem.css";
import "../../src/styles/overview.css";
import "../../src/styles/floor.css";
import "../../src/styles/grids.css";
import "../../src/styles/panels.css";
import "../../src/styles/attachments.css";
import "../../src/styles/board.css";
import "../../src/styles/memory.css";
import "../../src/styles/session-chrome.css";
import "../../src/styles/notices.css";
import "../../src/styles/needs.css";
import { BOSS_HISTORY, D1_HISTORY, D1_THREADS, ENDED_FRAMES, LIVE_FRAMES } from "./data";

// A boss's DM that runs as one conversation, against a fake hub, its
// working notes among what it tells you. Query: theme=night|day, live=1
// (a turn of its own runs, saying words and running tools as it goes),
// ended=1 (that turn ends, its closing words told after its end),
// activity=everything (its turn's card in the chat), scene=d1 (thread chips
// with and without a real reply, and a form on one card).

const q = new URLSearchParams(location.search);
const LIVE = q.get("live") === "1";
const FRAMES = q.get("ended") === "1" ? [...LIVE_FRAMES, ...ENDED_FRAMES] : LIVE_FRAMES;
const D1 = q.get("scene") === "d1";
const FEATURES = ["desk.place", "desk.stream", "desk.queue", "desk.client_ids", "desk.reads", "desk.search", "desk.dm_threads", "desk.thread_starts"];
const HUB = "dw";
const BOSS = "boss";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const real = globalThis.fetch.bind(globalThis);

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url, location.href);
  if (url.origin === location.origin) return real(input, init);
  const path = url.pathname;
  if (path === `/api/desk/boss/${BOSS}/state`) return json({ runtime: "conversation", conversations: [] });
  if (path === `/api/desk/conversations/${BOSS}`) return json({ messages: D1 ? D1_HISTORY : BOSS_HISTORY, more: false });
  if (path === `/api/desk/conversations/${BOSS}/threads`) return json({ threads: D1 ? D1_THREADS : [] });
  if (path.endsWith("/read")) return json({});
  if (path === "/api/desk/needs-you") return json({ items: [] });
  if (path === "/api/desk/notices") return json({ notices: [], unseen: 0 });
  return json({ error: "Not Found" }, 404);
}) as typeof fetch;

class HarnessSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) {
    setTimeout(() => {
      this.readyState = 1;
      this.onopen?.();
      this.onmessage?.({ data: JSON.stringify({ type: "connected", session_id: "s-main", features: FEATURES }) });
      if (LIVE) FRAMES.forEach((frame, i) => setTimeout(() => this.onmessage?.({ data: JSON.stringify(frame) }), 1500 + i * 150));
    }, 0);
  }
  send() {}
  close() {
    this.readyState = 3;
  }
  addEventListener() {}
  removeEventListener() {}
}
globalThis.WebSocket = HarnessSocket as never;

const { createRoot } = await import("react-dom/client");
const { applyTheme, resolveTheme } = await import("../../src/theme/store");
const { useChat } = await import("../../src/chat/store");
const { useDesk } = await import("../../src/hub/store");
const { useUi } = await import("../../src/shell/ui");
const { useReads } = await import("../../src/unread/reads");
const { useSettings } = await import("../../src/settings/store");
const { Sidebar } = await import("../../src/shell/Sidebar");
const { Rooms } = await import("../../src/rooms/Rooms");
const { Stage } = await import("../../src/panels/Stage");
const { useMainKey } = await import("../../src/shell/mainName");

applyTheme(resolveTheme(q.get("theme") ?? "night", [], true));
useChat.setState({
  hubs: [{ id: HUB, label: "This computer", url: "http://dw.test", local: true, revision: "t" }] as never,
  roster: [{ hubId: HUB, id: BOSS, name: "Juniper", model: null, provider: null, isDefault: true }] as never,
  rosterRead: true,
  hubFeatures: { [HUB]: new Set(FEATURES) } as never,
});
useSettings.setState({ threadReplies: [], chatActivity: q.get("activity") ?? "normal" } as never);
useReads.setState({ local: {}, dms: {}, loaded: true } as never);
useDesk.setState({
  view: "rooms",
  activeRoom: null,
  inbox: false,
  hub: { unread: async () => ({ rooms: [], sessions: [] }), answerForm: async () => ({ done: "Sent." }) } as never,
  connected: true,
  loaded: true,
  rooms: {},
} as never);
useUi.setState({ dmThreads: {}, channels: {} } as never);
useChat.getState().openDm(`${HUB}/${BOSS}`);

const noop = () => undefined;
function Shell() {
  const mainKey = useMainKey();
  return (
    <div className="app">
      <div className="titlebar" />
      <Sidebar onAsk={noop} onNewSession={noop} onNewRoom={noop} onNewCrew={noop} onSettings={noop} />
      <Stage away={false} mainKey={mainKey} mainName="Desk" panels={[]} main={<Rooms />} />
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<Shell />);
