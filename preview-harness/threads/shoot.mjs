// node shoot.mjs <outdir> <name> <query> [js-before-shot] ...  (repeats in triples)
// W and H set the window; CHROME a Chrome or headless shell to drive; PAGE
// the harness page, else the Threads one on HARNESS_PORT (5207 unless said).
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [out, ...rest] = process.argv.slice(2);
const shots = [];
for (let i = 0; i < rest.length; i += 3) shots.push({ name: rest[i], query: rest[i + 1], js: rest[i + 2] || "" });
const W = Number(process.env.W ?? 1440);
const H = Number(process.env.H ?? 900);
const profile = mkdtempSync(join(tmpdir(), "threads-shot-"));
const port = Number(process.env.DEBUG_PORT ?? 9341);
const harness = process.env.PAGE ?? `http://127.0.0.1:${process.env.HARNESS_PORT ?? 5207}/preview-harness/threads/index.html`;
const chrome = spawn(process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", [
  "--headless=new",
  `--remote-debugging-port=${port}`,
  `--user-data-dir=${profile}`,
  `--window-size=${W},${H}`,
  "--hide-scrollbars",
  "about:blank",
]);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let targets = [];
for (let i = 0; i < 50; i++) {
  try {
    targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
    if (targets.some((t) => t.type === "page")) break;
  } catch {}
  await wait(200);
}
const page = targets.find((t) => t.type === "page");
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0;
const pending = new Map();
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) pending.get(m.id)(m);
  if (process.env.DEBUG && m.method === "Runtime.exceptionThrown") console.error("EXC", JSON.stringify(m.params.exceptionDetails).slice(0, 800));
  if (process.env.DEBUG && m.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(m.params.type)) console.error("CON", JSON.stringify(m.params.args.map((a) => a.value ?? a.description)).slice(0, 500));
};
const send = (method, params = {}) =>
  new Promise((r) => {
    const n = ++id;
    pending.set(n, r);
    ws.send(JSON.stringify({ id: n, method, params }));
  });
await send("Runtime.enable");
await send("Emulation.setDeviceMetricsOverride", { width: W, height: H, deviceScaleFactor: 2, mobile: false });
for (const s of shots) {
  await send("Page.navigate", { url: `${harness}?${s.query}` });
  await wait(3000);
  if (s.js) {
    const r = await send("Runtime.evaluate", { expression: `(async () => { ${s.js} })()`, awaitPromise: true });
    if (r.result?.exceptionDetails) console.error(s.name, JSON.stringify(r.result.exceptionDetails).slice(0, 400));
    await wait(800);
  }
  const shot = await send("Page.captureScreenshot", { format: "png" });
  const file = join(out, `${s.name}.png`);
  writeFileSync(file, Buffer.from(shot.result.data, "base64"));
  console.log(file);
}
ws.close();
chrome.kill("SIGKILL");
await wait(300);
try {
  rmSync(profile, { recursive: true, force: true });
} catch {
  // Chrome's helpers may still be writing to it: the system clears it.
}
// They can keep its pipes open too, so this doesn't wait on them.
process.exit(0);
