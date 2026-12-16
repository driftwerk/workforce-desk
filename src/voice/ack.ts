/** What's said back at once to something said aloud that takes the agent
 *  work, so the person hears it was taken: nothing for anything else, which
 *  the agent answers as quickly as anything could. */

const DO = "send|reply|respond|write|draft|book|schedule|create|add|update|change|fix|set up|cancel|move|delete|remove|order|buy|remind|deploy|merge|build|prepare|plan|organi[sz]e|sort out|upload|download|install|forward|archive|accept|decline|post|publish|pay|run(?! (?:that|it|this) by\\b)|restart|kick off|email|text|message";

/** The start of what's said, past words that only lead into it. */
const LEAD = "(?:^|[.,;!?]\\s*)(?:(?:okay|ok|so|now|then|also|and|right|alright|just|um|uh|oh|actually|yes|yeah) )*";

/** Where a request's verb comes: leading what's said, or after a way of asking. */
const ASKED = `(?:${LEAD}|\\b(?:can|could|would|will) you (?:please )?(?:just )?|\\bplease |\\b(?:i need|i want|i'd like) you to |\\blet's )`;

/** Asked to do something. */
const COMMAND = new RegExp(`(?:${ASKED}|\\bgo ahead and )(?:${DO})\\b(?!-| (?:is|was|are|were|sounds?|looks?|seems?|received|understood)\\b)|${LEAD}(?:go ahead|do it|go for it|do that)\\b`, "i");

/** Asked to find something out, or asked about the person's things or what's happened. */
const LOOKUP = new RegExp(
  `${ASKED}(?:check|(?:look|have a look|take a look) (?:at|into|up|for|through|over|in)|find|search|summari[sz]e|read(?! (?:it|that|this)\\b)|review|research|investigate|compare|analy[sz]e|go through|dig into|pull up|figure out|work out|see (?:if|whether|what|who|when|how|why|where)|tell me (?:what|who|when|whether|if|how|about))\\b` +
    `|${LEAD}(?:did|has|is there|are there|was there|were there)\\b(?! (?:you|i|anything else|any questions)\\b)` +
    `|${LEAD}(?:(?:is|are|was|were) the|do i have(?! (?:to|your)\\b)|have i got(?! this\\b)|is my(?! (?:mic|microphone|voice|audio|sound)\\b)|are my|how(?:'s| is) the|what's going on with)\\b` +
    `|${LEAD}(?:what|who|when|which|where|how many|how much)(?:'s)?\\b(?:(?=[^.?!]*\\b(?:my|our|me|us|i have|failed|happened|status|today|tonight|tomorrow|yesterday|overnight)\\b)| (?:did|has|have) (?!(?:you|i|that|it)\\b))` +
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
