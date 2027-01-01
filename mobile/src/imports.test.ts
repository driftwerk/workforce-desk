import { describe, expect, it } from "vitest";

// The phone shares Desk's modules, and must never bring Desk's desktop side
// with them: every module of `src/` it reaches is named here.

const SOURCES = import.meta.glob<string>(["../../src/**/*.{ts,tsx}", "./**/*.{ts,tsx,css}", "!../../src/**/*.test.*", "!./**/*.test.*"], {
  query: "?raw",
  import: "default",
  eager: true,
});

const files = new Map(
  Object.entries(SOURCES).map(([path, source]) => [path.startsWith("./") ? `mobile/src/${path.slice(2)}` : path.replace(/^(\.\.\/)+/, ""), source]),
);

const SHARED = [
  "src/attachments/kinds.ts",
  "src/chat/cards.ts",
  "src/chat/conversation.ts",
  "src/chat/forms.ts",
  "src/chat/history.ts",
  "src/chat/notes.ts",
  "src/chat/search.ts",
  "src/chat/thinking.ts",
  "src/chat/thread.ts",
  "src/chat/toolLine.ts",
  "src/chat/types.ts",
  "src/engines/engines.ts",
  "src/floor/background.ts",
  "src/floor/merge.ts",
  "src/floor/time.ts",
  "src/hub/broker.ts",
  "src/hub/client.ts",
  "src/hub/devTokens.ts",
  "src/hub/floor.ts",
  "src/hub/machines.ts",
  "src/hub/net.ts",
  "src/hub/sessions.ts",
  "src/hub/socket.ts",
  "src/hub/transport.ts",
  "src/hubs/address.ts",
  "src/hubs/link.ts",
  "src/hubs/surface.ts",
  "src/line/rows.ts",
  "src/needs/api.ts",
  "src/needs/list.ts",
  "src/needs/page.ts",
  "src/needs/title.ts",
  "src/needs/waiting.ts",
  "src/needs/words.ts",
  "src/pictures/pictures.ts",
  "src/preview.ts",
  "src/restore/follow.ts",
  "src/restore/store.ts",
  "src/rooms/time.ts",
  "src/session/pending.ts",
  "src/shell/hubLinks.ts",
  "src/theme/builtin.ts",
  "src/theme/store.ts",
  "src/theme/tokens.ts",
  "src/theme/xterm.ts",
  "src/threads/answers.ts",
  "src/threads/found.ts",
  "src/threads/list.ts",
  "src/threads/summary.ts",
  "src/threads/turns.ts",
  "src/ui/Marked.tsx",
  "src/ui/glance.ts",
  "src/ui/graphemes.ts",
  "src/ui/marks.ts",
  "src/ui/plain.ts",
  "src/ui/searchMarks.ts",
  "src/voice/speed.ts",
  "src/voice/voiceId.ts",
];

const PACKAGES = ["@tauri-apps/api/core", "@workforce/rich", "culori", "react", "react-dom/client", "zustand"];

/** Modules only Desk's browser preview loads, which the phone never is. */
const PREVIEW = "src/devBridge.ts";

const IMPORT = /(?:^|[\s;])(?:import|export)\s+(?!type\s)[^;"']*?from\s*["']([^"']+)["']|import\s*\(\s*["']([^"']+)["']\s*\)|^\s*import\s*["']([^"']+)["']/gm;

const importsOf = (source: string): string[] =>
  [...source.matchAll(IMPORT)].map((m) => m[1] ?? m[2] ?? m[3]).filter((x): x is string => !!x);

const resolved = (from: string, to: string): string => {
  const path = new URL(to, `file:///${from}`).pathname.slice(1);
  const found = ["", ".ts", ".tsx", "/index.ts"].map((end) => path + end).find((p) => files.has(p));
  if (!found) throw new Error(`${from} imports ${to}, which isn’t there`);
  return found;
};

const reached = (() => {
  const modules = new Set<string>();
  const packages = new Set<string>();
  const visit = (file: string): void => {
    if (modules.has(file)) return;
    modules.add(file);
    importsOf(files.get(file)!).forEach((to) => {
      if (/(\?raw|\.json)$/.test(to)) return;
      if (!to.startsWith(".")) packages.add(to);
      else if (resolved(file, to) !== PREVIEW) visit(resolved(file, to));
    });
  };
  visit("mobile/src/main.tsx");
  return { modules, packages };
})();

describe("what the phone app is made of", () => {
  it("shares only these modules of Desk’s", () => {
    expect([...reached.modules].filter((m) => m.startsWith("src/")).sort()).toEqual(SHARED);
  });

  it("uses only these packages, and no desktop plugin", () =>
    expect([...reached.packages].filter((p) => !PACKAGES.includes(p) && !p.startsWith("@fontsource-variable/") && !p.endsWith(".css"))).toEqual([]));

  it("reaches everything written for it", () =>
    expect([...files.keys()].filter((f) => f.startsWith("mobile/src/") && !reached.modules.has(f))).toEqual([]));

  it("draws only the theme’s colours", () => {
    const COLOUR = /#[0-9a-f]{3,8}\b|\b(?:rgb|hsl|oklch|color)a?\(/i;
    expect([...files].filter(([f, source]) => f.startsWith("mobile/src/") && COLOUR.test(source)).map(([f]) => f)).toEqual([]);
  });

  it("writes no HTML of a computer’s into the page", () =>
    expect([...files].filter(([f, source]) => f.startsWith("mobile/src/") && /dangerouslySetInnerHTML|innerHTML|window\.open/.test(source)).map(([f]) => f)).toEqual([]));
});
