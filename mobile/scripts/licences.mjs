#!/usr/bin/env node
// Writes the licences of what is in the phone app to mobile/licences, for its
// Licences page. CI has each made again, and fails when it differs.
//
//   mobile/scripts/licences.mjs crates|packages|fetched [--check]
//
// crates    The Rust the app is built from, by mobile/Cargo.lock: cargo-about
//           reads them, with the licences deny.toml allows.
// packages  What the page's build takes in, fonts too. Wants `npm ci`, and the
//           renderers built in workforce-public-desk at the commit hub.ref names.
// fetched   The speech library, by the version scripts/ios-speech.sh pins, and
//           what it is built with, by its own build files; Rust itself; and the
//           models that are under a licence whose text goes with them. Fetches
//           their sources; --check only compares the version.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const desk = join(dirname(fileURLToPath(import.meta.url)), "../..");
const [what, flag] = process.argv.slice(2);
const isCheck = flag === "--check";
const scratch = mkdtempSync(join(tmpdir(), "licences-"));
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));

const read = (path) => readFileSync(path, "utf8");
const tidy = (text) => text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").replace(/[ \t\f]+$/gm, "").replace(/^\n+|\n+$/g, "");
const fail = (why) => {
  console.error(`licences.mjs: ${why}`);
  process.exit(1);
};

/** The parts under each text once, in an order of their own. */
const byText = (parts) => {
  const texts = new Map();
  for (const { of, licence, text } of parts) {
    const same = texts.get(tidy(text)) ?? { of: new Set(), licence, text: tidy(text) };
    same.of.add(of);
    texts.set(same.text, same);
  }
  return [...texts.values()].map((t) => ({ ...t, of: [...t.of].sort() })).sort((a, b) => (a.of[0] < b.of[0] ? -1 : a.of[0] > b.of[0] ? 1 : a.text < b.text ? -1 : 1));
};

const keep = (name, licences) => {
  const file = join(desk, "mobile/licences", `${name}.json`);
  const now = `${JSON.stringify(licences, null, 1)}\n`;
  if (!isCheck) return writeFileSync(file, now);
  if (existsSync(file) && read(file) === now) return;
  const names = (json) => new Set(json.flatMap((l) => l.of));
  const [was, is] = [names(existsSync(file) ? JSON.parse(read(file)) : []), names(licences)];
  console.error("new:", [...is].filter((n) => !was.has(n)), "gone:", [...was].filter((n) => !is.has(n)));
  fail(`mobile/licences/${name}.json isn't what the app is made of now: run mobile/scripts/licences.mjs ${what}`);
};

/** The files in `folder` that say how its work may be used, with those in a
 *  folder of them. */
const licencesIn = (folder) =>
  readdirSync(folder, { withFileTypes: true })
    .filter((f) => /^(licen[cs]es?|copying|notice|ofl)([-_.].*)?$/i.test(f.name) && !f.name.endsWith(".rs"))
    .flatMap((f) => (f.isDirectory() ? readdirSync(join(folder, f.name)).map((inner) => join(folder, f.name, inner)) : [join(folder, f.name)]))
    .sort();

/** The text at `url`, or null when there is none. */
const fetchedText = (url) => {
  const { status, stdout, stderr } = spawnSync("curl", ["-fsSL", "--retry", "3", url], { encoding: "utf8" });
  if (status === 0) return stdout;
  return stderr.includes("404") ? null : fail(stderr);
};

/** The line of a licence's template that its user fills in: cargo-about gives
 *  the template when it finds no such licence in a crate. */
const BLANK = /^.*<(year|owner|copyright holders?)>.*\n+/gim;

/** What a crate says of its licence itself, or else its repository does, at the
 *  commit the crate was made from. */
const theirOwn = ({ name, version, repository, manifest_path }) => {
  const folder = dirname(manifest_path);
  const inIt = [folder, ...readdirSync(folder, { recursive: true, withFileTypes: true }).filter((f) => f.isDirectory()).map((f) => join(f.parentPath, f.name))].flatMap(licencesIn);
  if (inIt.length > 0) return inIt.map(read);
  const made = JSON.parse(read(join(folder, ".cargo_vcs_info.json"))).git.sha1;
  const at = /^https:\/\/github\.com\/([^/]+\/[^/.]+)/.exec(repository)?.[1];
  for (const file of ["LICENSE", "LICENSE.md"]) {
    const text = at && fetchedText(`https://raw.githubusercontent.com/${at}/${made}/${file}`);
    if (text) return [text];
  }
  return fail(`${name} ${version} has no licence in it, nor in its repository`);
};

const crates = () => {
  const allow = /^allow = \[([^\]]*)\]/m.exec(read(join(desk, "deny.toml")))[1];
  const config = join(scratch, "about.toml");
  writeFileSync(
    config,
    `accepted = [${allow}]\ntargets = ["aarch64-apple-ios"]\nignore-build-dependencies = true\nignore-dev-dependencies = true\nprivate = { ignore = true }\n`,
  );
  const args = ["about", "generate", "--fail", "--locked", "--workspace", "--format", "json", "--config", config, "--manifest-path", join(desk, "mobile/Cargo.toml")];
  const { licenses } = JSON.parse(execFileSync("cargo", args, { maxBuffer: 2 ** 28, stdio: ["ignore", "pipe", "inherit"] }));
  const parts = licenses.flatMap(({ id, text, used_by }) =>
    used_by.flatMap(({ crate }) => {
      const named = `${crate.name} ${crate.version}`;
      // The MPL wants it said where the source is.
      const of = id === "MPL-2.0" ? `${named} (https://crates.io/crates/${crate.name}/${crate.version})` : named;
      const whole = { of, licence: id, text: text.replace(BLANK, "") };
      return whole.text === text ? [whole] : [whole, ...theirOwn(crate).map((words) => ({ of, licence: crate.license, text: words }))];
    }),
  );
  const folders = new Map(licenses.flatMap((l) => l.used_by.map(({ crate }) => [`${crate.name} ${crate.version}`, dirname(crate.manifest_path)])));
  const notices = [...folders].flatMap(([of, folder]) =>
    readdirSync(folder)
      .filter((f) => /^notice/i.test(f))
      .map((f) => ({ of, licence: "Notice", text: read(join(folder, f)) })),
  );
  keep("crates", byText([...parts, ...notices]));
};

/** The folder of the package `file` is of. */
const packageOf = (file) => {
  for (let folder = dirname(file); folder !== dirname(folder); folder = dirname(folder)) {
    const manifest = join(folder, "package.json");
    if (existsSync(manifest) && JSON.parse(read(manifest)).name) return folder;
  }
  return fail(`${file} is of no package`);
};

const packages = async () => {
  const { build } = await import("vite");
  const files = new Set();
  const listens = {
    name: "licences",
    generateBundle() {
      for (const id of this.getModuleIds()) files.add(id.replace(/^\0/, "").replace(/\?.*$/, ""));
    },
  };
  await build({ configFile: join(desk, "mobile/vite.config.ts"), logLevel: "error", build: { write: false }, plugins: [listens] });
  const here = realpathSync(desk);
  const folders = new Set([...files].filter((f) => f.startsWith("/") && existsSync(f)).map((f) => packageOf(realpathSync(f))));
  // What a build puts in of its own.
  folders.add(realpathSync(join(desk, "node_modules/vite")));
  const parts = [...folders]
    .filter((folder) => folder !== here && folder !== join(here, "mobile"))
    .flatMap((folder) => {
      const { name, version, license } = JSON.parse(read(join(folder, "package.json")));
      const own = licencesIn(folder);
      // The renderers are under the licence of the repository they are in.
      const found = own.length > 0 ? own : name === "@workforce/rich" ? [join(folder, "../../LICENSE")] : [];
      if (found.length === 0) fail(`${name} ${version} (${license}) has no licence in it`);
      return found.map((file) => ({ of: `${name} ${version}`, licence: /^notice/i.test(basename(file)) ? "Notice" : license, text: read(file).split("\n# Licenses of bundled dependencies")[0] }));
    });
  keep("packages", byText(parts));
};

/** What the speech library's build files name, and the licence each is under;
 *  what isn't in the app is left out. */
const SPEECH = {
  eigen: ["MPL-2.0", ["COPYING.README", "COPYING.MPL2", "COPYING.BSD", "COPYING.APACHE", "COPYING.MINPACK"]],
  "hclust-cpp": ["BSD-2-Clause", ["LICENSE"]],
  json: ["MIT", ["LICENSE.MIT"]],
  "kaldi-decoder": ["Apache-2.0", ["LICENSE"]],
  "kaldi-native-fbank": ["Apache-2.0", ["LICENSE"]],
  kaldifst: ["Apache-2.0", ["LICENSE"]],
  kissfft: ["BSD-3-Clause", ["COPYING", "LICENSES/BSD-3-Clause"]],
  openfst: ["Apache-2.0", ["COPYING"]],
  "simple-sentencepiece": ["Apache-2.0", ["LICENSE"]],
  utf8proc: ["MIT", ["LICENSE.md"]],
};
const NOT_IN_IT = /^(onnxruntime.*|show-info|asio|websocketpp|portaudio|googletest|pybind11)$/;

const download = (url, sha256) => {
  const bytes = execFileSync("curl", ["-fsSL", "--retry", "3", url], { maxBuffer: 2 ** 28 });
  if (sha256 && createHash("sha256").update(bytes).digest("hex") !== sha256) fail(`${url} isn't what is pinned`);
  return bytes;
};

const unpacked = (name, url, sha256) => {
  const [archive, folder] = [join(scratch, `${name}.archive`), join(scratch, name)];
  writeFileSync(archive, download(url, sha256));
  if (url.endsWith(".zip")) execFileSync("unzip", ["-q", archive, "-d", folder]);
  else execFileSync("bash", ["-c", 'mkdir "$2" && tar xzf "$1" -C "$2"', "-", archive, folder]);
  return join(folder, readdirSync(folder)[0]);
};

const speech = (version) => {
  const root = unpacked("sherpa-onnx", `https://github.com/k2-fsa/sherpa-onnx/archive/refs/tags/v${version}.tar.gz`);
  const parts = [{ of: `sherpa-onnx ${version} (https://github.com/k2-fsa/sherpa-onnx)`, licence: "Apache-2.0", text: read(join(root, "LICENSE")) }];
  const seen = new Set();
  const take = (folder) => {
    const names = readdirSync(join(folder, "cmake")).filter((f) => f.endsWith(".cmake")).map((f) => f.replace(/\.cmake$/, ""));
    for (const name of names) {
      const build = read(join(folder, "cmake", `${name}.cmake`));
      const url = /_URL\s+"(https:[^"]+)"/.exec(build)?.[1];
      if (!url || NOT_IN_IT.test(name) || seen.has(name)) continue;
      if (!SPEECH[name]) fail(`sherpa-onnx ${version} is built with ${name}, which has no licence here`);
      seen.add(name);
      const [licence, files] = SPEECH[name];
      const its = unpacked(name, url, /SHA256=([0-9a-f]{64})/.exec(build)[1]);
      parts.push({ of: `${name} (${url})`, licence, text: files.map((f) => tidy(read(join(its, f)))).join("\n\n") });
      if (name.startsWith("kaldi-")) take(its);
    }
  };
  take(root);
  const missing = Object.keys(SPEECH).filter((name) => !seen.has(name));
  if (missing.length > 0) fail(`sherpa-onnx ${version} isn't built with ${missing}`);
  const runtime = /onnxruntime_version=\$\{[A-Z_]+:-([\d.]+)\}/.exec(read(join(root, "build-ios-shared-sherpa-with-static-onnxruntime.sh")))[1];
  const its = (file) => download(`https://raw.githubusercontent.com/microsoft/onnxruntime/v${runtime}/${file}`).toString();
  parts.push({ of: `ONNX Runtime ${runtime} (https://github.com/microsoft/onnxruntime)`, licence: "MIT", text: its("LICENSE") });
  keep("speech", byText(parts));
  // One after the other, as Microsoft has them.
  const notices = tidy(its("ThirdPartyNotices.txt")).split(/\n_{5,}\n/).map(tidy).filter(Boolean);
  keep("onnxruntime", notices.map((text) => ({ of: [], licence: "", text })));
};

const fetched = () => {
  const version = /^pinned=(.+)$/m.exec(read(join(desk, "mobile/scripts/ios-speech.sh")))[1];
  if (isCheck) {
    const kept = JSON.parse(read(join(desk, "mobile/licences/speech.json"))).flatMap((l) => l.of);
    return kept.some((of) => of.startsWith(`sherpa-onnx ${version} `)) || fail(`mobile/licences has another speech library than ${version}: run mobile/scripts/licences.mjs fetched`);
  }
  speech(version);
  const text = (url) => tidy(download(url).toString());
  keep("rust", [{ of: ["The Rust standard library"], licence: "MIT", text: text("https://raw.githubusercontent.com/rust-lang/rust/1.90.0/LICENSE-MIT") }]);
  keep("models", [
    { of: ["Silero VAD"], licence: "MIT", text: text("https://raw.githubusercontent.com/snakers4/silero-vad/master/LICENSE") },
    { of: ["Kokoro-82M"], licence: "Apache-2.0", text: text("https://www.apache.org/licenses/LICENSE-2.0.txt") },
  ]);
};

const does = { crates, packages, fetched }[what] ?? fail("say crates, packages or fetched");
await does();
