// @vitest-environment node
import { build, createServer } from "vite";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { packageLicences, refused } from "../scripts/licence-plugin.mjs";
import { filled, licenceOf, licencesAmong, wordsOf, saysWhose, wantsWhose } from "../scripts/licence-texts.mjs";
import { LICENCES, type Licence, type LicencesOf } from "./licences";

const realFetch = fetch;
/** What is in the app, as text. */
let shipped = "";
const all = {} as Record<LicencesOf, Licence[]>;
const names = (of: LicencesOf) => all[of].flatMap((l) => l.of.map((name) => name.replace(/ [\d(].*$/, "")));
const words = (of: LicencesOf, name: string) => all[of].filter((l) => l.of.some((n) => n.startsWith(name))).map((l) => `${l.note ?? ""}\n${l.text}`).join("\n");

beforeAll(async () => {
  const built = await build({ configFile: "mobile/vite.config.ts", logLevel: "error", build: { write: false } });
  const { output } = built as Extract<typeof built, { output: unknown }>;
  shipped = output.map((o) => (o.type === "chunk" ? o.code : String(o.source))).join("\n");
  const packages = output.find((o) => o.fileName === "licences/packages.json");
  vi.stubGlobal("fetch", async (url: string) => {
    expect(url).toBe(packages?.fileName);
    return new Response(packages?.type === "asset" ? (packages.source as string) : null);
  });
  for (const of of Object.keys(LICENCES) as LicencesOf[]) all[of] = await LICENCES[of].load();
}, 60_000);

describe("the licences in the app", () => {
  it("each have a name and their words", () => {
    for (const licences of Object.values(all)) {
      expect(licences.length).toBeGreaterThan(0);
      expect(licences.filter((l) => l.text.trim() === "" || l.of.length === 0 || l.of.some((name) => name.trim() === ""))).toEqual([]);
    }
  });

  it("say whose each work is, or that nobody did", () => {
    for (const [of, licences] of Object.entries(all)) {
      const said = new Set(licences.filter((l) => l.note || saysWhose(l.text)).flatMap((l) => l.of));
      expect([of, licences.filter((l) => wantsWhose(l.licence)).flatMap((l) => l.of).filter((name) => !said.has(name))]).toEqual([of, []]);
      expect(licences.filter((l) => /<(year|owner|copyright holders?)>|\[(year|fullname)\]/i.test(l.text)).flatMap((l) => l.of)).toEqual([]);
    }
  });

  it("tell a line that says whose it is from a licence’s own talk of copyright", () => {
    for (const line of ["Copyright (c) 2016 Dropbox, Inc.", "Copyright © 2004-2017 by René Nyffenegger", "Copyright Amazon.com, Inc.", "Copyright In-Q-Tel, Inc.", "Copyright (c) .NET Foundation and Contributors", "Copyright .NET Foundation", "Copyright @scope authors", "Copyright (c) 2020 On Semiconductor", "Copyright For Good Ltd", "(C) 2024 Trifecta Tech Foundation", "Copyright: Daniel Müllner, 2011", "Copyright The Rust Project Developers", "(MIT) Copyright (c) Titus Wormer <t@example.com>"]) expect([line, saysWhose(line)]).toEqual([line, true]);
    expect(["MIT", "ISC AND (Apache-2.0 OR ISC)", "Apache-2.0 AND MIT"].filter((l) => !wantsWhose(l))).toEqual([]);
    expect(["Apache-2.0", "MIT OR Apache-2.0", "MIT/Apache-2.0", "MPL-2.0"].filter(wantsWhose)).toEqual([]);
    for (const line of ["The above copyright notice shall be included", "THE COPYRIGHT HOLDERS BE LIABLE", "Copyright (c) <year> <owner>", "Copyright [yyyy] [name of copyright owner]", "Copyright (c) [year] [fullname]", "(C) <organization>", "Copyright (C) <organization>", "applicable copyright doctrines of fair use", "copyright rights in the work", "subject to copyright. All rights", "COPYRIGHT AND PERMISSION NOTICE", "retain the above copyright", ""])
      expect([line, saysWhose(line)]).toEqual([line, false]);
  });

  it("are of the speech library and all that is copied into it", () => {
    expect(names("speech").sort()).toEqual([
      "CATT, in sherpa-onnx",
      "Hoehrmann’s UTF-8 decoder, Loitsch’s Grisu2, Hedley and Abseil, in json",
      "ONNX Runtime",
      "Supertonic, in sherpa-onnx",
      "ThreadPool, in simple-sentencepiece",
      "Whisper, in sherpa-onnx",
      "cpp-base64, in sherpa-onnx",
      "darts-clone, in simple-sentencepiece",
      "eigen",
      "hclust-cpp",
      "json",
      "kaldi-decoder",
      "kaldi-native-fbank",
      "kaldifst",
      "kissfft",
      "libc++’s basic_filebuf, in kaldifst",
      "openfst",
      "sherpa-onnx",
      "simple-sentencepiece",
      "utf8proc",
      "whisper.cpp, in sherpa-onnx and kaldi-native-fbank",
    ]);
    expect(words("speech", "darts-clone")).toContain("Copyright (c) 2008-2014, Susumu Yata");
    expect(words("speech", "Supertonic")).toContain("Copyright (c) 2025 Supertone Inc.");
    expect(words("speech", "ThreadPool")).toContain("Copyright (c) 2012 Jakob Progsch");
    expect(names("onnxruntime")).toEqual(expect.arrayContaining(["protocolbuffers/protobuf", "google/pthreadpool", "Maratyszcza/FP16", "Maratyszcza/FXdiv", "Maratyszcza/psimd"]));
  });

  it("are of the crates, Rust and the hub’s own library", () => {
    expect(names("crates")).toEqual(expect.arrayContaining(["tauri", "ureq", "rustls", "tokio"]));
    expect(words("crates", "workforce-phone-link")).toContain("Elastic License 2.0");
    expect(words("crates", "workforce-phone-link")).not.toContain("Licence FAQ");
    for (const name of ["objc2", "block2", "objc2-encode", "objc2-foundation"]) expect(words("crates", `${name} `)).toContain("No copyright line published; author: Mads Marquart");
    expect(names("rust").join()).toMatch(/gimli.*hashbrown.*rustc-demangle/);
  });

  it("are of what the page is built with, its fonts and its grammars", () => {
    expect(names("packages")).toEqual(expect.arrayContaining(["react", "echarts", "@workforce/rich", "@fontsource-variable/figtree", "The grammar of toml", "The grammar of rust"]));
    expect(names("packages")).not.toContain("The grammar of ada");
  });

  it("leave out the grammars whose licence isn’t on the allowed list, and keep those that use them", () => {
    for (const name of ["nginx", "glsl"]) {
      expect(names("packages")).not.toContain(`The grammar of ${name}`);
      expect(shipped).not.toMatch(new RegExp(`(keyword|storage|support)[\\w.-]*\\.${name}\\b`));
    }
    for (const name of ["cpp", "ruby"]) expect(shipped).toMatch(new RegExp(`keyword[\\w.-]*\\.${name}\\b`));
    expect(words("packages", "The grammar of yaml")).toContain("Permission to copy, use, modify, sell and distribute");
  });

  it("credit those Visual Studio Code has its grammars from", () => {
    for (const [name, whose] of [
      ["rust", "Copyright (c) 2020 Dustin Pomerleau"],
      ["go", "Copyright (c) 2023 Furkan Ozalp"],
      ["ini", "Copyright (c) textmate-ini.tmbundle project authors"],
      ["xml", "Copyright (c) 2014 GitHub Inc."],
    ] as const) {
      expect(words("packages", `The grammar of ${name}`)).toContain(whose);
      expect(words("packages", `The grammar of ${name}`)).toContain("Copyright (c) 2015 - present Microsoft Corporation");
    }
    // The hub's renderers may have C++'s and Ruby's built in, with their notices.
    for (const whose of ["Copyright (c) 2019 Jeff Hykin", "Copyright (c) 2022-present, Shopify Inc.", "Copyright (c) 2016 Peng Lv"]) expect(words("packages", "")).toContain(whose);
  });

  it("are told by their words, not by what others call them", () => {
    const mit = "Permission is hereby granted, free of charge, to any person obtaining a copy of this";
    const textMate = "Permission to copy, use, modify, sell and distribute this\nsoftware is granted.";
    const eclipse = "Eclipse Public License - v 2.0";
    expect(wordsOf(mit)).toEqual(["MIT"]);
    expect(wordsOf(`${mit}\n${textMate}`)).toEqual(["MIT", "TextMate bundle licence"]);
    expect(wordsOf("Redistribution and use in source and binary forms\nNeither the name of X nor")).toEqual(["BSD-3-Clause"]);
    expect(wordsOf(`> ${mit.replace(" any person", "\n> any person")}`)).toEqual(["MIT"]);
    expect(wordsOf("All rights reserved.")).toEqual([]);

    const own = { licence: "MIT", text: mit };
    expect(refused("html", [own, { licence: "TextMate bundle licence", text: textMate }])).toBeUndefined();
    expect(refused("html", [own, { licence: "TextMate bundle licence", text: "All rights reserved." }])).toBe("not known, though called TextMate bundle licence");
    expect(refused("java", [own, { licence: "MIT", text: eclipse }])).toBe("EPL-2.0");
    expect(refused("java", [own, { licence: "MIT AND EPL-2.0", text: `${mit}\n${eclipse}` }])).toBe("EPL-2.0");
    expect(refused("docker", [own, { licence: "Notice", text: "Made at Docker, Inc." }])).toBeUndefined();
    expect(refused("yaml", [{ licence: "TextMate bundle licence", text: textMate }])).toBeUndefined();
    expect(refused("yaml", [{ licence: "TextMate bundle licence", text: "All rights reserved." }])).toBe("not known, though called TextMate bundle licence");
    expect(refused("llvm", [{ licence: "MIT AND Apache-2.0", text: mit }])).toBeUndefined();
    expect(refused("erb", [{ licence: "TextMate bundle licence", text: textMate }])).toBe("TextMate bundle licence");
    expect(refused("brand-new", [])).toBe("not known");
  });

  it("aren't taken for one they only speak of", () => {
    const mpl = 'Mozilla Public License Version 2.0\n1.12. "Secondary License"\n    means either the GNU General Public License, Version 2.0, the GNU Lesser\n    General Public License, Version 2.1, the GNU Affero General Public\n    License, Version 3.0, or any later versions of those\n    licenses.\n1.13. "Source Code Form"';
    expect(wordsOf(mpl)).toEqual(["MPL-2.0"]);
    expect(wordsOf(mpl.replace("either the GNU", "the GNU"))).toEqual(["MPL-2.0", "GPL"]);
    expect(wordsOf(`${mpl}\nGNU General Public License`)).toEqual(["MPL-2.0", "GPL"]);
    expect(wordsOf('Apache License, Version 2.0\nif you combine or link compiled forms of this Software with software that\nis licensed under the GPLv2 ("Combined Software") and if a Section\nconflicts with the conditions of the GPLv2, you may')).toEqual(["Apache-2.0"]);
    for (const text of ["Parts are under GPL-3.0.", "AGPLv3", "LGPL 2.1", "GPL version 3", "GPL, version 2", "GNU GPL", "released\nunder the GPL", "GNU LGPL"]) expect(wordsOf(text)).toEqual(["GPL"]);
  });

  it("are named by the file they are in, or stop the script", () => {
    expect(licenceOf("LICENSE", "Permission is hereby granted, free of charge, to any person obtaining a copy")).toBe("MIT");
    expect(licenceOf("NOTICE", "Made at Docker, Inc.")).toBe("Notice");
    expect(licenceOf("docs/NOTICE.txt", "Parts are under GPL-3.0.")).toBe("GPL");
    expect(() => licenceOf("LICENSE", "Ask us first.")).toThrow("LICENSE has the words of no licence known here");
  });

  it("are found under any name in a repository", () => {
    const files = ["README.md", "MIT-LICENSE", "Third Party Notices.txt", "UNLICENSE", "COPYING", "LICENSES/MIT.txt", "src/LICENSE", "cpp-license.txt", "license.js"];
    expect(licencesAmong(files, ["cpp-license.txt"])).toEqual(["MIT-LICENSE", "Third Party Notices.txt", "UNLICENSE", "COPYING", "LICENSES/MIT.txt"]);
    expect(() => licencesAmong(files, ["gone.txt"])).toThrow("gone.txt isn't there any more");
    expect(licencesAmong(["README.md"], [])).toEqual([]);
  });

  it("have those Visual Studio Code gives without a commit at the one they were read at", () => {
    for (const name of ["xml", "ini"]) expect(words("packages", `The grammar of ${name}`)).toMatch(/Visual Studio Code has it from https:\/\/github\.com\/\S+, read at [0-9a-f]{40}/);
    expect(words("packages", "The grammar of typescript")).toContain("Copyright (c) 2015 Andres Suarez");
    expect(words("packages", "The grammar of docker")).toContain("Copyright 2012-2017 Docker, Inc.");
  });

  it("lose only the copyright line of a template nobody filled in", () => {
    const rest = "Neither the name of the <organization> nor the names of its contributors may be used\n";
    expect(filled(`Copyright (c) <year>, <organization>\n\n${rest}`)).toBe(rest);
    expect(filled(`  (c) [year] [fullname]\n${rest}`)).toBe(rest);
  });

  it("stop a build that ships a grammar whose licence isn’t allowed, or isn’t known", async () => {
    const shipping = (name: string) =>
      build({
        configFile: false,
        logLevel: "silent",
        build: { write: false, rolldownOptions: { input: `/@shikijs/langs/dist/${name}.mjs` } },
        plugins: [{ name: "grammar", resolveId: (id) => id, load: () => "export default []" }, packageLicences()],
      });
    await expect(shipping("rust")).resolves.toBeDefined();
    await expect(shipping("yaml")).resolves.toBeDefined();
    await expect(shipping("ada")).rejects.toThrow("ada (GPL-3.0)");
    await expect(shipping("erb")).rejects.toThrow("erb (TextMate bundle licence)");
    await expect(shipping("brand-new")).rejects.toThrow("brand-new (not known)");
  });

  it("are of a package whose maker filled nothing in, or said its licence as they once were", async () => {
    const made = await build({
      configFile: false,
      logLevel: "silent",
      build: { write: false, rolldownOptions: { input: "mobile/scripts/testing/unfilled/index.js" } },
      plugins: [packageLicences()],
    });
    const { output } = made as Extract<typeof made, { output: unknown }>;
    const asset = output.find((o) => o.fileName === "licences/packages.json");
    const its = (JSON.parse(asset?.type === "asset" ? String(asset.source) : "[]") as Licence[]).filter((l) => l.of.includes("unfilled 1.0.0"));
    expect(its).toEqual([{ of: ["unfilled 1.0.0"], licence: "MIT", note: "No copyright line published; author: Sam", text: expect.stringMatching(/^MIT License\n\nPermission is hereby granted/) }]);
  });

  it("come from the dev server too", async () => {
    const server = await createServer({ configFile: "mobile/vite.config.ts", logLevel: "silent", cacheDir: ".vite/licences-test", server: { port: 0, strictPort: false } });
    try {
      await server.listen();
      const answer = await realFetch(new URL("licences/packages.json", server.resolvedUrls?.local[0]));
      expect(answer.headers.get("content-type")).toBe("application/json");
      expect(await answer.json()).toEqual(all.packages);
    } finally {
      await server.close();
    }
  }, 60_000);

  it("are the whole of the models’ and of Desk’s", () => {
    expect(words("models", "Silero")).toContain("Permission is hereby granted, free of charge");
    expect(words("models", "Kokoro")).toContain("TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION");
    expect(words("models", "VoxLock")).toBe(words("models", "Kokoro"));
    expect(words("desk", "Desk")).toContain("PolyForm Shield License");
  });
});
