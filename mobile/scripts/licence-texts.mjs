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

export const TEXTMATE = "TextMate bundle licence";

/** Words only a licence itself has, each with what it is; also of some that
 *  aren't allowed, so that a text with two of them isn't taken for the other. */
const WORDS = [
  ["MIT", /Permission is hereby granted, free of charge, to any person obtaining a copy/i],
  [TEXTMATE, /Permission to copy, use, modify, sell and distribute this software is granted/i],
  ["Apache-2.0", /Apache License,? Version 2\.0/i],
  ["ISC", /Permission to use, copy, modify, and(\/or)? distribute this software/i],
  ["BSD-3-Clause", /Redistribution and use in source and binary forms.*Neither the names? of/i],
  ["BSD-2-Clause", /Redistribution and use in source and binary forms(?!.*Neither the names? of)/i],
  ["MPL-2.0", /Mozilla Public License,? (Version|v\.?) ?2\.0/i],
  ["EPL-2.0", /Eclipse Public License/i],
  ["GPL", /GNU ((Lesser|Library|Affero) )?General Public License|\b[AL]?GPL([- ]?v?|,? version )\d|\b(GNU|under the) [AL]?GPL/i],
  ["Creative Commons", /Creative Commons/i],
];

/** Where the MPL, and LLVM's exception to Apache's, speak of the GPL, which the
 *  work isn't under. */
const SPOKEN_OF = /[“"]Secondary License[”"] means either the GNU General Public License, Version 2\.0, .*? any later versions of those licenses\.|software that is licensed under the GPLv2 \([“"]Combined Software[”"]\)|conflicts with the conditions of the GPLv2/gi;

/** The licences `text` has the words of, also where it quotes them. */
export const wordsOf = (text) => {
  const line = text.replace(/^[ \t]*>+/gm, "").replace(/\s+/g, " ").replace(SPOKEN_OF, "");
  return WORDS.filter(([, words]) => words.test(line)).map(([licence]) => licence);
};

/** What `file` is by the words of its `text`: licences, or a notice of whose
 *  the work is. */
export const licenceOf = (file, text) => {
  const licence = wordsOf(text).join(" AND ") || (/(^|\/)notice[^/]*$/i.test(file) && "Notice");
  if (!licence) throw new Error(`${file} has the words of no licence known here`);
  return licence;
};

/** Those of a repository's `files` that say how it may be used, whatever they
 *  are called, but for the ones `not` of what is wanted from it. */
export const licencesAmong = (files, not) => {
  const gone = not.filter((file) => !files.includes(file));
  if (gone.length > 0) throw new Error(`${gone.join(", ")} isn't there any more`);
  return files.filter((file) => /^[^/]*(licen[cs]e|copying|copyright|notice)[^/]*(\/|$)/i.test(file) && !/\.(js|ts|rs|py|rb|sh|json|ya?ml)$/i.test(file) && !not.includes(file));
};

/** A blank of a licence's template, that its user should have filled in. */
const BLANK = /<(year|owner|organi[sz]ation|name of author|copyright holders?)>|\[(year|yyyy|fullname)\]|\{yyyy\}/i;

/** `text` without the lines of a template nobody filled in. Apache's stays: it
 *  is in how to use that licence, not in what it says of the work. */
export const filled = (text) => text.replace(/^[ \t]*(?:copyright\b|\(c\)).*(?:<(?:year|owner|organi[sz]ation|copyright holders?)>|\[(?:year|fullname)\]).*\n+/gim, "");

const MARK = /\(c\)|©|&copy;/i;
/** What follows "copyright" where a licence talks of it. */
const TALK = /^(owner|holder|notice|licen[cs]|laws?\b|act\b|statement|interest|permission|disclaimer|treat(y|ies)\b|protection|status|doctrine|rights?\b|(AND|OR|IN|ON|FOR|TO|OF)\s)/;

/** Whether `line` says whose a work is, rather than being a licence's own talk
 *  of copyright, or a blank. */
const names = (line) =>
  !BLANK.test(line) &&
  [...line.matchAll(/\bcopyright\b|©|&copy;|\(c\)(?=\s+\d{4})/gi)].some(({ 0: said, index }) => {
    const [before, name] = /^((?:[\s:]|\(c\)|©|&copy;)*)(.*)$/is.exec(line.slice(index + said.length)).slice(1);
    if (!/^([.@]?\p{L}|[\d"“`[*<])/u.test(name) || TALK.test(name) || TALK.test(name.toLowerCase())) return false;
    return MARK.test(said + before) || before.includes(":") || /^(\d{4}|[.@]\p{L}|\p{Lu}|["“`[*<]|by\s|the\s.*(authors|contributors|developers)\b)/u.test(name);
  });

/** The lines of `text` that say whose the work is. */
export const whose = (text) => tidy(text).split("\n").filter(names);

export const saysWhose = (text) => whose(text).length > 0;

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
