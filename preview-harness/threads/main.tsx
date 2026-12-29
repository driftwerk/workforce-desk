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
import { AGENTS, ago, HISTORY, historyOf, LONG, older, repliesOf, ROOMS, roomThreads, saidIn, searchDms, searchThreads, summed, threadsOf } from "./data";
import { CHIP_CHANNELS, CHIP_HISTORY, CHIP_IDS, chipAround, chipThread, chipThreads } from "./chips";
import { OLD_HISTORY, OLD_IDS, OLD_NEEDS, oldChannels, oldThread, oldThreads } from "./channels";

// The Threads view against a fake hub. Query: theme=night|day, hub=old,
// n=<threads>, open=1, pick=<thread id>, unreadOnly=1, panel=1 (a
// session open on the right), down=1 (this computer's rooms don't answer),
// find=<words> (typed into the search), in=<words> (searched inside the
// thread open, at=<message id> its match), hang=1 (the hub's thread search
// never answers), page=<n> (an older hub's DM search answers n at a time),
// earlier=fail (a thread's earlier pages can't be read), chips=1 (Desk's
// main conversation is a boss's whose threads are helpers: hub=old drops
// boss.threads_are_helpers, hub=h2 adds the paged listing), channels=1
// (Desk's main conversation is a boss's that still runs work channels, its
// question in Needs you: hub=h0 is one that retired them), agent=<id> (the
// agent whose chat main shows: wren has no threads), threads=older|none (its
// hub keeps no threads: an older one, or one without Postgres),
// remote=1|machine (the hub is a team's, or another computer's engine
// reached with this computer's key, not this computer's), group=<name> (the
// chat open is the agent's boss conversation over that group), view=<view>
// (another screen than Rooms; needs: Needs you in main's place), settings=1
// (Settings open, as Desk's window shows it in place of the sidebar,
// Threads and the stage), summaries=1 (the hub sums its threads up, but for
// every third).

const q = new URLSearchParams(location.search);
const OLD = q.get("hub") === "old";
const N = Number(q.get("n") ?? 300);
const DOWN = q.get("down") === "1";
const SEARCHED = q.has("find") || q.get("pick") === LONG.parent;
const HANG = q.get("hang") === "1";
const DM_PAGE = Number(q.get("page") ?? 50);
const EARLIER_FAILS = q.get("earlier") === "fail";
const CHIPS = q.get("chips") === "1";
const H2 = q.get("hub") === "h2";
const OLDCH = q.get("channels") === "1";
const H0 = q.get("hub") === "h0";
const BASE = ["desk.place", "desk.stream", "desk.queue", "desk.client_ids", "desk.dm_threads", "desk.thread_starts", "desk.reads", "desk.search"];
const BOSS = CHIPS
  ? ["boss.work_channels", "boss.channel_resume", "boss.helpers", ...(OLD ? [] : ["boss.threads_are_helpers"])]
  : OLDCH
    ? ["boss.work_channels", "boss.channel_resume", "desk.needs_you", ...(H0 ? ["boss.helpers", "boss.threads_are_helpers"] : [])]
    : [];
const PAGED = CHIPS ? H2 : OLDCH ? false : !OLD;
// The boss whose threads are helpers goes by an id of its own: the preview
// adds its design's conversation to the agent called desk.
const MAIN = CHIPS || OLDCH ? "boss" : "desk";
const SHOWN = q.get("agent") ?? MAIN;
const THREADLESS = q.get("threads");
const REMOTE = q.get("remote");
const GROUP = q.get("group");
const THREAD_FEATURES = ["desk.dm_threads", "desk.thread_starts", "desk.threads", "desk.threads_search"];
const OFFERED = [...BASE, ...BOSS, ...(PAGED ? ["desk.threads", "desk.threads_search"] : [])];
const FEATURES = THREADLESS ? [...OFFERED.filter((f) => !THREAD_FEATURES.includes(f)), ...(THREADLESS === "older" ? ["desk.deliveries"] : [])] : OFFERED;
// What a group's boss conversation isn't offered, as the hub has it: what
// its DM alone keeps.
const DM_ALONE = ["desk.search", "desk.dm_threads", "boss.work_channels", "boss.channel_resume", "boss.helpers", "desk.thread_starts", "desk.delete", "desk.edit"];
const HUB = "dw";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const real = globalThis.fetch.bind(globalThis);
const SUMMED = q.get("summaries") === "1";
const lists = Object.fromEntries(AGENTS.map((a) => [a.id, SUMMED ? threadsOf(a.id, N).map(summed) : threadsOf(a.id, N)]));
const chipListed = chipThreads(PAGED).map((t) => ({ ...t, name: null, snippet: null, mark: t.working ? "running" : null, helper: null, origin: "main", unread: null, anchor: null }));
const later = (t: { last_at: string }) => ({ ...t, last_at: ago(400 + (Date.now() - Date.parse(t.last_at)) / 60_000) });
if (CHIPS) {
  lists[MAIN] = [...(chipListed as never[]), ...lists.desk!.map(later)];
  delete lists.desk;
}
if (OLDCH) {
  lists[MAIN] = [...(oldThreads(!H0) as never[]), ...lists.desk!.slice(0, 40).map(later)];
  delete lists.desk;
}

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url, location.href);
  if (url.origin === location.origin) return real(input, init);
  const path = url.pathname;
  if ((CHIPS || OLDCH) && path === `/api/desk/boss/${MAIN}/state`) return json({ runtime: "conversation", conversations: [] });
  if (OLDCH && path === `/api/desk/conversations/${MAIN}/channels`) return json({ conversations: [{ scope: "main", conversation: "c-main", channels: H0 ? [] : oldChannels(!!url.searchParams.get("archived")) }] });
  if (OLDCH && /^\/api\/desk\/conversations\/boss\/channels\/[^/]+\/(stop|resume)$/.test(path)) return json(path.endsWith("stop") ? {} : { resumed: "failing", said: null });
  if (CHIPS && path === `/api/desk/conversations/${MAIN}/channels`) return json({ conversations: [{ scope: "main", conversation: "c-main", channels: CHIP_CHANNELS }] });
  if (CHIPS && /^\/api\/desk\/conversations\/boss\/helpers\/[^/]+\/(stop|resume)$/.test(path)) return json(path.endsWith("stop") ? { stopped: true } : { resumed: null, said: "Your plan's limit holds it until 18:00." });
  if (path === "/api/desk/threads/search") return HANG ? new Promise<Response>(() => undefined) : json(searchThreads(lists, url.searchParams));
  const dmSearch = /^\/api\/desk\/conversations\/([^/]+)\/search$/.exec(path);
  if (dmSearch) return json(searchDms(dmSearch[1]!, url.searchParams.get("q") ?? "", url.searchParams.get("before"), DM_PAGE));
  const m = /^\/api\/desk\/conversations\/([^/]+)(\/threads)?$/.exec(path);
  if (m && m[2]) {
    const all = lists[m[1]!] ?? [];
    if (!PAGED) return json({ threads: all.slice(0, 200).map(older) });
    const before = url.searchParams.get("before");
    const limit = Number(url.searchParams.get("limit") ?? 200);
    return json({ threads: all.filter((t) => !before || t.last_at < before).slice(0, limit) });
  }
  if (m) {
    const channel = url.searchParams.get("channel");
    const around = url.searchParams.get("around");
    if (channel?.startsWith("desk:thread:") && CHIPS && CHIP_IDS.has(channel.slice("desk:thread:".length))) return json({ messages: chipThread(channel.slice("desk:thread:".length)), more: false });
    if (channel?.startsWith("desk:thread:") && OLDCH && OLD_IDS.has(channel.slice("desk:thread:".length))) return json({ messages: oldThread(channel.slice("desk:thread:".length)), more: false });
    if (channel?.startsWith("desk:thread:")) {
      const all = lists[m[1]!] ?? [];
      const i = all.findIndex((x) => x.parent === channel.slice("desk:thread:".length));
      const t = all[i];
      const said = t ? (SEARCHED ? saidIn(t, i).map((r) => ({ id: r.id, from: r.you ? "user" : "agent", text: r.text, at: r.at })).reverse() : repliesOf(t)) : [];
      const before = url.searchParams.get("before");
      if (before && EARLIER_FAILS) return new Response("down", { status: 503 });
      const end = before ? said.findIndex((r) => r.id === before) : said.length;
      const limit = Number(url.searchParams.get("limit") ?? 200);
      return json({ messages: said.slice(Math.max(0, end - limit), end), more: end > limit });
    }
    if (around) {
      const read = CHIPS ? chipAround(around) : null;
      if (read) return json({ messages: read, more: false, more_after: false });
      const t = (lists[m[1]!] ?? []).find((x) => x.parent === around);
      const start = t && !t.lost ? [{ id: around, from: t.anchor.who === "user" ? "user" : "agent", text: t.anchor.text, at: t.anchor.at, ...(t.anchor.note ? { mark: { note: true } } : {}) }] : [];
      return json({ messages: start, more: false, more_after: false });
    }
    return json({ messages: m[1] === MAIN ? (CHIPS ? CHIP_HISTORY : OLDCH ? OLD_HISTORY : HISTORY) : m[1] === SHOWN ? historyOf(SHOWN) : [], more: false });
  }
  if (path.endsWith("/read")) return json({});
  if (path === "/api/desk/needs-you") return json({ items: OLDCH ? OLD_NEEDS : [] });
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
      const offered = channel.startsWith("desk:boss:") ? FEATURES.filter((f) => !DM_ALONE.includes(f)) : FEATURES;
      this.onmessage?.({ data: JSON.stringify({ type: "connected", session_id: `s-${channel}`, features: offered }) });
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
const { bossKey } = await import("../../src/chat/thread");
const { useDesk } = await import("../../src/hub/store");
const { useUi } = await import("../../src/shell/ui");
const { useReads } = await import("../../src/unread/reads");
const { useSettings } = await import("../../src/settings/store");
const { Sidebar } = await import("../../src/shell/Sidebar");
const { Settings } = await import("../../src/settings/Settings");
const { Rooms } = await import("../../src/rooms/Rooms");
const { NeedsView } = await import("../../src/needs/NeedsView");
const { readAllNeeds } = await import("../../src/needs/store");
const { SidePanel, Stage } = await import("../../src/panels/Stage");
const { useMainKey, useMainName } = await import("../../src/shell/mainName");
const { ThreadsDock, useThreadPanel, useThreadsLayout } = await import("../../src/threads/ThreadsView");
const { coversMain, ThreadsPlace } = await import("../../src/threads/layout");
const { useThreads } = await import("../../src/threads/store");

applyTheme(resolveTheme(q.get("theme") ?? "night", [], true));
const rooms = roomThreads(N);
const answer = <T,>(value: T): Promise<T> => (DOWN ? Promise.reject(new Error("down")) : Promise.resolve(value));
const localHub = {
  search: (f: { q?: string; before?: string }) =>
    answer(
      rooms
        .filter((r) => !f.q || f.q.toLowerCase().split(/\s+/).every((w) => r.reply.content.toLowerCase().includes(w)))
        .map((r) => ({ roomId: r.reply.roomId, message: r.reply, snippet: f.q ? r.reply.content.replace(new RegExp(`(${f.q.split(/\s+/).join("|")})`, "gi"), "\uE000$1\uE001") : r.reply.content }))
        .filter((h) => !f.before || h.message.createdAt < f.before),
    ),
  roomMessage: (roomId: string, id: string) => answer(rooms.find((r) => r.parent.id === id && r.parent.roomId === roomId)!.parent),
  roomMessages: async (roomId: string, p: { thread?: string }) => (p.thread ? rooms.filter((r) => r.parent.id === p.thread).map((r) => r.reply) : rooms.filter((r) => r.parent.roomId === roomId).map((r) => r.parent)),
  unread: async () => ({ rooms: [], sessions: [] }),
};
useChat.setState({
  hubs: [
    REMOTE === "machine"
      ? { id: HUB, label: "Studio Mac", url: "http://dw.test", local: false, machine: "m1", revision: "t" }
      : { id: HUB, label: REMOTE ? "Team hub" : "This computer", url: "http://dw.test", local: !REMOTE, revision: "t" },
  ] as never,
  roster: AGENTS.map((a) => ({ hubId: HUB, id: a.id === "desk" ? MAIN : a.id, name: a.name, model: null, provider: null, isDefault: a.isDefault })) as never,
  rosterRead: true,
  hubFeatures: { [HUB]: new Set(FEATURES) } as never,
});
useSettings.setState({ threadReplies: [], ...(GROUP ? { groups: [{ id: "g-1", name: GROUP, collapsed: false, items: [] }] } : {}) } as never);
useReads.setState({ local: {}, dms: {}, loaded: true } as never);
useDesk.setState({
  view: (q.get("view") as never) ?? "rooms",
  activeRoom: null,
  inbox: false,
  hub: localHub as never,
  connected: true,
  loaded: true,
  rooms: Object.fromEntries(ROOMS.map((r) => [r.id, { id: r.id, name: r.name, members: [], createdAt: ago(9000), updatedAt: ago(10) }])) as never,
} as never);
useUi.setState({ dmThreads: {} });
if (q.get("panel") === "1") useDesk.setState({ openId: "s-acme-web" });
if (q.get("settings") === "1") useUi.getState().openSettings();
useChat.getState().openDm(GROUP ? bossKey(`${HUB}/${SHOWN}`, { group: "g-1", scope: "g-1" }) : `${HUB}/${SHOWN}`);
const pick = q.get("pick");
useThreads.setState({
  open: q.get("open") === "1",
  selected: pick ? { kind: "dm", hub: HUB, agent: CHIP_IDS.has(pick) || OLD_IDS.has(pick) ? MAIN : pick.split("-")[1]!, parent: pick } : null,
  filters: { tab: (q.get("tab") as never) ?? "all", where: "all", unreadOnly: q.get("unreadOnly") === "1" },
  find: q.get("in") !== null ? { q: q.get("in")!, at: q.get("at") } : null,
});
const { setFindText } = await import("../../src/threads/search");
if (q.get("find")) setFindText(q.get("find")!);

const noop = () => undefined;
const panels =
  q.get("panel") === "1"
    ? [
        {
          kind: "session" as const,
          label: "acme-web",
          element: (
            <SidePanel label="Session acme-web" noun="this session" title="acme-web" onClose={noop}>
              <p style={{ padding: 16 }}>Upgrading the date picker: waiting on npm install.</p>
            </SidePanel>
          ),
        },
      ]
    : [];
function Shell() {
  const thread = useThreadPanel();
  const shown = thread ? [...panels, thread] : panels;
  const layout = useThreadsLayout(shown.length, !!thread);
  const mainKey = useMainKey();
  const mainName = useMainName();
  const view = useDesk((s) => s.view);
  const settings = useUi((u) => u.settings !== null);
  return (
    <div className="app">
      <div className="titlebar" />
      {settings ? (
        <Settings onClose={() => useUi.getState().closeSettings()} />
      ) : (
        <ThreadsPlace.Provider value={layout}>
          <Sidebar onAsk={noop} onNewSession={noop} onNewRoom={noop} onNewCrew={noop} onSettings={() => useUi.getState().openSettings()} />
          <Stage
            away={coversMain(layout)}
            mainKey={mainKey}
            mainName={mainName}
            panels={shown}
            main={view === "rooms" ? <Rooms /> : view === "needs" ? <NeedsView /> : <h1 style={{ padding: 32, textTransform: "capitalize" }}>{view}</h1>}
          />
          <ThreadsDock layout={layout} />
        </ThreadsPlace.Provider>
      )}
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<Shell />);
if (OLDCH) void readAllNeeds();
