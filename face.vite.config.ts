// The talking head's playground (`npm run face`): Desk's face in the
// browser, saying text the computer reads aloud (macOS's `say`) or an audio
// file, with its mouths from Desk's own lips (crates/desk-voice/examples/
// lips.rs), and listening through the microphone.
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mergeConfig, type Connect, type Plugin } from "vite";
import base, { nonApp } from "./vite.config.ts";

const here = import.meta.dirname;
/** Built by `npm run face` before the server starts. */
const lips = join(process.env.CARGO_TARGET_DIR ?? join(here, "target"), "debug", "examples", process.platform === "win32" ? "lips.exe" : "lips");

/** The sample rates speech comes at, in Hz. */
const RATES = { least: 8_000, most: 192_000 };

/** What `command` prints, fed `input`. */
const run = (command: string, args: string[], input?: Buffer): Promise<Buffer> =>
  new Promise((done, fail) => {
    const child = spawn(command, args, { cwd: here, stdio: ["pipe", "pipe", "inherit"] });
    const out: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.on("error", fail);
    child.stdin.on("error", fail);
    child.on("close", (code) => (code === 0 ? done(Buffer.concat(out)) : fail(new Error(`${command} stopped with ${code}`))));
    child.stdin.end(input);
  });

const body = (req: Connect.IncomingMessage): Promise<Buffer> =>
  new Promise((done, fail) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => done(Buffer.concat(chunks)));
    req.on("error", fail);
  });

const answer =
  (handle: (req: Connect.IncomingMessage) => Promise<{ type: string; data: Buffer | string } | null>): Connect.NextHandleFunction =>
  (req, res) => {
    handle(req).then(
      (out) => {
        res.statusCode = out ? 200 : 501;
        res.setHeader("Content-Type", out?.type ?? "text/plain");
        res.end(out?.data ?? "Reading text aloud needs macOS's say.");
      },
      (e: unknown) => {
        res.statusCode = 500;
        res.setHeader("Content-Type", "text/plain");
        res.end(e instanceof Error ? e.message : String(e));
      },
    );
  };

const canSay = process.platform === "darwin";

/** Lines of `say -v ?`: "Name  en_GB  # Hello…". */
const VOICE = /^(.+?)\s+([a-z]{2,3}_[A-Z0-9]+)\s+#/;

const playground = (): Plugin => ({
  name: "face-playground",
  configureServer(server) {
    server.middlewares.use(
      "/face/lips",
      answer(async (req) => {
        const rate = Number(new URL(req.originalUrl ?? "", "http://playground").searchParams.get("rate"));
        if (!Number.isInteger(rate) || rate < RATES.least || rate > RATES.most) throw new Error("No sample rate");
        return { type: "application/json", data: await run(lips, [String(rate)], await body(req)) };
      }),
    );
    server.middlewares.use(
      "/face/voices",
      answer(async () => {
        if (!canSay) return null;
        const voices = (await run("say", ["-v", "?"])).toString().split("\n").flatMap((line) => {
          const m = VOICE.exec(line);
          return m && m[2]!.startsWith("en_") ? [{ name: m[1]!.trim(), locale: m[2] }] : [];
        });
        return { type: "application/json", data: JSON.stringify(voices) };
      }),
    );
    server.middlewares.use(
      "/face/say",
      answer(async (req) => {
        if (!canSay) return null;
        const { text, voice } = JSON.parse((await body(req)).toString()) as { text: string; voice: string };
        const dir = await mkdtemp(join(tmpdir(), "face-say-"));
        try {
          const file = join(dir, "said.wav");
          await run("say", [...(voice ? ["-v", voice] : []), "-o", file, "--file-format=WAVE", "--data-format=LEI16@24000", "--", text]);
          return { type: "audio/wav", data: await readFile(file) };
        } finally {
          await rm(dir, { recursive: true, force: true });
        }
      }),
    );
  },
});

const PAGE = "src/face/playground/index.html";

// The base config ignores every `.worktrees/` folder, this one's own too
// when it runs in a worktree; the playground ignores only the ones it holds.
const ignored = nonApp.map((glob) => (glob === "**/.worktrees/**" ? join(here, ".worktrees/**") : glob));

export default mergeConfig(
  { ...base, server: { ...base.server, watch: { ignored } }, optimizeDeps: { entries: [PAGE] } },
  { plugins: [playground()], server: { port: 5190, open: `/${PAGE}` } },
);
