// What waits on you, titled in one plain line: never markdown, and never a
// raw shell command where a few words say all that allowing it does, nor
// words that leave out anything it does.

/** A command said in words: its program and the words after it, the flags
 *  that change nothing worth saying, those that are named when given, those
 *  that take a value (and what that value may be), what each other word of
 *  it may be, and how many, and the words for it. */
interface Shape {
  program: readonly string[];
  quiet?: readonly string[];
  named?: readonly string[];
  valued?: Readonly<Record<string, RegExp>>;
  arg: RegExp;
  args: readonly [min: number, max: number];
  words: (args: readonly string[]) => string;
}

/** A plain word of a command: a name, a number or a path, never anything
 *  the shell reads more into. */
const PLAIN = /^[\w.~][\w./~^-]*$/;
const PR = /^#?\d+$/;
const pr = (arg: string) => `#${arg.replace(/^#/, "")}`;

/** The commands whose words say all they do, when nothing else is in them. */
const SHAPES: readonly Shape[] = [
  {
    program: ["gh", "pr", "merge"],
    quiet: ["--squash", "--merge", "--rebase", "--delete-branch", "--auto", "-s", "-m", "-r", "-d"],
    named: ["--admin"],
    valued: { "--match-head-commit": /^[0-9a-f]{7,40}$/ },
    arg: PR,
    args: [1, 1],
    words: ([n]) => `Approve merging ${pr(n!)}`,
  },
  { program: ["gh", "pr", "close"], arg: PR, args: [1, 1], words: ([n]) => `Approve closing ${pr(n!)}` },
  { program: ["gh", "pr", "create"], quiet: ["--fill", "--draft", "-f", "-d"], arg: PLAIN, args: [0, 0], words: () => "Approve opening a pull request" },
  {
    program: ["git", "push"],
    quiet: ["-u", "--set-upstream"],
    named: ["--force", "--force-with-lease", "-f"],
    arg: PLAIN,
    args: [0, 2],
    words: ([remote, branch]) => (branch ? `Approve pushing ${branch} to ${remote}` : remote ? `Approve a git push to ${remote}` : "Approve a git push"),
  },
  { program: ["git", "commit"], quiet: ["-a"], named: ["--amend", "--no-verify"], valued: { "-m": /^[\w.,-]+$/ }, arg: PLAIN, args: [0, 0], words: () => "Approve a git commit" },
  {
    program: ["git", "reset", "--hard"],
    arg: PLAIN,
    args: [0, 1],
    words: ([to]) => `Approve discarding local changes${to ? `, back to ${to}` : ""}`,
  },
  { program: ["rm"], quiet: ["-r", "-R", "-f", "-rf", "-fr", "-Rf", "-fR"], arg: PLAIN, args: [1, Infinity], words: (paths) => `Approve deleting ${paths.join(", ")}` },
];

/** `words` said by `shape`, with the flags it names, when they are all of
 *  it; else null. */
const said = (shape: Shape, words: readonly string[]): string | null => {
  if (shape.program.some((w, i) => words[i] !== w)) return null;
  const rest = words.slice(shape.program.length);
  const read = rest.reduce<{ args: string[]; named: string[]; value: RegExp | null } | null>((at, word) => {
    if (!at) return null;
    if (at.value) return at.value.test(word) ? { ...at, value: null } : null;
    if (shape.quiet?.includes(word)) return at;
    if (shape.named?.includes(word)) return { ...at, named: [...at.named, word] };
    if (shape.valued?.[word]) return { ...at, value: shape.valued[word]! };
    return shape.arg.test(word) ? { ...at, args: [...at.args, word] } : null;
  }, { args: [], named: [], value: null });
  if (!read || read.value || read.args.length < shape.args[0] || read.args.length > shape.args[1]) return null;
  return `${shape.words(read.args)}${read.named.length ? ` (${read.named.join(" ")})` : ""}`;
};

/** A program run with at most one word after it, and nothing else. */
const BARE = /^([\w./-]+)(?: ([a-z][\w-]*))?$/;

/** What allowing `command` does, in words, when they say all of it: a known
 *  command whose every word is understood (a `cd` into a plain folder
 *  before it aside), or a program with one plain word after it. Anything
 *  else is shown as it is written, each of its lines marked. */
export const commandWords = (command: string): string => {
  const one = command.trim();
  const after = /^cd [\w./~-]+ && (.+)$/.exec(one)?.[1] ?? one;
  const words = after.split(" ");
  const known = SHAPES.map((shape) => said(shape, words)).find(Boolean);
  if (known) return known;
  return BARE.test(after) ? `Approve running ${after}` : `Run ${one.replace(/\s*\n\s*/g, " ⏎ ").replace(/\s+/g, " ")}`;
};

/** The command an approval asks to run, as it came, when its words are
 *  one: a single pair of code marks around it dropped. */
export const commandIn = (text: string): string | null => {
  const asked = /^(?:wants to )?run:?\s+([\s\S]+?)\??$/i.exec(text.trim())?.[1]?.trim();
  return asked ? asked.replace(/^`([^`]+)`$/, "$1") : null;
};

/** Markdown outside code as plain words: links and pictures as their
 *  words, emphasis marks dropped, even a stray one a cut left unpaired,
 *  while a `_` inside a name stays. */
const prose = (text: string): string =>
  text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/`+/g, "")
    .replace(/\*\*|~~/g, "")
    .replace(/(^|[^\w])__|__(?![\w])/g, "$1")
    .replace(/(^|[\s(])[*_](?=\S)([^*_]*?\S)[*_](?=$|[\s.,;:!?)])/g, "$1$2")
    .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+|\d+\.\s+)/gm, "");

/** Markdown as one plain line: what is in code kept as written, its marks
 *  dropped, and the rest as plain words. */
export const plainLine = (text: string): string => {
  const code: string[] = [];
  const kept = text.replace(/(`+)([^`]+?)\1/g, (_, _marks: string, inner: string) => `\u0000${code.push(inner.trim()) - 1}\u0000`);
  return prose(kept)
    .replace(/\u0000(\d+)\u0000/g, (_, i: string) => code[Number(i)]!)
    .replace(/\s+/g, " ")
    .trim();
};

/** A need's title as a row shows it: one plain line, and an approval to run
 *  a command said as what allowing it does. */
export const needTitle = (text: string, approval = false): string => {
  const command = approval ? commandIn(text) : null;
  return command ? commandWords(command) : plainLine(text);
};
