export type Mood = "neutral" | "pleased" | "thinking" | "sorry";

/** How long a reply's mood stays on the face after it was last heard. */
export const MOOD_HOLD_MS = 5000;

const SORRY = /\b(sorry|apologi[sz]e|unfortunately|couldn[’']t|can[’']t|cannot|unable|failed|failing|error|broken|wasn[’']t able|didn[’']t work)\b/i;
const PLEASED = /\b(done|great|good news|all set|succeeded|success|passed|fixed|ready|finished|glad|happy|perfect|shipped|merged|nice)\b/i;

/** Words denied: "no errors", "not ready yet", "nothing is broken". */
const NEGATED = /\b(?:no|not|never|nothing|without)\s+(?:\w+\s+)?\w+/gi;

/** How a reply reads: sorry for bad news, pleased for good, else neutral.
 *  Good news denied is bad; bad news denied is neither. */
export const moodOf = (text: string): Mood => {
  const denied = text.match(NEGATED) ?? [];
  const plain = text.replace(NEGATED, " ");
  return SORRY.test(plain) || denied.some((d) => PLEASED.test(d)) ? "sorry" : PLEASED.test(plain) ? "pleased" : "neutral";
};

/** The face's mood: thinking while an agent works on what was asked and
 *  nothing is being said, the latest reply's while it's heard and for a
 *  while after, else neutral. */
export const moodNow = ({
  thinking,
  reply,
  speaking,
  lastSpoke,
  now,
}: {
  thinking: boolean;
  reply: Mood;
  speaking: boolean;
  lastSpoke: number;
  now: number;
}): Mood => (speaking || now - lastSpoke < MOOD_HOLD_MS ? reply : thinking ? "thinking" : "neutral");
