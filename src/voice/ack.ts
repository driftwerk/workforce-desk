/** What's said back at once to something said aloud, so the person hears it
 *  was taken while the agent works on it: nothing for small talk, which the
 *  agent answers as quickly as anything could. */

const SMALL_TALK: readonly (readonly string[])[] = [
  "hi", "hey", "hello", "hiya", "yo", "morning", "afternoon", "evening",
  "good morning", "good afternoon", "good evening", "good night", "goodnight",
  "how are you", "how are you doing", "how's it going", "how is it going", "how have you been",
  "how are things", "how's things", "what's up", "you okay", "you alright", "are you okay",
  "are you alright", "everything okay", "everything alright", "all good", "and you",
  "how about you", "what about you", "you too", "me too",
  "are you there", "you there", "can you hear me", "what did you say", "what was that",
  "say that again", "can you say that again", "repeat that", "sorry", "pardon", "come again",
  "oh", "ah", "um", "uh", "hmm", "well", "so", "and", "but", "right", "wow", "ha", "haha",
  "ok", "okay", "alright", "all right", "great", "that's great", "cool", "nice", "good",
  "very good", "that's good", "perfect", "lovely", "awesome", "brilliant", "excellent",
  "amazing", "wonderful", "fantastic", "interesting", "fine", "sure", "yes", "yeah", "yep",
  "yup", "no", "nope", "nah", "not really", "of course", "exactly", "indeed", "i think so",
  "got it", "i see", "makes sense", "that makes sense", "sounds good", "that sounds good",
  "fair enough", "i'm good", "i'm fine", "i'm okay", "i'm great", "not bad", "please",
  "it's fine", "that's fine", "that's okay", "that's ok", "that's it", "that's all",
  "no worries", "no problem", "never mind", "nevermind", "forget it", "well done", "nice one",
  "good job", "great job", "thanks", "thank you", "thanks a lot", "thank you so much",
  "cheers", "much appreciated", "appreciate it",
  "stop", "stop that", "stop it", "cancel that", "that's enough", "enough", "wait", "hold on",
  "hang on", "one sec", "be quiet", "quiet", "shush",
  "bye", "goodbye", "bye bye", "see you", "see you later", "see ya", "later", "talk later",
  "talk to you later", "speak soon", "catch you later", "take care",
].map((phrase) => phrase.split(" "));

const DOING =
  /\b(send|reply|respond|write|draft|book|schedule|create|add|update|change|fix|set up|cancel|move|delete|remove|order|buy|remind|deploy|merge|build|prepare|plan|organi[sz]e|sort out|upload|download|install|forward|archive|accept|decline|post|publish|pay|make)\b/i;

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

const words = (text: string): string[] => text.toLowerCase().replace(/’/g, "'").match(/[a-z']+/g) ?? [];

/** Whether `said` is nothing but small talk and names. */
const smallTalk = (said: readonly string[], names: ReadonlySet<string>): boolean =>
  said.length === 0 ||
  (names.has(said[0]!) && smallTalk(said.slice(1), names)) ||
  SMALL_TALK.some((phrase) => phrase.every((w, i) => said[i] === w) && smallTalk(said.slice(phrase.length), names));

const pick = (lines: readonly string[], text: string): string =>
  lines[[...text].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 0) % lines.length]!;

/** The line said at once to `text`, said to an agent among `names`, or null
 *  when it's small talk. The same request always gets the same line. */
export const acknowledgement = (text: string, names: readonly string[]): string | null =>
  smallTalk(words(text), new Set(names.flatMap(words))) ? null : pick(DOING.test(text) ? DOING_LINES : LOOKING_LINES, text);
