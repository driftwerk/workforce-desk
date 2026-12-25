// What waits on you, titled in one plain line: never markdown, and never a
// raw shell command where a few words say what allowing it does, nor words
// that hide anything a command does.

/** What allowing a known command does, by what it starts with. */
const COMMANDS: readonly [RegExp, (m: RegExpExecArray) => string][] = [
  [/^gh pr merge #?(\d+)/, (m) => `Approve merging #${m[1]}`],
  [/^gh pr close #?(\d+)/, (m) => `Approve closing #${m[1]}`],
  [/^gh pr create\b/, () => "Approve opening a pull request"],
  [/^git push\b/, () => "Approve a git push"],
  [/^git commit\b/, () => "Approve a git commit"],
  [/^git reset --hard\b/, () => "Approve discarding local changes"],
  [/^rm\s+-\w*r/, () => "Approve deleting files"],
];

/** What makes a command more than one: chained, piped, redirected or
 *  substituted. */
const COMPOUND = /&&|\|\||[;|<>`\n]|\$\(/;

/** The flags that make a command go further than it says. */
const FORCING = /(?:^|\s)(--force(?:-with-lease)?|--admin|--no-verify)(?=\s|$)/g;

/** The command an approval asks to run, as it came, when its words are
 *  one: a single pair of code marks around it dropped. */
const commandOf = (text: string): string | null => {
  const asked = /^(?:wants to )?run:?\s+([\s\S]+?)\??$/i.exec(text.trim())?.[1]?.trim();
  return asked ? asked.replace(/^`([^`]+)`$/, "$1") : null;
};

/** What allowing `command` does, in words: what a known command does,
 *  else the program it runs and what it asks of it, said with any flag
 *  that forces it. A command that is more than one (a `cd` before it
 *  aside) is shown as it is, each of its lines marked, so nothing it does
 *  is hidden. */
export const commandWords = (command: string): string => {
  const one = command.replace(/^cd\s+\S+\s*&&\s*/, "");
  if (COMPOUND.test(one)) return `Run ${command.replace(/\s*\n\s*/g, " ⏎ ").replace(/\s+/g, " ")}`;
  const forcing = [...one.matchAll(FORCING)].map((m) => m[1]);
  const flags = forcing.length ? ` (${forcing.join(" ")})` : "";
  const known = COMMANDS.map(([shape, words]) => {
    const m = shape.exec(one);
    return m && words(m);
  }).find(Boolean);
  const [program, next] = one.split(/\s+/);
  return `${known ?? `Approve running ${program}${next && /^[a-z][\w-]*$/.test(next) ? ` ${next}` : ""}`}${flags}`;
};

/** Markdown as one plain line: links and pictures as their words, code and
 *  emphasis marks dropped, even a stray one a cut left unpaired, while a
 *  `_` inside a name stays. */
export const plainLine = (text: string): string =>
  text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/`+/g, "")
    .replace(/\*\*|~~/g, "")
    .replace(/(^|[^\w])__|__(?![\w])/g, "$1")
    .replace(/(^|[\s(])[*_](?=\S)([^*_]*?\S)[*_](?=$|[\s.,;:!?)])/g, "$1$2")
    .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+|\d+\.\s+)/gm, "")
    .replace(/\s+/g, " ")
    .trim();

/** A need's title as a row shows it: one plain line, and an approval to run
 *  a command said as what allowing it does. */
export const needTitle = (text: string, approval = false): string => {
  const command = approval ? commandOf(text) : null;
  return command ? commandWords(command) : plainLine(text);
};
