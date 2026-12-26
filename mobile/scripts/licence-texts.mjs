// What licences.mjs, which writes mobile/licences, and licence-plugin.mjs, for
// the page's packages, both do with a licence.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The licences Desk may ship work under, as deny.toml lists them. */
export const allowed = () => {
  const deny = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../deny.toml"), "utf8");
  return [.../^allow = \[([^\]]*)\]/m.exec(deny)[1].matchAll(/^ *"([^"]+)"/gm)].map(([, licence]) => licence);
};

export const tidy = (text) => text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").replace(/[ \t\f]+$/gm, "").replace(/^\n+|\n+$/g, "");

/** The files in `folder` that say how its work may be used, with those in a
 *  folder of them. */
export const licencesIn = (folder) =>
  readdirSync(folder, { withFileTypes: true })
    .filter((f) => /^(licen[cs]es?|copying|notice|ofl)([-_.].*)?$/i.test(f.name) && !f.name.endsWith(".rs"))
    .flatMap((f) => (f.isDirectory() ? readdirSync(join(folder, f.name)).map((inner) => join(folder, f.name, inner)) : [join(folder, f.name)]))
    .sort();

/** A line that says whose a work is, not a licence's own talk of copyright. */
const WHOSE =
  /^[^\n]{0,60}?(?:copyright|©|&copy;|\(c\)(?= \d{4}))(?:[\s:]|\(c\)|©|&copy;)*(?!\(c\)|©|&copy;)(?!(?:owners?|holders?|notices?|licen[cs]es?|law|statements?|and|or|interests?|in|to|on|for|the above|permission|disclaimer|treaty|protection|status)\b)[\w"“`[*<][^\n]*/im;
const UNFILLED = /\[yyyy\]|<year>|<owner>|\{yyyy\}/i;

/** Whether `text` says whose the work is. */
export const saysWhose = (text) =>
  text.split("\n").some((line) => WHOSE.test(line) && !UNFILLED.test(line));

/** Whether a licence wants its copyright line passed on; not when Apache 2.0,
 *  which wants only what is in its files, can be taken in its place. */
export const wantsWhose = (licence) => {
  const taken = licence.replace(/\([^)]*Apache[^)]*\)/g, "Apache-2.0");
  return /\b(0?BSD|MIT|ISC|Zlib|NCSA|bzip2)\b/.test(taken) && !/Apache.*(\bOR\b|\/)|(\bOR\b|\/).*Apache/.test(taken);
};

/** The parts of one work, with a word on each if none says whose it is. */
export const withWhose = (parts, author) =>
  parts.some(({ text }) => saysWhose(text)) || !parts.some(({ licence }) => wantsWhose(licence))
    ? parts
    : parts.map((part) => ({ ...part, note: `No copyright line published; ${author}` }));

/** The parts under each text once, in an order of their own. */
export const byText = (parts) => {
  const texts = new Map();
  for (const { of, licence, note, text } of parts) {
    const key = JSON.stringify([note, tidy(text)]);
    const same = texts.get(key) ?? { of: new Set(), licence, ...(note && { note }), text: tidy(text) };
    same.of.add(of);
    texts.set(key, same);
  }
  const order = (l) => `${l.of[0]}\n${l.text}`;
  return [...texts.values()].map((l) => ({ ...l, of: [...l.of].sort() })).sort((a, b) => (order(a) < order(b) ? -1 : 1));
};
