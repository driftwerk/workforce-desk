#!/usr/bin/env node
// Writes the licences of what is in the phone app to mobile/licences, for its
// Licences page. The page's own packages are licence-plugin.mjs's.
//
//   mobile/scripts/licences.mjs [crates|rust|fetched]   writes them, or all
//   mobile/scripts/licences.mjs --check                 changes and fetches nothing
//   mobile/scripts/licences.mjs rust --check            warns of another Rust
//
// crates   The Rust the app is built from, by mobile/Cargo.lock: cargo-about
//          reads them, with the licences deny.toml allows.
// rust     Rust's standard library, by the toolchain cargo runs here.
// fetched  The speech library, by the version scripts/ios-speech.sh pins, and
//          what it is built with, by its own build files; the speech models that
//          are under a licence whose text goes with them; and the grammars of
//          the page's syntax colours, which licence-plugin.mjs takes from.
//
// Wants the network, and for crates cargo-about and the Workforce hub beside
// this repository, as CONTRIBUTING.md has it. The check, which CI makes, wants
// a text for each crate by name, whatever its version: so an update alone
// doesn't fail it.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { allowed, byText, filled, licenceOf, licencesAmong, licencesIn, tidy, whose, withWhose, wordsOf } from "./licence-texts.mjs";

const desk = join(dirname(fileURLToPath(import.meta.url)), "../..");
const kept = join(desk, "mobile/licences");
const sums = join(kept, "SHA256SUMS");
const manifest = ["--manifest-path", join(desk, "mobile/Cargo.toml")];
const scratch = mkdtempSync(join(tmpdir(), "licences-"));
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));

const read = (path) => readFileSync(path, "utf8");
const run = (program, args) => execFileSync(program, args, { encoding: "utf8", maxBuffer: 2 ** 29, stdio: ["ignore", "pipe", "inherit"] });
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const fail = (why) => {
  console.error(`licences.mjs: ${why}`);
  process.exit(1);
};

const sumsKept = () => new Map(existsSync(sums) ? read(sums).trim().split("\n").map((line) => line.split("  ").reverse()) : []);

const keep = (name, licences) => {
  const file = `${name}.json`;
  const json = `${JSON.stringify(licences, null, 1)}\n`;
  writeFileSync(join(kept, file), json);
  const all = [...sumsKept().set(file, sha256(json))].sort(([a], [b]) => (a < b ? -1 : 1));
  writeFileSync(sums, all.map(([of, sum]) => `${sum}  ${of}\n`).join(""));
};

/** The text at `url`, or null when there is none. */
const textAt = (url) => {
  const { status, stdout, stderr } = spawnSync("curl", ["-fsSL", "--retry", "3", url], { encoding: "utf8", maxBuffer: 2 ** 28 });
  if (status === 0) return stdout;
  return stderr.includes("404") ? null : fail(stderr);
};
const fetchText = (url) => textAt(url) ?? fail(`${url} isn't there`);
const onGitHub = (repository, commit, file) => `https://raw.githubusercontent.com/${repository}/${commit}/${file}`;

// The crates

const pinnedSpeech = () => /^pinned=(.+)$/m.exec(read(join(desk, "mobile/scripts/ios-speech.sh")))[1];

const named = ({ name, version }) => `${name} ${version}`;

/** What goes into the app of the crates. Only `cargo tree` has just those: cargo
 *  metadata has every one some feature could bring. */
const cratesIn = () => {
  const how = ["--locked", "--offline", ...manifest];
  const tree = run("cargo", ["tree", "--workspace", "--target=aarch64-apple-ios", "--edges=normal", "--prefix=none", "--format={p}", ...how]);
  const inIt = new Set(tree.split("\n").map((line) => line.replace(/^(\S+) v(\S+).*$/, "$1 $2")));
  const { packages } = JSON.parse(run("cargo", ["metadata", "--format-version=1", "--filter-platform=aarch64-apple-ios", ...how]));
  const isDesks = ({ source, manifest_path }) => source === null && !relative(desk, manifest_path).startsWith("..");
  return packages.filter((crate) => inIt.has(named(crate)) && !isDesks(crate));
};

/** What a crate says of its licence itself, or else its repository does, at the
 *  commit the crate was made from. */
const theirOwn = ({ name, version, repository, manifest_path }) => {
  const folder = dirname(manifest_path);
  const folders = readdirSync(folder, { recursive: true, withFileTypes: true }).filter((f) => f.isDirectory()).map((f) => join(f.parentPath, f.name));
  const inIt = [folder, ...folders].flatMap(licencesIn);
  if (inIt.length > 0) return inIt.map(read);
  const { sha1 } = JSON.parse(read(join(folder, ".cargo_vcs_info.json"))).git;
  const at = /^https:\/\/github\.com\/([^/]+\/[^/.]+)/.exec(repository)?.[1];
  const text = at && ["LICENSE", "LICENSE.md"].reduce((found, file) => found ?? textAt(onGitHub(at, sha1, file)), null);
  return text ? [text] : fail(`${name} ${version} has no licence in it, nor in its repository`);
};

/** The licence of a crate that is in a repository beside Desk's. */
const besideDesk = ({ name, license, manifest_path }) => {
  for (let folder = dirname(manifest_path); folder !== dirname(folder); folder = dirname(folder)) {
    const files = licencesIn(folder).filter((file) => /^(licen[cs]e|notice)(\.\w+)?$/i.test(basename(file)));
    if (files.length > 0) return files.map((file) => ({ of: name, licence: license, text: read(file) }));
  }
  return fail(`${name} has no licence`);
};

const crates = () => {
  const config = join(scratch, "about.toml");
  writeFileSync(
    config,
    `accepted = ${JSON.stringify(allowed())}\ntargets = ["aarch64-apple-ios"]\nignore-build-dependencies = true\nignore-dev-dependencies = true\nprivate = { ignore = true }\n`,
  );
  const { licenses } = JSON.parse(run("cargo", ["about", "generate", "--fail", "--locked", "--workspace", "--format", "json", "--config", config, ...manifest]));
  const used = new Map();
  for (const { id, text, used_by } of licenses)
    for (const { crate } of used_by) {
      const of = named(crate);
      const { parts } = used.get(of) ?? used.set(of, { crate, parts: [] }).get(of);
      // The MPL wants it said where the source is.
      parts.push({ of: id === "MPL-2.0" ? `${of} (https://crates.io/crates/${crate.name}/${crate.version})` : of, licence: id, text: filled(text) });
      // cargo-about gives a licence's template when it finds none in a crate.
      if (filled(text) !== text) parts.push(...theirOwn(crate).map((words) => ({ of, licence: crate.license, text: words })));
    }
  const [beside, published] = [true, false].map((isBeside) => cratesIn().filter(({ source }) => (source === null) === isBeside));
  // cargo-about leaves some out that cargo builds.
  for (const crate of published.filter((c) => !used.has(named(c))))
    used.set(named(crate), { crate, parts: theirOwn(crate).map((text) => ({ of: named(crate), licence: crate.license, text })) });
  const all = [...used.values()];
  const authorOf = ({ authors, repository }) => {
    const by = [authors, ...all.filter(({ crate }) => crate.repository === repository).map(({ crate }) => crate.authors)].find((a) => a.length > 0);
    return by ? `author: ${by.join(", ").replace(/ <[^>]*>/g, "")}` : `see ${repository}`;
  };
  keep("crates", byText([...all.flatMap(({ crate, parts }) => withWhose(parts, authorOf(crate))), ...beside.flatMap(besideDesk)]));
};

// Rust itself

const plain = (html) =>
  html
    .replace(/<[^>]*>/g, "")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");

const rust = () => {
  const says = join(run("rustc", ["--print", "sysroot"]).trim(), "share/doc/rust");
  const version = run("rustc", ["--version"]).split(" ")[1];
  const [itself, ...others] = read(join(says, "COPYRIGHT-library.html")).split(/<h3>\W*/);
  const own = plain(itself.slice(itself.indexOf('id="longer-version"'), itself.indexOf('<h2 id="out-of-tree')).replace(/^[^>]*>/, "")).replace(/^\s+/gm, "").replace(/\n(?=File\/Directory:)/g, "\n\n");
  const itsOwn = ["MIT", "Apache-2.0", "Unicode-3.0", "LLVM-exception"].map((id) => ({
    of: `Rust’s standard library ${version}`,
    licence: id,
    text: filled(read(join(says, "licenses", `${id}.txt`))),
  }));
  const parts = others.flatMap((html) => {
    const of = `${/^[^<]*/.exec(html)[0].replace(/-(?=\d+\.\d)/, " ")}, in Rust’s standard library`;
    const said = (what) => plain(new RegExp(`<b>${what}:</b>(.*)</p>`).exec(html)?.[1] ?? "").trim();
    const texts = [...html.matchAll(/<pre>([\s\S]*?)<\/pre>/g)].map((m) => plain(m[1]));
    const words = texts.length > 0 ? texts : [`Its own files have no text of its licence, ${said("License")}: the MIT and Apache 2.0 licences are above.`];
    return withWhose(words.map((text) => ({ of, licence: said("License"), text })), said("Authors") ? `author: ${said("Authors").replace(/ <[^>]*>/g, "")}` : `see ${said("URL")}`);
  });
  keep("rust", [{ of: [`Rust’s standard library ${version}`], licence: "Apache-2.0 OR MIT", text: tidy(own) }, ...itsOwn.map((l) => ({ ...l, of: [l.of], text: tidy(l.text) })), ...byText(parts)]);
};

// The speech library

/** What its build files name, and the licence each is under; what isn't in the
 *  app is left out. */
const BUILT_WITH = {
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

/** The licences in a source's comments. */
const inComments = (source) =>
  [...source.matchAll(/\/\*([\s\S]*?)\*\//g)]
    .map((m) => m[1].replace(/^ ?\* ?/gm, ""))
    .filter((words) => /copyright \(c\)/i.test(words))
    .join("\n\n");

/** Others' code that is in those sources themselves, with its licence there. */
const COPIED_IN = {
  json: [["Hoehrmann’s UTF-8 decoder, Loitsch’s Grisu2, Hedley and Abseil", "MIT, CC0-1.0 and Apache-2.0", "README.md", (text) => /^## License\n([\s\S]*?)^The library is compliant/m.exec(text)[1].replace(/^<img.*\n/gm, "").replaceAll("&copy;", "©")]],
  kaldifst: [["libc++’s basic_filebuf", "NCSA OR MIT", "kaldifst/csrc/basic-filebuf.h", inComments]],
  "simple-sentencepiece": [
    ["darts-clone", "BSD-2-Clause", "ssentencepiece/csrc/darts.h", inComments],
    ["ThreadPool", "Zlib", "ssentencepiece/csrc/threadpool.h", inComments],
  ],
};

/** Work that sources only name as what they were made after. */
const MADE_AFTER = [
  ["Supertonic", "sherpa-onnx", "MIT", "Supertone-Inc/supertonic", "1e9799e964ea4c0dad7cde993b65c3c813a7b373"],
  ["CATT", "sherpa-onnx", "Apache-2.0", "abjadai/catt", "8d5330499feb85f6625e6af632141ed2ed6065fd"],
  ["cpp-base64", "sherpa-onnx", "Zlib", "ReneNyffenegger/cpp-base64", "951de609dbe27ce8864dfe47323c4ade96bee86e"],
  ["Whisper", "sherpa-onnx", "MIT", "openai/whisper", "86098128c0b4f24f0e2aa2994de830614b474227"],
  ["whisper.cpp", "sherpa-onnx and kaldi-native-fbank", "MIT", "ggerganov/whisper.cpp", "c331e9ca30b539cb5104150cabd654b6d6cd011c"],
];

/** What ONNX Runtime is built with and Microsoft's notices leave out. */
const UNNOTICED = { fp16: "MIT", fxdiv: "MIT", psimd: "MIT", pthreadpool: "BSD-2-Clause" };

const unpacked = (name, url, sum) => {
  const bytes = execFileSync("curl", ["-fsSL", "--retry", "3", url], { maxBuffer: 2 ** 28 });
  if (sum && sha256(bytes) !== sum) fail(`${url} isn't what is pinned`);
  const [archive, folder] = [join(scratch, `${name}.archive`), join(scratch, name)];
  writeFileSync(archive, bytes);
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
      if (!BUILT_WITH[name]) fail(`sherpa-onnx ${version} is built with ${name}, which has no licence here`);
      seen.add(name);
      const [licence, files] = BUILT_WITH[name];
      const its = unpacked(name, url, /SHA256=([0-9a-f]{64})/.exec(build)[1]);
      parts.push({ of: `${name} (${url})`, licence, text: files.map((f) => tidy(filled(read(join(its, f))))).join("\n\n") });
      for (const [what, under, file, words] of COPIED_IN[name] ?? [])
        parts.push({ of: `${what}, in ${name}`, licence: under, text: words(read(join(its, file))) || fail(`${name} has no licence in ${file}`) });
      if (name.startsWith("kaldi-")) take(its);
    }
  };
  take(root);
  const missing = Object.keys(BUILT_WITH).filter((name) => !seen.has(name));
  if (missing.length > 0) fail(`sherpa-onnx ${version} isn't built with ${missing}`);
  for (const [what, within, licence, repository, commit] of MADE_AFTER)
    parts.push({ of: `${what}, in ${within}`, licence, text: fetchText(onGitHub(repository, commit, "LICENSE")) });
  const runtime = /onnxruntime_version=\$\{[A-Z_]+:-([\d.]+)\}/.exec(read(join(root, "build-ios-shared-sherpa-with-static-onnxruntime.sh")))[1];
  const its = (file) => fetchText(onGitHub("microsoft/onnxruntime", `v${runtime}`, file));
  parts.push({ of: `ONNX Runtime ${runtime} (https://github.com/microsoft/onnxruntime)`, licence: "MIT", text: its("LICENSE") });
  keep("speech", byText(parts));
  // One after the other, as Microsoft has them, each with its name first.
  const notices = tidy(its("ThirdPartyNotices.txt")).split(/\n_{5,}\n/).map(tidy).filter(Boolean);
  const titled = notices.map((text) => ({ of: [/^\s*(.*?)(?:,? https?:.*| is| is licensed .*| Is Public Domain)?$/m.exec(text)[1]], licence: "", text }));
  const deps = its("cmake/deps.txt");
  const others = Object.entries(UNNOTICED).map(([name, licence]) => {
    const [, repository, commit] = new RegExp(`^${name};https://github\\.com/([^/]+/[^/]+)/archive/([0-9a-f]{40})\\.zip`, "m").exec(deps) ?? fail(`ONNX Runtime ${runtime} isn't built with ${name}`);
    return { of: [repository], licence, text: tidy(fetchText(onGitHub(repository, commit, "LICENSE"))) };
  });
  keep("onnxruntime", [...titled, ...others]);
};

const GRAMMARS = "https://registry.npmjs.org/tm-grammars/-/tm-grammars-1.32.22.tgz";
const GRAMMARS_SUM = "6d75b2699fe65499bfb81d7e002d79116f2e9d56c417d3fcdd128c239db9e1b1";

/** What the README of a TextMate bundle says of its use, or else that nothing
 *  does. */
const unlicensed = (name, source) => {
  const [, repository, commit] = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/blob\/([^/]+)/.exec(source) ?? [];
  const readme = repository?.startsWith("textmate/") && textAt(onGitHub(repository, commit, "README.mdown"));
  const [, text] = /^#+ License\n([\s\S]*?)(?=^#|(?![\s\S]))/m.exec(readme || "") ?? [];
  return { of: [name], licence: wordsOf(text ?? "").join(" AND ") || "Not said", text: tidy(text ?? `tm-grammars, which has this grammar, gives no licence for it. It is from ${source}`) };
};

/** Files that say how to use other work than the grammars, in the repositories
 *  Visual Studio Code has them from. */
const NOT_THE_GRAMMARS = {
  // The rest of the extension's. Its grammar is Visual Studio Code's of then,
  // made from an Atom package and changed since, and says in its own header
  // that it is under the MIT licence.
  "https://github.com/redhat-developer/vscode-java": ["LICENSE"],
  // What the rest of the extension has of others.
  "https://github.com/microsoft/vscode-mssql": ["ThirdPartyNotices.txt"],
  // Two grammars more, which tm-grammars doesn't have.
  "https://github.com/jlelong/vscode-latex-basics": ["cpp-bailout-license.txt", "markdown-latex-combined-license.txt"],
};

/** The files of the repository at `url`, at `commit` or, if none is given or it
 *  is there no more, at the last one; and which that was. */
const treeOf = (url, commit) => {
  const trees = join(scratch, "trees");
  const git = (...args) => run("git", ["-C", trees, ...args]).trim();
  if (!existsSync(trees)) run("git", ["init", "--quiet", "--bare", trees]);
  const fetches = (at) => {
    const { status, stderr } = spawnSync("git", ["-C", trees, "fetch", "--quiet", "--depth", "1", "--filter=blob:none", url, at], { encoding: "utf8" });
    return status === 0 || (stderr.includes("not our ref") ? false : fail(stderr));
  };
  if (!(commit && fetches(commit))) fetches("HEAD");
  return { commit: git("rev-parse", "FETCH_HEAD"), files: git("ls-tree", "-r", "-z", "--name-only", "FETCH_HEAD").split("\0").filter(Boolean) };
};

/** The licences of those Visual Studio Code has the grammars of `folder` from,
 *  as it names them beside the grammars at `commit`: the words it gives, and
 *  their own where those say more. */
const upstream = ([folder, commit]) => {
  const beside = (file) => textAt(onGitHub("microsoft/vscode", commit, `extensions/${folder}/${file}`));
  const says = JSON.parse((beside("cgmanifest.json") ?? beside("OSSREADME.json") ?? fail(`Visual Studio Code doesn't say where its ${folder} is from`)).replace(/^\s*\/\/.*$/gm, ""));
  const from = (says.registrations ?? says).map(({ component, repositoryURL, licenseDetail }) => ({ url: component?.git.repositoryUrl ?? repositoryURL, at: component?.git.commitHash, licenseDetail }));
  // CUDA's grammar isn't among those of tm-grammars.
  return from.filter(({ url }) => !url.endsWith("/cuda-cpp-grammar")).flatMap(({ url, at, licenseDetail }) => {
    const { commit: readAt, files } = treeOf(url, at ?? "HEAD");
    const given = licenseDetail && tidy(licenseDetail.flat().join("\n"));
    const own = licencesAmong(files, NOT_THE_GRAMMARS[url] ?? [])
      .map((file) => ({ file, text: tidy(filled(fetchText(onGitHub(url.replace("https://github.com/", ""), readAt, file.split("/").map(encodeURIComponent).join("/"))))) }))
      .filter(({ text }) => !given || wordsOf(text).length === 0 || wordsOf(text).some((licence) => !wordsOf(given).includes(licence)) || whose(text).some((line) => !given.includes(line.trim())));
    const texts = [...(given ? [{ file: "cgmanifest.json", text: given }] : []), ...own];
    if (texts.length === 0) fail(`${url} has no licence at ${readAt}, nor does Visual Studio Code give one. It has ${files.filter((file) => !file.includes("/")).join(", ")}`);
    const parts = texts.map(({ file, text }) => ({ licence: licenceOf(`${url}/${file}`, text), text }));
    return withWhose(parts, `see ${url}`).map((part) => ({ note: `Visual Studio Code has it from ${url}${at === readAt ? "" : `, read at ${readAt}`}`, ...part }));
  });
};

const grammars = () => {
  const folder = unpacked("tm-grammars", GRAMMARS, GRAMMARS_SUM);
  const [, ...parts] = read(join(folder, "NOTICE")).split(/^={50,}\n(?=Files: )/m);
  const licensed = parts.flatMap((says) => {
    const [, files, from, licence, text] = /^Files: +(.*)\nLicense: +(.*)\n(?:SPDX: +(.*)\n)?-{50,}\n([\s\S]*)$/.exec(says);
    const part = { of: files.split(", ").map((f) => f.replace(/\.json$/, "")), licence: licence && licence !== "NOASSERTION" ? licence : (wordsOf(text).join(" AND ") || from), text: tidy(filled(text)) };
    return withWhose([part], `see ${from}`);
  });
  const has = new Set(licensed.flatMap((l) => l.of));
  const sources = new Map(
    read(join(folder, "index.js"))
      .split(/^ {2}\{$/m)
      .map((says) => ["name", "source"].map((what) => new RegExp(`^ {4}${what}: '([^']+)'`, "m").exec(says)?.[1]))
      .filter(([name]) => name)
      .map(([name, source]) => [name, source ?? "https://github.com/shikijs/textmate-grammars-themes"]),
  );
  // The MPL wants it said where the source is.
  const said = licensed.flatMap((l) => (l.licence === "MPL-2.0" ? l.of.map((name) => ({ ...l, of: [name], note: `Its source: ${sources.get(name)}` })) : [l]));
  const inCode = Map.groupBy([...sources.keys()], (name) => /^https:\/\/github\.com\/microsoft\/vscode\/blob\/([^/]+)\/extensions\/([^/]+)\//.exec(sources.get(name))?.slice(1).reverse().join("@"));
  inCode.delete(undefined);
  const credits = [...inCode].flatMap(([at, names]) => upstream(at.split("@")).flatMap((part) => names.map((of) => ({ ...part, of }))));
  keep("grammars", [...said, ...[...sources].filter(([name]) => !has.has(name)).map(([name, source]) => unlicensed(name, source)), ...byText(credits)]);
};

const fetched = () => {
  speech(pinnedSpeech());
  grammars();
  keep("models", [
    { of: ["Silero VAD"], licence: "MIT", text: tidy(fetchText(onGitHub("snakers4/silero-vad", "v5.1.2", "LICENSE"))) },
    { of: ["Kokoro-82M", "VoxLock 1.1.1"], licence: "Apache-2.0", text: tidy(fetchText("https://www.apache.org/licenses/LICENSE-2.0.txt")) },
  ]);
};

// The check

const check = () => {
  for (const file of readdirSync(kept).filter((f) => f.endsWith(".json")))
    if (sumsKept().get(file) !== sha256(readFileSync(join(kept, file)))) fail(`mobile/licences/${file} isn't as this script wrote it: run mobile/scripts/licences.mjs, and commit mobile/licences`);
  const names = (name) => JSON.parse(read(join(kept, `${name}.json`))).flatMap((l) => l.of);
  const version = pinnedSpeech();
  if (!names("speech").some((of) => of.startsWith(`sherpa-onnx ${version} `)))
    fail(`mobile/licences is of another speech library than ${version}: run mobile/scripts/licences.mjs fetched, which wants only the network, and commit mobile/licences`);
  const has = new Set(names("crates").map((of) => of.split(" ")[0]));
  const missing = [...new Set(cratesIn().map((crate) => crate.name))].filter((name) => !has.has(name));
  if (missing.length > 0)
    fail(
      `mobile/licences has no licence of ${missing.join(", ")}: run mobile/scripts/licences.mjs crates, and commit mobile/licences. It wants the network, cargo-about (cargo install cargo-about@0.9.3 --locked --features cli), and the Workforce hub beside this repository, in workforce-public-desk, at the commit hub.ref names. See "The licences in the phone app" in CONTRIBUTING.md.`,
    );
};

/** Only warns: nothing pins the Rust the app is built with. */
const checkRust = () => {
  const [is, has] = [run("rustc", ["--version"]).split(" ")[1], JSON.parse(read(join(kept, "rust.json")))[0].of[0].split(" ").at(-1)];
  if (is !== has) console.log(`${process.env.GITHUB_ACTIONS ? "::warning::" : ""}The app is built with Rust ${is}, and mobile/licences has the licences of ${has}: with ${is}, run mobile/scripts/licences.mjs rust, and commit mobile/licences`);
};

const writes = { crates, rust, fetched };
const [what, flag] = process.argv.slice(2);
if (what === "--check") check();
else if (what === "rust" && flag === "--check") checkRust();
else if (what === undefined) Object.values(writes).forEach((write) => write());
else (writes[what] ?? fail("say crates, rust, fetched, --check or nothing"))();
