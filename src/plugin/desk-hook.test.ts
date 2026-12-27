// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const { execFileSync } = (await import("node:child_process" as string)) as {
  execFileSync: (file: string, args: string[], o: { input: string; env: Record<string, string>; encoding: "utf8" }) => string;
};
const { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = (await import("node:fs" as string)) as {
  chmodSync: (path: string, mode: number) => void;
  mkdtempSync: (prefix: string) => string;
  readFileSync: (path: string, enc: "utf8") => string;
  rmSync: (path: string, o: { recursive: boolean; force: boolean }) => void;
  writeFileSync: (path: string, text: string) => void;
};
const { tmpdir } = (await import("node:os" as string)) as { tmpdir: () => string };

const SCRIPT = "src-tauri/resources/claude-plugin/hooks/desk-hook.sh";
const URL = "http://127.0.0.1:9/hook/terminal/t1/k1";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(`${tmpdir()}/desk-hook-`);
  // A curl that keeps what it was run with, and answers.
  writeFileSync(
    `${dir}/curl`,
    `#!/bin/sh\nprintf '%s\\n' "$@" > "${dir}/args"\ncat <&3 > "${dir}/config"\ncat > "${dir}/body"\nprintf '{"ok":true}'\ncase "$*" in *http_code*) printf '\\n200';; esac\n`,
  );
  chmodSync(`${dir}/curl`, 0o755);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const run = (args: string[]) =>
  execFileSync("/bin/sh", [SCRIPT, ...args], { input: '{"hook_event_name":"Stop"}', env: { PATH: `${dir}:/usr/bin:/bin`, DESK_HOOK_URL: URL }, encoding: "utf8" });
const kept = (name: string) => readFileSync(`${dir}/${name}`, "utf8");

describe("desk-hook.sh", () => {
  it.each([[["10"]], [["10", "60"]]])("posts the event where the shell says, which curl reads from a descriptor (%j)", (args) => {
    expect(run(args).trim()).toBe('{"ok":true}');
    expect(kept("body")).toBe('{"hook_event_name":"Stop"}');
    expect(kept("config")).toBe(`url = "${URL}"\n`);
    expect(kept("args")).toContain("/dev/fd/3");
    expect(kept("args")).not.toContain("http://");
  });
});
