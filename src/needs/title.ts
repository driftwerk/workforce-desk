// What waits on you, titled in one plain line: never markdown, and never a
// raw shell command where a few words say what allowing it does.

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

/** The command an approval asks to run, when its words are one. */
const commandOf = (text: string): string | null => /^(?:wants to )?run:?\s+(.+?)\??$/i.exec(text)?.[1]?.trim() ?? null;

/** What allowing `command` does, in words: what a known command does, else
 *  the program it runs and what it asks of it, without its flags. */
export const commandWords = (command: string): string => {
  for (const [shape, words] of COMMANDS) {
    const m = shape.exec(command);
    if (m) return words(m);
  }
  const [program, next] = command.split(/\s+/);
  return `Approve running ${program}${next && /^[a-z][\w-]*$/.test(next) ? ` ${next}` : ""}`;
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
  const line = plainLine(text);
  const command = approval ? commandOf(line) : null;
  return command ? commandWords(command) : line;
};
