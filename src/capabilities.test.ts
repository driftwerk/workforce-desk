// The windows' capabilities (src-tauri/capabilities/*.json) against what
// their pages use. A grid's window runs `main.tsx` without the shell, so
// what it can reach from there is what it may call; a command it reaches
// that its capability doesn't grant would fail in that window alone.

import { describe, expect, it } from "vitest";
import commandsRs from "../src-tauri/src/commands.rs?raw";
import gridCap from "../src-tauri/capabilities/grid.json";
import mainCap from "../src-tauri/capabilities/main.json";
import secretCap from "../src-tauri/capabilities/machine-secret.json";
import faceCap from "../src-tauri/capabilities/face.json";
import tauriConf from "../src-tauri/tauri.conf.json";
import pkg from "../package.json";

/** Every source file the page is built from, as text, by path (`./x.ts`). */
const sources = import.meta.glob(["./**/*.{ts,tsx}", "!./**/*.test.{ts,tsx}", "!./**/*.d.ts"], {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

const read = (f: string): string => sources[f]!;

/** `spec` imported from `from`, as a key of `sources`. */
const resolve = (from: string, spec: string): string | null => {
  const parts = from.split("/").slice(0, -1);
  for (const p of spec.split("/")) {
    if (p === "..") parts.pop();
    else if (p !== ".") parts.push(p);
  }
  const base = parts.join("/");
  for (const c of [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`]) if (c in sources) return c;
  return null;
};

const IMPORT = /(?:import|export)\s[^;]*?from\s+"(\.[^"]+)"|import\(\s*"(\.[^"]+)"\s*\)|import\s+"(\.[^"]+)"/g;

const importsOf = (f: string): string[] =>
  [...read(f).matchAll(IMPORT)].map((m) => resolve(f, m[1] ?? m[2] ?? m[3]!)).filter((r): r is string => !!r);

/** Every module reachable from `entries` by their imports. */
const reachable = (entries: string[]): Set<string> => {
  const seen = new Set<string>();
  const walk = (f: string) => {
    if (seen.has(f)) return;
    seen.add(f);
    importsOf(f).forEach(walk);
  };
  entries.forEach(walk);
  return seen;
};

/** What a grid's window loads: `main.tsx`'s imports, but not the shell. */
const gridRoots = (): string[] => importsOf("./main.tsx").filter((f) => f !== "./shell/App.tsx");

// A type argument may itself have one (`invoke<Array<X>>("cmd")`).
const INVOKE = /\b(?:tauriInvoke|invoke)(?:<(?:[^<>]|<[^<>]*>)*>)?\(\s*"([a-z_]+)"/g;
const EXPORT = /export\s+(?:const|async\s+function|function|class)\s+([A-Za-z0-9_]+)/g;

/** The commands `file` invokes, each with the export it is inside (none for
 *  one outside every export, counted as used wherever the file is). */
const invokesIn = (file: string): { cmd: string; within: string | null }[] => {
  const text = read(file);
  const exports = [...text.matchAll(EXPORT)].map((m) => ({ at: m.index, name: m[1]! }));
  return [...text.matchAll(INVOKE)].map((m) => ({
    cmd: m[1]!,
    within: exports.filter((e) => e.at < m.index).at(-1)?.name ?? null,
  }));
};

/** Whether what's inside export `within` of `file` can run in a window
 *  whose page reaches `reach`: it is outside every export, or the export is
 *  used from another module reached. */
const runs = (reach: Set<string>, file: string, within: string | null): boolean => {
  const word = within && new RegExp(`\\b${within}\\b`);
  return !word || [...reach].some((other) => other !== file && word.test(read(other)));
};

/** The commands code reachable from `roots` can invoke. */
const commandsFrom = (roots: string[]): Set<string> => {
  const reach = reachable(roots);
  const used = new Set<string>();
  for (const file of reach) for (const { cmd, within } of invokesIn(file)) if (runs(reach, file, within)) used.add(cmd);
  return used;
};

/** The permission each plugin function the page imports needs. */
const PLUGIN_PERMISSIONS: Record<string, Record<string, string>> = {
  "@tauri-apps/plugin-dialog": { open: "dialog:allow-open", save: "dialog:allow-save" },
  "@tauri-apps/plugin-fs": {
    readTextFile: "fs:allow-read-text-file",
    writeTextFile: "fs:allow-write-text-file",
    writeFile: "fs:allow-write-file",
  },
  "@tauri-apps/plugin-opener": { openUrl: "opener:allow-open-url" },
  "@tauri-apps/plugin-notification": {
    isPermissionGranted: "notification:default",
    requestPermission: "notification:default",
    sendNotification: "notification:default",
  },
  "@tauri-apps/plugin-global-shortcut": { register: "global-shortcut:allow-register", unregister: "global-shortcut:allow-unregister" },
  "@tauri-apps/plugin-process": { relaunch: "process:allow-restart", exit: "process:allow-exit" },
};

const PLUGIN_IMPORT = /import\s*\{([^}]*)\}\s*from\s*"(@tauri-apps\/plugin-[a-z-]+)"/g;

/** The plugin permissions the code reachable from `reach` can use; an
 *  imported plugin function this test doesn't know fails it. */
const pluginPermissions = (reach: Set<string>): Set<string> => {
  const used = new Set<string>();
  for (const file of reach) {
    const text = read(file);
    const exports = [...text.matchAll(EXPORT)].map((m) => ({ at: m.index, name: m[1]! }));
    for (const m of text.matchAll(PLUGIN_IMPORT)) {
      const plugin = m[2]!;
      for (const item of m[1]!.split(",").map((x) => x.trim()).filter((x) => x && !x.startsWith("type "))) {
        const [name, local = name] = item.split(/\s+as\s+/) as [string, string?];
        const permission = PLUGIN_PERMISSIONS[plugin]?.[name];
        if (!permission) throw new Error(`${file}: which permission does ${plugin}'s ${name} need?`);
        // A call of it, not of a method of the same name (`window.open(`).
        const calls = [...text.matchAll(new RegExp(`(?<![\\w.$])${local}\\(`, "g"))];
        const within = (at: number) => exports.filter((e) => e.at < at).at(-1)?.name ?? null;
        if (calls.some((c) => runs(reach, file, within(c.index)))) used.add(permission);
      }
    }
  }
  return used;
};

const identifiers = (cap: Capability): Set<string> => new Set(cap.permissions.map((p) => (typeof p === "string" ? p : p.identifier)));

type Capability = { windows: string[]; permissions: (string | { identifier: string })[] };
const CAPABILITIES = { main: mainCap, grid: gridCap, secret: secretCap, face: faceCap };
const capability = (name: keyof typeof CAPABILITIES): Capability => CAPABILITIES[name] as Capability;

/** Desk's own field for a password (the `machine-secret` window): what it
 *  is asked, and what is typed into it. No other window may call these. */
const SECRET_COMMANDS = ["machine_secret_request", "machine_secret_submit", "machine_secret_cancel"];

const commandsOf = (cap: ReturnType<typeof capability>): Set<string> =>
  new Set(
    cap.permissions
      .map((p) => (typeof p === "string" ? p : p.identifier))
      .filter((p) => p.startsWith("allow-"))
      .map((p) => p.slice("allow-".length).replaceAll("-", "_")),
  );

const declared = (): string[] => [...commandsRs.matchAll(/^ {4}"([a-z_]+)",$/gm)].map((m) => m[1]!);

/** The machines' commands (designs/desk-remote-machines-design.md §6.1),
 *  which the page calls before the native side (PR MS) declares them: until
 *  it does, a call of one fails and the page goes on without machines. Once
 *  one is declared, a grid's window must be granted it like any other. */
const MACHINE_COMMANDS: ReadonlySet<string> = new Set([
  "machines_list",
  "machine_fetch",
  "machine_socket_open",
  "machine_probe",
  "machine_trust",
  "machine_public_key",
  "machine_add",
  "machine_reconnect",
  "machine_remove",
  "machine_share_accounts",
]);

describe("each window's capabilities", () => {
  it("grant a grid's window every command its panes can reach", () => {
    const granted = commandsOf(capability("grid"));
    const all = declared();
    const missing = [...commandsFrom(gridRoots())].filter((c) => !granted.has(c) && (all.includes(c) || !MACHINE_COMMANDS.has(c)));
    expect(missing).toEqual([]);
  });

  it("grant each window the plugin permissions its code can use", () => {
    const grid = identifiers(capability("grid"));
    expect([...pluginPermissions(reachable(gridRoots()))].filter((p) => !grid.has(p))).toEqual([]);
    const main = identifiers(capability("main"));
    expect([...pluginPermissions(reachable(["./main.tsx"]))].filter((p) => !main.has(p))).toEqual([]);
  });

  it("keep pairing, setup, removal, copying accounts and reports to the main window", () => {
    const grid = commandsOf(capability("grid"));
    for (const c of [
      "pair_request",
      "pair_collect",
      "hubs_remove",
      "data_remove",
      "report_save",
      "wsl_install",
      "wsl_setup",
      "helper_status",
      "machine_probe",
      "machine_trust",
      "machine_add",
      "machine_remove",
      "machine_share_accounts",
      // Minting a board's sync token: the Board view's header, in the main
      // window only (a grid's board panes have none; see board/chrome.tsx).
      "board_sync_mint",
      // Linking an agent for Desk work: Settings, in the main window only.
      "knows_link",
      // Copying the person's own keys from a paired hub: Settings →
      // Connections, in the main window only.
      "key_copies_take",
      "key_copies_kept",
      // A group's boss on another hub: the main window's Boss sheet only.
      "boss_link",
      "boss_set",
      "boss_pause",
      "boss_resume",
      "boss_unlink",
      "boss_retry",
      "boss_unpause_engine",
      // Telling the machines what an agent sees of them (Sees K7).
      "knows_machines",
    ])
      expect(grid.has(c), c).toBe(false);
    expect(capability("grid").windows).toEqual(["grid-*"]);
    expect(capability("main").windows).toEqual(["main"]);
  });

  it("grant the main window every command, and name none that isn't one", () => {
    const all = declared();
    expect(all.length).toBeGreaterThan(50);
    expect([...commandsOf(capability("main"))].sort()).toEqual(all.filter((c) => !SECRET_COMMANDS.includes(c)).sort());
    for (const c of commandsOf(capability("grid"))) expect(all).toContain(c);
  });

  it("let only Desk's own password field ask for and answer a password", () => {
    expect(capability("secret").windows).toEqual(["machine-secret"]);
    for (const name of ["main", "grid"] as const) for (const c of SECRET_COMMANDS) expect(commandsOf(capability(name)).has(c), `${name}: ${c}`).toBe(false);
    const secret = commandsOf(capability("secret"));
    for (const c of SECRET_COMMANDS) expect(secret.has(c), c).toBe(true);
    // Nothing of machines, pairing or the hub besides.
    expect([...secret].filter((c) => /^(machine|pair|hub|socket|local_hub)/.test(c) && !SECRET_COMMANDS.includes(c))).toEqual([]);
    // What its page invokes, and what painting its theme and showing it
    // need, it is granted.
    const used = invokesIn("./machines/SecretWindow.tsx").map((i) => i.cmd);
    expect(used.filter((c) => !secret.has(c))).toEqual([]);
    expect(secret.has("desk_ready")).toBe(true);
    // A built-in theme: nothing of the saved settings or themes is read.
    for (const c of ["settings_load", "themes_list", "settings_save"]) expect(secret.has(c), c).toBe(false);
  });

  it("let the talking head's own window show, move and size itself and read its faces, and nothing more", () => {
    const face = capability("face");
    expect(face.windows).toEqual(["face"]);
    const granted = commandsOf(face);
    // What the face's own code invokes there; showing itself is `deskReady`'s.
    const own = new Set([...reachable(["./face/FaceWindow.tsx"])].filter((f) => f.startsWith("./face/")));
    const used = [...own].flatMap((file) => invokesIn(file).filter((i) => runs(own, file, i.within)).map((i) => i.cmd));
    expect(used).toEqual(["voice_face_model"]);
    expect([...granted].sort()).toEqual(["desk_ready", "voice_face_model", "window_background"]);
    expect([...identifiers(face)].filter((p) => !p.startsWith("allow-")).sort()).toEqual(["core:default", "core:window:allow-set-size", "core:window:allow-start-dragging"]);
    for (const name of ["main", "grid", "secret"] as const) expect(capability(name).windows).not.toContain("face");
  });

  it("let no window reach the updater itself: Desk's native side checks, downloads and installs, and refuses a development build", () => {
    for (const name of ["main", "grid"] as const) expect([...identifiers(capability(name))].filter((p) => p.startsWith("updater:"))).toEqual([]);
  });

  it("let no window send requests itself, only through Desk's native side", () => {
    for (const name of ["main", "grid"] as const) {
      const ids = capability(name).permissions.map((p) => (typeof p === "string" ? p : p.identifier));
      expect(ids.filter((p) => p.startsWith("http:"))).toEqual([]);
    }
    expect(Object.keys(pkg.dependencies)).not.toContain("@tauri-apps/plugin-http");
  });

  it("let the page reach no host but its own, in its policy", () => {
    const directives = Object.fromEntries(
      tauriConf.app.security.csp.split(";").map((d) => {
        const [name, ...values] = d.trim().split(/\s+/);
        return [name!, values];
      }),
    );
    for (const d of ["connect-src", "img-src", "media-src", "default-src", "font-src", "script-src"]) {
      const values = directives[d] ?? [];
      expect(values.filter((v) => ["https:", "http:", "wss:", "ws:", "*"].includes(v) || v.includes("*")), d).toEqual([]);
    }
    expect(directives["connect-src"]).toEqual(["'self'", "ipc:", "http://ipc.localhost"]);
  });
});
