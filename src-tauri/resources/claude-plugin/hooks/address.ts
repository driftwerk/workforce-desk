// Where the hub hosting this session takes its hooks, if one does. It writes
// the address in a file only this user can read and names the file in
// DESK_HOOK_FILE. A hub from before that says it in DESK_USAGE_URL, and a
// terminal's shell carries its hooks' address, as desk-hook.sh finds it:
// DESK_HOOK_URL, or DESK_HOOK_BASE with the terminal's id and token.
//
// The hub looks for this file (hooks/address.ts) to tell a plugin that reads
// DESK_HOOK_FILE from one that needs DESK_USAGE_URL: keep its name.

export type Variable = "DESK_HOOK_FILE" | "DESK_USAGE_URL" | "DESK_HOOK_URL" | "DESK_HOOK_BASE" | "DESK_TERMINAL_ID" | "DESK_HOOK_TOKEN";

export interface Reads {
  env: { get: (name: Variable) => Promise<string | undefined> }
  fs: { read: (path: string) => Promise<string> }
}

/** The address in the hub's file, which is a curl config: its `url` line. */
async function inFile($: Reads, path: string): Promise<string | undefined> {
  const text = await $.fs.read(path).catch(() => "");
  return /^url = "([^"]+)"$/m.exec(text)?.[1];
}

// A function declaration: Claude Code follows `$` past an import into
// nothing else, and loads no module where it can't.
export async function hookUrl($: Reads): Promise<string | undefined> {
  const file = await $.env.get("DESK_HOOK_FILE");
  const said = file ? await inFile($, file) : undefined;
  if (said) return said;
  const usage = await $.env.get("DESK_USAGE_URL");
  if (usage) return usage;
  const hook = await $.env.get("DESK_HOOK_URL");
  if (hook) return hook;
  const [base, terminal, token] = await Promise.all([$.env.get("DESK_HOOK_BASE"), $.env.get("DESK_TERMINAL_ID"), $.env.get("DESK_HOOK_TOKEN")]);
  return base && terminal && token ? `${base}/hook/terminal/${terminal}/${token}` : undefined;
}
