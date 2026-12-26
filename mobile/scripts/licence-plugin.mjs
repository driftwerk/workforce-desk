import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { byText, licencesIn, tidy, withWhose } from "./licence-texts.mjs";

const desk = realpathSync(join(dirname(fileURLToPath(import.meta.url)), "../.."));
const read = (path) => readFileSync(path, "utf8");

/** The package `file` is of: its folder, and what its package.json says. */
const packageOf = (file) => {
  for (let folder = dirname(file); folder !== dirname(folder); folder = dirname(folder)) {
    const manifest = join(folder, "package.json");
    if (!existsSync(manifest)) continue;
    const says = JSON.parse(read(manifest));
    if (says.name) return { folder, ...says };
  }
  return null;
};

const authorOf = ({ author, repository, name }) => {
  const by = typeof author === "string" ? author : author?.name;
  return by ? `author: ${by}` : `see ${repository?.url ?? repository ?? `https://www.npmjs.com/package/${name}`}`;
};

const licencesOf = (made) => {
  const { folder, name, version, license = "Not said" } = made;
  const own = licencesIn(folder);
  // The renderers are under the licence of the repository they are in.
  const files = own.length > 0 || name !== "@workforce/rich" ? own : [join(folder, "../../LICENSE")];
  const parts = files.map((file) => ({
    of: `${name} ${version}`,
    licence: /^notice/i.test(basename(file)) ? "Notice" : license,
    // Vite's goes on with those of what builds the page, which isn't in it.
    text: read(file).split("\n# Licenses of bundled dependencies")[0],
  }));
  return withWhose(parts.length > 0 ? parts : [{ of: `${name} ${version}`, licence: license, text: `${name} is published without the text of its licence, ${license}.` }], authorOf(made));
};

/** The syntax colours' grammars are by others than the package they are in. */
const grammarsOf = (files) => {
  const kept = JSON.parse(read(join(desk, "mobile/licences/grammars.json"))).flatMap(({ of, ...licence }) => of.map((name) => [name, licence]));
  const licences = new Map(kept);
  const unknown = { licence: "Not said", text: "This Desk has no licence text for this grammar. It is from https://github.com/shikijs/textmate-grammars-themes" };
  return [...files]
    .flatMap((f) => /@shikijs\/langs\/dist\/[^/]+\.mjs$/.exec(f) ?? [])
    .map((path) => basename(path, ".mjs"))
    .map((name) => ({ of: `The grammar of ${name}`, ...(licences.get(name) ?? unknown) }));
};

/** Puts the licences of what a build takes into the page beside it, in
 *  licences/packages.json. */
export const packageLicences = () => ({
  name: "package-licences",
  apply: "build",
  generateBundle() {
    const files = new Set(
      [...this.getModuleIds()]
        .map((id) => id.replace(/^\0/, "").replace(/\?.*$/, ""))
        .filter((id) => id.startsWith("/") && existsSync(id))
        .map((id) => realpathSync(id)),
    );
    // What a build puts in of its own.
    files.add(realpathSync(join(desk, "node_modules/vite/package.json")));
    const packages = new Map([...files].map(packageOf).filter((p) => p && p.folder !== desk && p.folder !== join(desk, "mobile")).map((p) => [p.folder, p]));
    this.emitFile({
      type: "asset",
      fileName: "licences/packages.json",
      source: JSON.stringify(byText([...packages.values()].flatMap(licencesOf).concat(grammarsOf(files)).map((l) => ({ ...l, text: tidy(l.text) })))),
    });
  },
});
