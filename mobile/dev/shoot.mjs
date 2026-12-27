// node shoot.mjs <outdir> <name> <query> ...  (repeats in pairs), with the
// phone's stub served (npm run phone). W and H set the screen, BASE where
// the stub is, CHROME a Chrome or headless shell to drive.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [out, ...rest] = process.argv.slice(2);
const shots = [];
for (let i = 0; i < rest.length; i += 2) shots.push({ name: rest[i], query: rest[i + 1] });
const W = Number(process.env.W ?? 390);
const H = Number(process.env.H ?? 844);
const BASE = process.env.BASE ?? "http://127.0.0.1:5193";
const profile = mkdtempSync(join(tmpdir(), "phone-shot-"));
const port = Number(process.env.DEBUG_PORT ?? 9342);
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
const ws = new WebSocket(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0;
const pending = new Map();
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) pending.get(m.id)(m);
  if (process.env.DEBUG && m.method === "Runtime.exceptionThrown") console.error("EXC", JSON.stringify(m.params.exceptionDetails).slice(0, 800));
};
const send = (method, params = {}) =>
  new Promise((r) => {
    const n = ++id;
    pending.set(n, r);
    ws.send(JSON.stringify({ id: n, method, params }));
  });
await send("Runtime.enable");
await send("Emulation.setDeviceMetricsOverride", { width: W, height: H, deviceScaleFactor: 2, mobile: true });
for (const s of shots) {
  await send("Page.navigate", { url: `${BASE}/dev.html?${s.query}` });
  await wait(4500);
  const shot = await send("Page.captureScreenshot", { format: "png" });
  const file = join(out, `${s.name}.png`);
  writeFileSync(file, Buffer.from(shot.result.data, "base64"));
  console.log(file);
}
ws.close();
chrome.kill();
await wait(300);
rmSync(profile, { recursive: true, force: true });
