/** What's said back at once to something said aloud that takes the agent
 *  work, so the person hears it was taken: nothing for anything else, which
 *  the agent answers as quickly as anything could. */

const DO = "send|reply|respond|write|draft|book|schedule|create|add|update|change|fix|set up|cancel|move|delete|remove|order|buy|remind|deploy|merge|build|prepare|plan|organi[sz]e|sort out|upload|download|install|forward|archive|accept|decline|post|publish|pay";

/** The start of what's said, past words that only lead into it. */
const LEAD = "(?:^|[.,;!?]\\s*)(?:(?:okay|ok|so|now|then|also|and|right|alright|just|um|uh|oh|actually) )*";

/** Asked to do something: a verb that leads what's said, or follows a way of asking. */
const COMMAND = new RegExp(
  `(?:${LEAD}|\\b(?:can|could|would|will) you (?:please )?(?:just )?|\\bplease |\\bgo ahead and |\\b(?:i need|i want|i'd like) you to |\\blet's )(?:${DO})\\b|\\b(?:go ahead|do it|go for it|do that)\\b`,
  "i",
);

/** Asked to find something out. */
const LOOKUP = new RegExp(
  "\\b(?:check|(?:look|have a look|take a look) (?:at|into|up|for|through|over|in)|find|search|summari[sz]e|read|review|research|investigate|compare|analy[sz]e|go through|dig into|pull up|figure out|work out|see (?:if|whether|what|who|when|how|why|where))\\b" +
    `|${LEAD}(?:did|has|have|had|is there|are there|was there|were there)\\b(?! you\\b)` +
    "|\\bany(?:thing)? (?:new|news|update|updates|word|reply|replies|email|emails|mail|message|messages)\\b",
  "i",
);

/** Only stopping what's going on. */
const STOP = /^\W*(?:stop|cancel|forget|never mind)(?: (?:that|it|this))?\W*$/i;

const LOOKING_LINES = [
  "Sure, I'll take a look now. Hang tight.",
  "Okay, let me check. Give me a minute.",
  "Sure, I'm looking into it now. Bear with me.",
];

const DOING_LINES = [
  "Sure, I'm on it now. Hang tight.",
  "Okay, I'll get that done. Give me a minute.",
  "On it. I'll let you know when it's done.",
];

const pick = (lines: readonly string[], text: string): string =>
  lines[[...text].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 0) % lines.length]!;

/** The line said at once to `text`, or null when it takes no work. The same
 *  request always gets the same line. */
export const acknowledgement = (text: string): string | null => {
  const said = text.trim().replace(/’/g, "'");
  if (STOP.test(said)) return null;
  if (COMMAND.test(said)) return pick(DOING_LINES, said);
  return LOOKUP.test(said) ? pick(LOOKING_LINES, said) : null;
};
