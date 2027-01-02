import "@fontsource-variable/bricolage-grotesque";
import "@fontsource-variable/figtree";
import "@fontsource-variable/geist-mono";
import "../../src/styles/app.css";
import "../../src/styles/overview.css";
import "../../src/styles/floor.css";
import "../../src/styles/grids.css";
import "../../src/styles/panels.css";
import "../../src/styles/board.css";
import "../../src/styles/memory.css";
import "../../src/styles/notices.css";
import "../../src/styles/needs.css";
import "../../src/styles/voice.css";
import TOKYO from "./tokyo-night.toml?raw";

// The real sidebar with a made-up desk, for Find a session (DW-1391). Query:
// theme=night|day|tokyo, w=<sidebar width>, n=<more sessions, to time typing>.

const q = new URLSearchParams(location.search);
const real = globalThis.fetch.bind(globalThis);
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url, location.href);
  return url.origin === location.origin ? real(input, init) : new Response("{}", { status: 404 });
}) as typeof fetch;

const { createRoot } = await import("react-dom/client");
const { applyTheme, resolveTheme } = await import("../../src/theme/store");
const { parseTheme } = await import("../../src/theme/toml");
const { useChat } = await import("../../src/chat/store");
const { useDesk } = await import("../../src/hub/store");
const { useMachines } = await import("../../src/hub/engines");
const { useBoard } = await import("../../src/board/store");
const { useOverview } = await import("../../src/overview/store");
const { useSettings } = await import("../../src/settings/store");
const { useSideFoot, useSideWidth } = await import("../../src/shell/sideWidth");
const { useFindShortcut } = await import("../../src/groups/FindParts");
const { Sidebar } = await import("../../src/shell/Sidebar");

const theme = q.get("theme") ?? "night";
applyTheme(theme === "tokyo" ? resolveTheme("tokyo-night", [parseTheme("tokyo-night", TOKYO)], true) : resolveTheme(theme, [], true));

type Row = [name: string, title: string, state?: string, machine?: string, more?: object];
const BOX = "box";
const GROUPS: [id: string, name: string, collapsed: boolean, rows: Row[]][] = [
  ["acme", "Acme", false, [
    ["ACM-12", "Invoice import: dates read wrongly", "working", BOX],
    ["ACM-15", "Backup, restore and node safety", "done", BOX],
    ["ACM-16", "Rate limits on the public form", "blocked", BOX],
    ["ACM-88", "Restore a backup onto a new node", "working", BOX],
    ["ACM-217", "Cheaper nightly exports", "working", BOX, { muted: { until: null } }],
    ["ACM-262", "Cap backup uploads at four at once", "done", BOX],
    ["GLX-52", "Acme: merge queue", "working", BOX],
    ["GLX-58", "Acme: release notes", "done"],
  ]],
  ["globex", "Globex", false, [
    ["ACM-292", "Take the prebuilt server from main", "working", BOX],
    ["ACM-311", "Show a helper's open calls", "done"],
    ["GLX-14", "Wake word on the phone", "blocked", BOX],
    ["GLX-73", "Move to the new transcriber", "idle"],
    ["iphone-app", "iPhone app: fix and upgrade", "working"],
  ]],
  ["initech", "Initech", true, [
    ["INI-38", "Query tool: read-only views", "working"],
    ["INI-40", "Query tool: charts", "done"],
    ["INI-51", "Keep names out of the job logs", "blocked"],
  ]],
  ["ungrouped", "Ungrouped", false, [
    ["ACM-122", "Account changes, part two", "done", BOX],
    ["ACM-293", "Phone test sometimes fails", "interrupted", BOX],
    ["INI-60", "Scan report export", "done"],
    ["tidy-worktrees", "Tidy old worktrees", "idle"],
    ["practice-notes", "Practice notes", "idle"],
    ...Array.from({ length: Number(q.get("n") ?? 0) }, (_, i): Row => [`ACM-${1000 + i}`, `Made-up work, number ${i}`, ["idle", "done", "working"][i % 3], i % 2 ? BOX : undefined]),
  ]],
];
const at = "2026-12-31T09:00:00Z";
const sessions: Record<string, unknown> = {};
const tickets: Record<string, unknown> = {};
const keyOf = (name: string, machine?: string) => (machine ? `${machine}/${name}` : name);
for (const [, , , rows] of GROUPS)
  for (const [name, title, state = "idle", machine, more] of rows) {
    sessions[keyOf(name, machine)] = { id: name, machine, engine: "claude", name, goal: title, cwd: "/Users/me/work/site", branch: null, origin: "desk", state, live: true, cliSessionId: null, lastPrompt: null, lastReply: null, currentTool: null, pending: null, approvals: "desk", createdAt: at, updatedAt: at, ...more };
    if (/^[A-Z]+-\d+$/.test(name)) tickets[name] = { id: name, key: name, title, board: "b", number: 1, state: "doing", body: "", rank: 1, assignee: machine ? null : { kind: "session", id: name, name }, needs: [], links: [], createdAt: at, updatedAt: at, stateAt: at };
  }
useChat.setState({
  hubs: [{ id: "hub", label: "This computer", url: "http://hub.test", local: true, revision: "t" }] as never,
  roster: [
    { hubId: "hub", id: "desk", name: "Desk", model: null, provider: null, isDefault: true },
    { hubId: "hub", id: "sarah", name: "Sarah", model: null, provider: null, isDefault: false },
  ] as never,
  rosterRead: true,
});
useOverview.setState({ manager: { agentId: "desk", level: "act", bosses: [{ agentId: "sarah", name: "Sarah", group: "globex", level: "act" }], sealed: [] } } as never);
useMachines.setState({ machines: [{ id: BOX, name: "devbox", target: "devbox", version: "1", state: "connected" }], listed: true } as never);
useBoard.setState({ tickets: tickets as never });
const items = (rows: Row[]) => rows.map(([name, , , machine]) => `session:${keyOf(name, machine)}`);
useSettings.setState({
  loaded: true,
  groups: GROUPS.filter(([id]) => id !== "ungrouped").map(([id, name, collapsed, rows]) => ({ id, name, collapsed, items: id === "acme" ? ["agent:hub/desk", ...items(rows)] : id === "globex" ? ["agent:hub/sarah", ...items(rows)] : items(rows) })),
  ungrouped: { collapsed: false, items: items(GROUPS.at(-1)![3]) },
} as never);
useDesk.setState({ view: "dashboard", connected: true, loaded: true, sessions, openId: "box/ACM-217", engines: { [BOX]: { loaded: true } } } as never);
useSideWidth.setState({ width: Number(q.get("w") ?? 324) });
useSideFoot.setState({ open: false });

const noop = () => undefined;
function Shell() {
  useFindShortcut();
  return (
    <div className="app">
      <div className="titlebar" />
      <Sidebar onAsk={noop} onNewSession={noop} onNewRoom={noop} onNewCrew={noop} onSettings={noop} onSearchSaid={noop} />
      <main style={{ flex: 1 }} />
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<Shell />);
