// Desk's line in a Claude Code session the hub hosts: the tools the session
// asks Desk, the person and other sessions with (ask, tell, reply, inbox,
// peers), and the messages sent to it, submitted once it is idle. The hub
// defines the tools (GET <line>/tools) and runs every call (POST
// <line>/call); this module only carries them. Messages come from a long
// poll (GET <line>/next), each submitted as a prompt of its own and acked
// once Claude Code took it, or as dropped (the person interrupted), which
// sends it again. Outside a session or terminal the hub hosts, it does
// nothing.

export type Variable = "DESK_USAGE_URL" | "DESK_HOOK_URL" | "DESK_HOOK_BASE" | "DESK_TERMINAL_ID" | "DESK_HOOK_TOKEN";

export interface HttpResponse {
  status: number;
  ok: boolean;
  text: string;
}

export interface ToolSpec {
  name: string;
  description: string;
  inputSchema?: Record<string, unknown>;
  isDeferred?: boolean;
}

export type Submitted = { text: string } | { drop: string };

export interface Engine {
  env: { get: (name: Variable) => Promise<string | undefined> };
  http: { fetch: (url: string, init?: { method: string; headers?: Record<string, string>; body?: string }) => Promise<HttpResponse> };
  tool: { register: (tool: ToolSpec) => Promise<unknown> };
  prompt: { submit: (input: { text: string }) => Promise<Submitted> };
  clock: { every: (ms: number, fn: () => unknown) => unknown };
}

export interface ToolEvent {
  tool: string;
  [arg: string]: unknown;
}

export type CheckResult = { decision: "allow" | "ask" | "deny"; reason?: string };
export type CallResult = { result: unknown } | { deny: string };

type Next<E, R> = (e: E) => Promise<R>;

export interface On {
  (event: "session.start", hook: ($: Engine, e: unknown, next: Next<unknown, unknown>) => Promise<unknown>): void;
  (event: "tool.check", hook: ($: Engine, e: ToolEvent & { input?: unknown }, next: Next<ToolEvent, CheckResult>) => Promise<CheckResult>): void;
  (event: "tool.call", hook: ($: Engine, e: ToolEvent, next: Next<ToolEvent, CallResult>) => Promise<CallResult>): void;
}

/** What Claude Code names the plugin's tools: `mcp__<plugin>__<name>`. */
export const PREFIX = "mcp__desk__";

/** How often the module looks for a message when none is on its way. */
export const POLL_MS = 3000;

/** How often it tries the hub again while it hasn't reached it (Desk
 *  restarting or updating as the session starts or the module reloads). */
export const RETRY_MS = 10_000;

/** The keys a tool call carries beside the tool's own arguments. */
const RESERVED = new Set(["tool", "tool_use_id", "agentId", "requestMeta", "consent"]);

/** Where the hub hosting this session takes its hooks, if one does (as
 *  usage.ts finds it). */
const hookUrl = async ($: Engine): Promise<string | undefined> => {
  const usage = await $.env.get("DESK_USAGE_URL");
  if (usage) return usage;
  const hook = await $.env.get("DESK_HOOK_URL");
  if (hook) return hook;
  const [base, terminal, token] = await Promise.all([$.env.get("DESK_HOOK_BASE"), $.env.get("DESK_TERMINAL_ID"), $.env.get("DESK_HOOK_TOKEN")]);
  return base && terminal && token ? `${base}/hook/terminal/${terminal}/${token}` : undefined;
};

/** The session's line on the hub: its hook address, under `/line/`. */
export const lineOf = (hook: string): string => hook.replace("/hook/", "/line/");

const json = (r: HttpResponse): unknown => {
  try {
    return JSON.parse(r.text);
  } catch {
    return undefined;
  }
};

const UNREACHABLE = "Desk can't be reached right now; carry on without it.";

/** What the module knows of the session it runs in. */
interface Line {
  /** The session's line on the hub, once it is known. */
  url?: string;
  /** Desk's tools, by the names Claude Code calls them. */
  names: Set<string>;
  /** A poll is under way. */
  polling: boolean;
  /** Polling is scheduled (once, whatever reconnects). */
  ticking?: boolean;
  /** A start under way, for whoever needs the line meanwhile. */
  starting?: Promise<void>;
}

const post = ($: Engine, line: Line, path: string, body: unknown): Promise<HttpResponse> =>
  $.http.fetch(`${line.url}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

/** One message for the session, if one comes: submitted, then acked. */
const poll = async ($: Engine, line: Line): Promise<void> => {
  if (!line.url || line.polling) return;
  line.polling = true;
  try {
    const r = await $.http.fetch(`${line.url}/next?wait=20`);
    if (r.status !== 200) return;
    const next = json(r) as { id?: string; text?: string } | undefined;
    if (!next?.id || !next.text) return;
    const id = next.id;
    // Not awaited here: it resolves once the prompt is in (or queued
    // behind the turn running), and the poll goes on meanwhile.
    void $.prompt
      .submit({ text: next.text })
      .then((done) => post($, line, "/ack", { id, ok: !("drop" in done) }))
      .catch(() => post($, line, "/ack", { id, ok: false }).catch(() => undefined));
  } catch {
    // The hub restarted or is gone: the next tick asks again.
  } finally {
    line.polling = false;
  }
};

/** Registers the hub's line tools and starts polling for messages. The
 *  line counts as reached only once its tools are read. */
const start = async ($: Engine, line: Line): Promise<void> => {
  const hook = await hookUrl($).catch(() => undefined);
  if (!hook) return;
  const url = lineOf(hook);
  try {
    const r = await $.http.fetch(`${url}/tools`);
    const listed = r.status === 200 ? (json(r) as { tools?: ToolSpec[] } | undefined) : undefined;
    if (!listed?.tools) return;
    for (const t of listed.tools) {
      // Seen on every turn: Desk's tools are never behind a search.
      await $.tool.register({ name: t.name, description: t.description, inputSchema: t.inputSchema, isDeferred: false });
      line.names.add(`${PREFIX}${t.name}`);
    }
    line.url = url;
    if (!line.ticking) {
      line.ticking = true;
      $.clock.every(POLL_MS, () => poll($, line));
    }
  } catch {
    // Not reached: tried again (see `reach`).
  }
};

/** Whether the line is reached, starting it once more if it isn't: a
 *  reload (Desk updating) runs the module afresh while Claude Code keeps
 *  Desk's tools registered, so a first try with the hub down must not leave
 *  them unanswered for the rest of the session. */
const reach = async ($: Engine, line: Line): Promise<boolean> => {
  if (line.url) return true;
  line.starting ??= start($, line).finally(() => (line.starting = undefined));
  await line.starting;
  return !!line.url;
};

/** One of Desk's tools by its name, reached or not. */
const desks = (tool: string): boolean => tool.startsWith(PREFIX);

/** Runs one of Desk's tools on the hub; a long wait for an answer is asked
 *  again, a request at a time. */
const call = async ($: Engine, line: Line, e: ToolEvent): Promise<CallResult> => {
  const input = Object.fromEntries(Object.entries(e).filter(([k]) => !RESERVED.has(k)));
  try {
    let answer = json(await post($, line, "/call", { name: e.tool.slice(PREFIX.length), input })) as { result?: Record<string, unknown>; error?: string } | undefined;
    while (answer?.result?.more === true && typeof answer.result.id === "string") {
      answer = json(await $.http.fetch(`${line.url}/await/${answer.result.id}?wait=25`)) as typeof answer;
    }
    if (answer?.error) return { deny: answer.error };
    if (!answer || !("result" in answer)) return { deny: UNREACHABLE };
    // Claude Code takes a tool's result as text (or content blocks), and
    // refuses an object since 2.1.323; send the hub's result as JSON text.
    return { result: typeof answer.result === "string" ? answer.result : JSON.stringify(answer.result) };
  } catch {
    return { deny: UNREACHABLE };
  }
};

export const register = (on: On): void => {
  const line: Line = { names: new Set(), polling: false };

  on("session.start", async ($, e, next) => {
    // A session the hub hosts (one outside Desk has no hook address).
    if (!(await reach($, line)) && (await hookUrl($).catch(() => undefined))) {
      // Desk is restarting or updating: try again until it answers.
      $.clock.every(RETRY_MS, () => (line.url ? undefined : reach($, line)));
    }
    return next(e);
  });

  // Desk's own tools run without the session's permission dialog: exactly
  // those, never another server's tool that shares the prefix. One called
  // before the line is reached reaches it first.
  on("tool.check", async ($, e, next) => {
    if (desks(e.tool) && !line.names.has(e.tool)) await reach($, line);
    return line.names.has(e.tool) ? { decision: "allow", reason: "Desk's line" } : next(e);
  });

  on("tool.call", async ($, e, next) => {
    if (desks(e.tool) && !line.url) await reach($, line);
    if (line.names.has(e.tool) && line.url) return call($, line, e);
    // Desk's, but the hub is still out of reach: said so, not "no hook".
    if (desks(e.tool) && !line.url && (await hookUrl($).catch(() => undefined))) return { deny: UNREACHABLE };
    return next(e);
  });
};
