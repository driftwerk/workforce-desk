import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { allowed, byText, filled, licencesIn, wordsOf, TEXTMATE, tidy, withWhose } from "./licence-texts.mjs";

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

/** Old packages give theirs as `{ type }`, or as several. */
const licenceSaid = ({ license, licenses }) => {
  const types = [license ?? licenses ?? []].flat().map((one) => one.type ?? one);
  return types.length > 0 ? types.join(" OR ") : "Not said";
};

const licencesOf = (made) => {
  const { folder, name, version } = made;
  const license = licenceSaid(made);
  const own = licencesIn(folder);
  // The renderers are under the licence of the repository they are in; their
  // build may have in it that of others' work they were built with.
  const files = own.length > 0 || name !== "@workforce/rich" ? own : [join(folder, "../../LICENSE"), ...licencesIn(join(folder, "dist"))];
  const parts = files.map((file) => ({
    of: `${name} ${version}`,
    licence: /^(notice|license-grammars)/i.test(basename(file)) ? "Notice" : license,
    // Vite's goes on with those of what builds the page, which isn't in it.
    text: filled(tidy(read(file)).split("\n# Licenses of bundled dependencies")[0]),
  }));
  return withWhose(parts.length > 0 ? parts : [{ of: `${name} ${version}`, licence: license, text: `${name} is published without the text of its licence, ${license}.` }], authorOf(made));
};

/** Grammars Desk may not ship by their licence, with the scope others know them
 *  by: C++ colours GLSL within its strings. In their place is one without rules,
 *  so that what is in them is plain text. */
const LEFT_OUT = { nginx: "source.nginx", glsl: "source.glsl" };

/** Grammars under a licence that isn't on the allowed list, but was read: this
 *  one lets anybody copy, change, sell and pass on the work, on no condition. */
const READ = { toml: TEXTMATE, yaml: TEXTMATE };

/** Why the grammar `name` may not be shipped, if so, by the licences kept of
 *  it: its own first, then those of what it was made from, by their words. */
export const refused = (name, [own, ...madeFrom]) => {
  const may = allowed();
  const unlike = ({ licence }) => `not known, though called ${licence}`;
  if (!own) return "not known";
  if (own.licence === TEXTMATE && !wordsOf(own.text).includes(TEXTMATE)) return unlike(own);
  if (!own.licence.split(" AND ").every((licence) => may.includes(licence) || READ[name] === licence)) return own.licence;
  return madeFrom
    .map((from) => {
      const words = wordsOf(from.text);
      if (words.length === 0) return from.licence === "Notice" ? undefined : unlike(from);
      return words.find((licence) => licence !== TEXTMATE && !may.includes(licence));
    })
    .find(Boolean);
};

/** The syntax colours' grammar that `id` is the module of, if it is. */
const grammarOf = (id) => /@shikijs\/langs\/dist\/([^/]+)\.mjs$/.exec(id)?.[1];

/** The licences of the grammars `names`, which are by others than the package
 *  they are in; or `refuse`s those that Desk may not ship. */
const grammarsOf = (names, refuse) => {
  const all = JSON.parse(read(join(desk, "mobile/licences/grammars.json")));
  const kept = new Map(names.map((name) => [name, all.filter(({ of }) => of.includes(name))]));
  const not = names.map((name) => [name, refused(name, kept.get(name))]).filter(([, why]) => why);
  if (not.length > 0)
    refuse(
      `The page would ship grammars whose licence isn't on deny.toml's list: ${not.map(([name, why]) => `${name} (${why})`).join(", ")}. Leave them out, in LEFT_OUT of mobile/scripts/licence-plugin.mjs; or if one isn't known, have licences.mjs fetch the tm-grammars it is in, and run mobile/scripts/licences.mjs fetched.`,
    );
  return names.flatMap((name) => kept.get(name).map((licence) => ({ ...licence, of: `The grammar of ${name}` })));
};

const PACKAGES = "licences/packages.json";

/** Puts the licences of what a build takes into the page beside it, in
 *  licences/packages.json, and leaves out the grammars Desk may not ship. The
 *  dev server has them from a build of its own, made when they are asked for: that
 *  one is for development, so it has a few packages more than the app. */
export const packageLicences = () => ({
  name: "package-licences",
  enforce: "pre",
  configureServer({ config, middlewares }) {
    let made;
    const make = async () => {
      const { build } = await import("vite");
      const { output } = await build({ configFile: config.configFile, mode: config.mode, logLevel: "error", build: { write: false } });
      return output.find(({ fileName }) => fileName === PACKAGES).source;
    };
    middlewares.use(`/${PACKAGES}`, (_, answer, next) => {
      made ??= make();
      made.then(
        (json) => answer.setHeader("Content-Type", "application/json").end(json),
        (error) => {
          made = undefined;
          next(error);
        },
      );
    });
  },
  load(id) {
    const name = grammarOf(id);
    return LEFT_OUT[name] ? `export default ${JSON.stringify([{ name, scopeName: LEFT_OUT[name], patterns: [], repository: {} }])}` : null;
  },
  generateBundle() {
    const ids = [...this.getModuleIds()].map((id) => id.replace(/^\0/, "").replace(/\?.*$/, ""));
    const grammars = ids.map(grammarOf).filter((name) => name && !LEFT_OUT[name]);
    const files = new Set(
      ids
        .filter((id) => id.startsWith("/") && existsSync(id))
        .map((id) => realpathSync(id)),
    );
    // What a build puts in of its own.
    files.add(realpathSync(join(desk, "node_modules/vite/package.json")));
    const packages = new Map([...files].map(packageOf).filter((p) => p && p.folder !== desk && p.folder !== join(desk, "mobile")).map((p) => [p.folder, p]));
    this.emitFile({
      type: "asset",
      fileName: PACKAGES,
      source: JSON.stringify(byText([...packages.values()].flatMap(licencesOf).concat(grammarsOf(grammars, (why) => this.error(why))).map((l) => ({ ...l, text: tidy(l.text) })))),
    });
  },
});
