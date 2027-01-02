import "@fontsource-variable/bricolage-grotesque";
import "@fontsource-variable/figtree";
import "@fontsource-variable/geist-mono";
import "../src/styles/app.css";
import "../src/styles/crew.css";
import "../src/styles/problem.css";
import "../src/styles/overview.css";
import "../src/styles/floor.css";
import "../src/styles/grids.css";
import "../src/styles/panels.css";
import "../src/styles/attachments.css";
import "../src/styles/board.css";
import "../src/styles/memory.css";
import "../src/styles/session-chrome.css";
import "../src/styles/notices.css";
import "../src/styles/needs.css";
import { BOSS, CHANNEL_THREADS, CHANNELS, HISTORY, THREADS } from "./data";

const q = new URLSearchParams(location.search);
const FEATURES = ["desk.place", "desk.stream", "desk.queue", "desk.client_ids", "desk.dm_threads", "desk.thread_starts", "boss.work_channels", "boss.channel_resume", "desk.reads"];

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const real = globalThis.fetch.bind(globalThis);
const settings = { channels: "on", pointers: "line", move: "propose", max_parallel: 3, working_notes: "important" };
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url, location.href);
  if (url.origin === location.origin) return real(input, init);
  const method = init?.method ?? "GET";
  const path = url.pathname;
  if (path === `/api/desk/boss/${BOSS}/state`) return json({ runtime: "conversation", conversations: [] });
  if (path === `/api/desk/boss/${BOSS}/updates`)
    return json({ settings, preset: "balanced", options: ["channels", "working_notes"], nextRoundup: null, held: { roundup: 0, kept: 0, needsYou: 0 }, quietNow: false, store: "person" });
  if (path === `/api/desk/conversations/${BOSS}/channels` && method === "GET") {
    const archived = url.searchParams.get("archived") === "1";
    return json({ conversations: [{ channels: CHANNELS.filter((c) => archived || c.channel_state !== "archived") }] });
  }
  if (path === `/api/desk/conversations/${BOSS}/threads`) return json({ threads: THREADS });
  if (path === `/api/desk/conversations/${BOSS}`) {
    const channel = url.searchParams.get("channel");
    return json({ messages: channel?.startsWith("desk:thread:") ? (CHANNEL_THREADS[channel] ?? []) : HISTORY, more: false });
  }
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
      const channel = new URL(url).searchParams.get("channel") ?? "main";
      this.onmessage?.({ data: JSON.stringify({ type: "connected", session_id: `s-${channel}`, features: FEATURES }) });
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
const { applyTheme, resolveTheme } = await import("../src/theme/store");
const { useChat } = await import("../src/chat/store");
const { useDesk } = await import("../src/hub/store");
const { useUi } = await import("../src/shell/ui");
const { useReads } = await import("../src/unread/reads");
const { useSettings } = await import("../src/settings/store");
const { Sidebar } = await import("../src/shell/Sidebar");
const { Rooms } = await import("../src/rooms/Rooms");

applyTheme(resolveTheme(q.get("theme") ?? "night", [], true));
const KEY = `dw/${BOSS}`;
useChat.setState({
  hubs: [{ id: "dw", label: "This computer", url: "http://dw.test", local: true, revision: "t" }] as never,
  roster: [{ hubId: "dw", id: BOSS, name: "Desk", model: null, provider: null, isDefault: true }] as never,
  rosterRead: true,
  hubFeatures: { dw: new Set(FEATURES) } as never,
});
useSettings.setState({ threadReplies: [] } as never);
useReads.setState({ local: {}, dms: {}, loaded: true } as never);
useDesk.setState({ view: "rooms", activeRoom: null, inbox: false } as never);
useUi.setState({ dmThreads: {}, channels: {}, workDoneOpen: { [KEY]: q.get("done") === "1" } } as never);
useChat.getState().openDm(KEY);
const pick = q.get("channel");
if (pick) useUi.getState().setChannel(KEY, pick);

const noop = () => undefined;
createRoot(document.getElementById("root")!).render(
  <div className="app">
    <Sidebar onAsk={noop} onNewSession={noop} onNewRoom={noop} onNewCrew={noop} onSettings={noop} />
    <div className="stage">
      <div className="stage-row">
        <div className="stage-main">
          <Rooms />
        </div>
      </div>
    </div>
  </div>,
);
